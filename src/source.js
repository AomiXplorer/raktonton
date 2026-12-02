import { load } from 'cheerio';
import { fetchText, BASE_URL } from './transport.js';
import { remember } from './cache.js';

const ANIME_FIELDS = 'id,slug,link,title,genre,season,studio,featured_media';
const SLUG = /^[^\s/\\?#&<>"']+$/u;
const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

const TTL = {
  latest: 90_000,
  catalog: 240_000,
  detail: 600_000,
  schedule: 900_000,
  watch: 180_000,
  media: 86_400_000,
};

function cleanText(value) {
  return String(value ?? '').replace(/\s+/gu, ' ').trim();
}

function fragmentText(source) {
  return load(source ?? '', {}, false).root().text();
}

async function getJson(path, params = {}) {
  const url = new URL(`/wp-json${path}`, BASE_URL);
  url.search = new URLSearchParams(params).toString();
  const response = await fetchText(url.href, { accept: 'application/json' });
  const rows = JSON.parse(response.text);
  if (!Array.isArray(rows) && typeof rows !== 'object') throw new Error(`Format JSON ${path} tidak dikenal`);
  return { rows, headers: response };
}

async function getHtml(path) {
  const url = new URL(path, BASE_URL);
  const response = await fetchText(url.href, { accept: 'text/html' });
  return load(response.text);
}

function anime(row) {
  return {
    id: row.id,
    slug: row.slug,
    url: row.link,
    title: cleanText(fragmentText(row.title?.rendered ?? row.title)),
    cover_id: row.featured_media,
    genre_ids: row.genre,
    season_ids: row.season,
    studio_ids: row.studio,
  };
}

function requireInteger(value, label, minimum, maximum = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${label} harus bilangan bulat antara ${minimum} dan ${maximum}`);
  }
}

export function slugOf(value) {
  if (typeof value !== 'string') throw new Error('Slug tidak valid');
  let slug = value.trim();
  if (slug.includes('://')) {
    const url = new URL(slug);
    slug = url.pathname;
  }
  slug = slug.replace(/^\/+|\/+$/g, '').replace(/^anime\//, '');
  try {
    slug = decodeURIComponent(slug);
  } catch {
    // biarkan apa adanya kalau encoding rusak
  }
  if (!SLUG.test(slug)) throw new Error('Slug tidak valid');
  return slug;
}

export async function latest(page = 1) {
  requireInteger(page, 'page', 1);
  return remember(`latest:${page}`, TTL.latest, async () => {
    const { rows } = await getJson('/apk/latest', { page });
    return rows.map((row) => ({
      id: row.id,
      series_id: row.series_id,
      series_title: cleanText(fragmentText(row.series_title)),
      title: cleanText(fragmentText(row.title)),
      episode: String(row.episode ?? ''),
      type: row.type || 'SUB',
      url: row.url,
      slug: slugFromUrl(row.url),
      thumbnail: row.thumb,
      published_ago: cleanText(row.time),
    }));
  });
}

function slugFromUrl(value) {
  try {
    return decodeURIComponent(new URL(value).pathname.replace(/^\/|\/$/g, ''));
  } catch {
    return '';
  }
}

async function coversFor(ids) {
  const unique = [...new Set(ids.filter((id) => Number.isInteger(id) && id > 0))];
  if (!unique.length) return new Map();
  const key = `media:${unique.sort((a, b) => a - b).join(',')}`;
  return remember(key, TTL.media, async () => {
    const { rows } = await getJson('/wp/v2/media', {
      include: unique.join(','),
      per_page: 100,
      _fields: 'id,source_url,media_details',
    });
    const map = new Map();
    for (const row of rows) {
      const sizes = row.media_details?.sizes ?? {};
      map.set(row.id, {
        full: row.source_url,
        large: sizes.large?.source_url || sizes.medium_large?.source_url || row.source_url,
        medium: sizes.medium?.source_url || row.source_url,
      });
    }
    return map;
  });
}

export async function catalog({ page = 1, perPage = 24, search = '' } = {}) {
  requireInteger(page, 'page', 1);
  requireInteger(perPage, 'per-page', 1, 60);
  const query = String(search ?? '').trim().slice(0, 80);
  return remember(`catalog:${page}:${perPage}:${query}`, TTL.catalog, async () => {
    const params = { page, per_page: perPage, _fields: ANIME_FIELDS };
    if (query) params.search = query;
    const { rows, headers } = await getJson('/wp/v2/anime', params);
    const total = Number(headers.headers?.['x-wp-total'] ?? 0);
    const totalPages = Number(headers.headers?.['x-wp-totalpages'] ?? 0);
    const items = rows.map(anime);
    const covers = await coversFor(items.map((item) => item.cover_id)).catch(() => new Map());
    return {
      items: items.map((item) => ({ ...item, cover: covers.get(item.cover_id) ?? null })),
      page,
      per_page: perPage,
      total_items: Number.isFinite(total) ? total : items.length,
      total_pages: Number.isFinite(totalPages) ? totalPages : 1,
      search: query,
    };
  });
}

export async function detail(slug) {
  const safe = slugOf(slug);
  return remember(`detail:${safe}`, TTL.detail, async () => {
    const { rows } = await getJson('/wp/v2/anime', { slug: safe, _fields: `${ANIME_FIELDS},content` });
    const [row] = rows;
    if (!row) throw new Error(`Anime tidak ditemukan (${safe})`);

    const $ = await getHtml(`/anime/${encodeURIComponent(safe)}/`);
    const main = $('main').first();
    if (!main.length) throw new Error('Bagian detail anime tidak ditemukan');

    const headings = main.find('h3');
    const detailHeading = headings.filter((_, node) => cleanText($(node).text()).startsWith('Detail Anime'));
    const fields = detailHeading.parent().children('div').children('div').toArray();
    const metadata = Object.fromEntries(
      fields.flatMap((field) => {
        const spans = $(field).children('span');
        if (spans.length !== 2) return [];
        const label = cleanText(spans.eq(0).text()).replace(/:$/, '');
        const value = cleanText(spans.eq(1).text());
        if (!label) return [];
        return [[label, value]];
      }),
    );

    const links = headings
      .filter((_, node) => cleanText($(node).text()).startsWith('List Episode'))
      .parent()
      .find('h4 > a')
      .toArray();
    const episodes = links
      .map((node) => {
        const link = $(node);
        const info = link.parent().parent();
        return {
          number: cleanText(info.prev('div').children('a').first().text()),
          title: cleanText(link.text()),
          url: link.attr('href'),
          slug: slugFromUrl(link.attr('href')),
          published_label: cleanText(info.children('span').first().text()),
        };
      })
      .reverse();

    const cover = (await coversFor([row.featured_media]).catch(() => new Map())).get(row.featured_media) ?? null;
    const poster =
      main.find('img').toArray().map((node) => $(node).attr('src')).find((src) => src && /uploads/.test(src)) ?? null;

    return {
      anime: { ...anime(row), cover, poster },
      synopsis: cleanText(fragmentText(row.content?.rendered)),
      metadata,
      episodes,
    };
  });
}

export async function schedule() {
  return remember('schedule', TTL.schedule, async () => {
    const $ = await getHtml('/jadwal-rilis/');
    const result = {};
    for (const element of $('main div.result-schedule').toArray()) {
      const group = $(element);
      const day = group.attr('x-show')?.match(/^activeDay\s*===\s*'([a-z]+)'$/)?.[1];
      if (!DAYS.includes(day)) continue;
      result[day] = group
        .find('div.animposx')
        .toArray()
        .map((node) => {
          const card = $(node);
          const link = card.children('a').first();
          return {
            title: cleanText(link.find('h2').first().text()),
            url: link.attr('href'),
            slug: slugFromUrl(link.attr('href')).replace(/^anime\//, ''),
            time: cleanText(card.children('div').children('a').first().text()),
          };
        });
    }
    if (!DAYS.every((day) => Object.hasOwn(result, day))) {
      throw new Error('Tujuh grup hari jadwal rilis tidak ditemukan');
    }
    return result;
  });
}

function httpsEmbed(value, episodeUrl) {
  const source = String(value ?? '').trim();
  if (!source || source.startsWith('#') || source.startsWith('?')) return null;
  try {
    const url = new URL(source, episodeUrl);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

export async function player(episode) {
  const safe = slugOf(episode);
  return remember(`watch:${safe}`, TTL.watch, async () => {
    const path = `/${encodeURIComponent(safe)}/`;
    const episodeUrl = BASE_URL + path;
    const $ = await getHtml(path);
    const main = $('main').first();
    const embed = main.find('#pembed, #embed_holder');
    if (!embed.length) throw new Error(`Pemutar tidak ditemukan (${safe})`);

    const servers = main
      .find('.player-server-btn')
      .toArray()
      .map((node) => {
        const option = $(node);
        const fragment = load(option.attr('data-embed') ?? '', {}, false);
        const source = fragment('iframe').first().attr('src') || option.attr('data-url');
        return {
          name: cleanText(option.text()),
          embed_url: httpsEmbed(source, episodeUrl),
          selected: option.hasClass('on'),
        };
      });

    const title = cleanText(main.find('h1').first().text());
    const breadcrumb = main
      .find('a[href*="/anime/"]')
      .toArray()
      .map((node) => ({ title: cleanText($(node).text()), url: $(node).attr('href') }))
      .find((item) => item.title);

    const navigation = {};
    for (const node of main.find('a').toArray()) {
      const link = $(node);
      const text = cleanText(link.text()).toLowerCase();
      const href = link.attr('href');
      if (!href) continue;
      if (/^(prev|sebelumnya)/.test(text)) navigation.prev = { title: cleanText(link.text()), slug: slugFromUrl(href) };
      if (/^(next|selanjutnya|berikutnya)/.test(text)) navigation.next = { title: cleanText(link.text()), slug: slugFromUrl(href) };
    }

    const download = main
      .find('.download-eps li')
      .toArray()
      .map((node) => {
        const item = $(node);
        return {
          quality: cleanText(item.children('strong').first().text()),
          links: item
            .find('.download-eps-links a')
            .toArray()
            .map((linkNode) => ({ label: cleanText($(linkNode).text()), url: $(linkNode).attr('href') }))
            .filter((entry) => entry.url && entry.label),
        };
      })
      .filter((group) => group.links.length);

    return {
      episode_url: episodeUrl,
      slug: safe,
      title,
      series: breadcrumb ?? null,
      default_embed_url: httpsEmbed(embed.find('iframe').first().attr('src'), episodeUrl),
      servers,
      navigation,
      download,
    };
  });
}

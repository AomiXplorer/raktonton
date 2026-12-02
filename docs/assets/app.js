const BASE = (() => {
  if (!location.hostname.endsWith('github.io')) return '';
  const segment = location.pathname.split('/').filter(Boolean)[0];
  return segment && !segment.includes('.') ? `/${segment}` : '';
})();

const view = document.getElementById('view');
const searchForm = document.getElementById('search-form');
const searchInput = document.getElementById('q');
const DAY_LABELS = {
  monday: 'Senin',
  tuesday: 'Selasa',
  wednesday: 'Rabu',
  thursday: 'Kamis',
  friday: 'Jumat',
  saturday: 'Sabtu',
  sunday: 'Minggu',
};
const DAY_ORDER = Object.keys(DAY_LABELS);
const STORE_KEY = 'raktonton:continue';
const SERVER_KEY = 'raktonton:server';
let controller = null;
let catalogCache = null;

const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

const rel = (value) => esc(value || '').replace(/ yang lalu/i, ' lalu');
const link = (path) => `${BASE}${path}`;

function readStore() {
  try {
    const rows = JSON.parse(localStorage.getItem(STORE_KEY) || '[]');
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

function pushStore(entry) {
  const rows = readStore().filter((row) => row.slug !== entry.slug);
  rows.unshift({ ...entry, at: Date.now() });
  localStorage.setItem(STORE_KEY, JSON.stringify(rows.slice(0, 8)));
}

function serverPref(seriesSlug) {
  try {
    const map = JSON.parse(localStorage.getItem(SERVER_KEY) || '{}');
    return map[seriesSlug] || null;
  } catch {
    return null;
  }
}

function saveServerPref(seriesSlug, name) {
  if (!seriesSlug) return;
  try {
    const map = JSON.parse(localStorage.getItem(SERVER_KEY) || '{}');
    map[seriesSlug] = name;
    localStorage.setItem(SERVER_KEY, JSON.stringify(map));
  } catch {
    /* diabaikan */
  }
}

class MissingData extends Error {}

async function loadJson(path, { signal } = {}) {
  const response = await fetch(link(path), { signal, headers: { Accept: 'application/json' } });
  if (response.status === 404) throw new MissingData('Data belum tersedia');
  if (!response.ok) throw new Error(`Gagal memuat data (${response.status})`);
  return response.json();
}

function setNav(name) {
  document.querySelectorAll('.nav a').forEach((anchor) => {
    anchor.classList.toggle('is-active', anchor.dataset.nav === name);
  });
}

function setTitle(text) {
  document.title = text ? `${text} — Rak Tonton` : 'Rak Tonton — katalog anime harian';
}

function todayKey() {
  const name = new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'Asia/Jakarta' }).format(new Date());
  return name.toLowerCase();
}

function skeletonCards(count = 12, poster = false) {
  return `<div class="grid">${Array.from({ length: count })
    .map(
      () => `<div class="card${poster ? ' poster-card' : ''}">
        <div class="card-thumb skeleton"></div>
        <div class="skeleton-line" style="width:88%"></div>
        <div class="skeleton-line" style="width:52%"></div>
      </div>`,
    )
    .join('')}</div>`;
}

function errorBox(message, retryPath) {
  return `<div class="notice">
    <p>${esc(message)}</p>
    <a class="chip" href="${esc(link(retryPath || location.pathname + location.search))}" data-link>Coba lagi</a>
  </div>`;
}

function card(ep) {
  return `<article class="card">
    <a class="card-thumb" href="${link(`/tonton/${ep.slug}`)}" data-link aria-label="${esc(ep.title)}">
      <img src="${esc(ep.thumbnail)}" alt="" loading="lazy" referrerpolicy="no-referrer" />
      <span class="card-ep">Ep ${esc(ep.episode)}</span>
    </a>
    <h3 class="card-title"><a href="${link(`/tonton/${ep.slug}`)}" data-link>${esc(ep.series_title || ep.title)}</a></h3>
    <p class="card-meta"><span>${esc(ep.type || 'SUB')}</span><span>·</span><span>${rel(ep.published_ago)}</span></p>
  </article>`;
}

function posterCard(item) {
  const cover = item.cover?.large || item.cover?.medium || item.cover?.full;
  return `<article class="card poster-card">
    <a class="card-thumb" href="${link(`/anime/${item.slug}`)}" data-link>
      ${cover ? `<img src="${esc(cover)}" alt="" loading="lazy" referrerpolicy="no-referrer" />` : ''}
    </a>
    <h3 class="card-title"><a href="${link(`/anime/${item.slug}`)}" data-link>${esc(item.title)}</a></h3>
  </article>`;
}

function rows(episodes, currentSlug) {
  return `<ul class="rows">${episodes
    .map(
      (ep) => `<li><a class="${ep.slug === currentSlug ? 'is-current' : ''}" href="${link(`/tonton/${ep.slug}`)}" data-link>
        <span class="num">${esc(ep.number || '—')}</span>
        <span class="row-title">${esc(ep.title)}</span>
        <span class="row-date">${esc(ep.published_label || '')}</span>
      </a></li>`,
    )
    .join('')}</ul>`;
}

function sectionHead(label, linkTo) {
  return `<div class="section-head">
    <h2>${esc(label)}</h2>
    <span class="rule"></span>
    ${linkTo ? `<a href="${esc(link(linkTo.href))}" data-link>${esc(linkTo.label)}</a>` : ''}
  </div>`;
}

function pageHead(kicker, title, right = '') {
  return `<div class="page-head">
    <div>
      <p class="kicker">${esc(kicker)}</p>
      <h1>${esc(title)}</h1>
    </div>
    <span class="count">${esc(right)}</span>
  </div>`;
}

async function home(signal) {
  setNav('home');
  setTitle('');
  view.innerHTML = `<div class="lead">
      <div class="lead-main"><div class="lead-frame skeleton"></div></div>
      <div class="lead-side"></div>
    </div>${skeletonCards(12)}`;

  let latestFeed;
  try {
    latestFeed = await loadJson('/data/latest.json', { signal });
  } catch (error) {
    if (error.name === 'AbortError') return;
    view.innerHTML = errorBox(error.message);
    return;
  }
  if (!latestFeed.length) {
    view.innerHTML = errorBox('Belum ada episode yang bisa ditampilkan.');
    return;
  }

  const [lead, ...rest] = latestFeed;
  const rail = rest.slice(0, 6);
  const continueRows = readStore().slice(0, 4);

  view.innerHTML = `
    <div class="lead">
      <div class="lead-main">
        <a class="lead-frame" href="${link(`/tonton/${lead.slug}`)}" data-link>
          <img src="${esc(lead.thumbnail)}" alt="" referrerpolicy="no-referrer" />
        </a>
        <div class="lead-body">
          <p class="eyebrow">Baru tayang <span class="sep">/</span> Episode ${esc(lead.episode)} <span class="dim">${rel(lead.published_ago)}</span></p>
          <h1><a href="${link(`/tonton/${lead.slug}`)}" data-link>${esc(lead.series_title || lead.title)}</a></h1>
          <p class="lead-sub">${esc(lead.title)}</p>
        </div>
      </div>
      <div class="lead-side">
        <ul class="rail">
          ${rail
            .map(
              (ep, index) => `<li><a href="${link(`/tonton/${ep.slug}`)}" data-link>
                <span class="idx">${String(index + 2).padStart(2, '0')}</span>
                <span class="rail-title">${esc(ep.series_title || ep.title)}</span>
                <span class="rail-time">Ep ${esc(ep.episode)}</span>
              </a></li>`,
            )
            .join('')}
        </ul>
      </div>
    </div>

    ${
      continueRows.length
        ? `<section class="section">
            ${sectionHead('Lanjutkan tonton')}
            <ul class="rows">
              ${continueRows
                .map(
                  (row) => `<li><a href="${link(`/tonton/${row.slug}`)}" data-link>
                    <span class="num">${esc(row.episode || '•')}</span>
                    <span class="row-title">${esc(row.title)}</span>
                    <span class="row-date">${esc(row.series || '')}</span>
                  </a></li>`,
                )
                .join('')}
            </ul>
          </section>`
        : ''
    }

    <section class="section">
      ${sectionHead('Episode terbaru', { href: '/katalog', label: 'Katalog →' })}
      <div class="grid">${latestFeed.slice(0, 18).map(card).join('')}</div>
    </section>

    <section class="section" id="today">
      ${sectionHead('Jadwal hari ini', { href: '/jadwal', label: 'Semua hari →' })}
      <div class="skeleton" style="height:120px"></div>
    </section>`;

  loadJson('/data/schedule.json', { signal })
    .then((days) => {
      const today = todayKey();
      const list = days[today] || [];
      const target = document.getElementById('today');
      if (!target) return;
      target.innerHTML = `${sectionHead(`Jadwal hari ini — ${DAY_LABELS[today] || today}`, { href: '/jadwal', label: 'Semua hari →' })}
        ${
          list.length
            ? `<ul class="sched-list">${list
                .slice(0, 10)
                .map(
                  (item) => `<li><a href="${link(`/anime/${item.slug}`)}" data-link>
                    <span class="sched-time">${esc(item.time)}</span>
                    <span class="sched-title">${esc(item.title)}</span>
                    <span class="sched-go">Lihat seri</span>
                  </a></li>`,
                )
                .join('')}</ul>`
            : `<div class="notice"><p>Tidak ada jadwal untuk hari ini.</p></div>`
        }`;
    })
    .catch(() => {
      const target = document.getElementById('today');
      if (target) target.innerHTML = sectionHead('Jadwal hari ini') + '<div class="notice"><p>Jadwal belum bisa dimuat.</p></div>';
    });
}

async function allSeries(signal) {
  if (catalogCache) return catalogCache;
  catalogCache = await loadJson('/data/catalog.json', { signal });
  return catalogCache;
}

async function catalog(signal, params) {
  setNav('catalog');
  const query = (params.get('q') || '').trim();
  const page = Math.max(1, Number.parseInt(params.get('page') || '1', 10) || 1);
  const heading = query ? `Hasil untuk “${query}”` : 'Katalog anime';
  setTitle(query || 'Katalog');
  view.innerHTML = `${pageHead('Indeks', heading, 'memuat…')}${skeletonCards(18, true)}`;

  let series;
  try {
    series = await allSeries(signal);
  } catch (error) {
    if (error.name === 'AbortError') return;
    view.innerHTML = pageHead('Indeks', heading) + errorBox(error.message);
    return;
  }

  const needle = query.toLowerCase();
  const matched = needle ? series.filter((item) => item.title.toLowerCase().includes(needle)) : series;
  const perPage = 24;
  const totalPages = Math.max(1, Math.ceil(matched.length / perPage));
  const current = Math.min(page, totalPages);
  const items = matched.slice((current - 1) * perPage, current * perPage);
  const count = matched.length ? `${matched.length} seri · halaman ${current} dari ${totalPages}` : 'tidak ada hasil';

  view.innerHTML = `
    ${pageHead('Indeks', heading, count)}
    ${
      items.length
        ? `<div class="grid">${items.map(posterCard).join('')}</div>`
        : `<div class="notice"><p>Tidak ada seri yang cocok dengan “${esc(query)}”.</p><a class="chip" href="${link('/katalog')}" data-link>Reset pencarian</a></div>`
    }
    ${
      items.length
        ? `<div class="pagination">
            <a class="chip" ${current > 1 ? `href="${buildQuery(params, { page: current - 1 })}" data-link` : 'aria-disabled="true"'} style="${current > 1 ? '' : 'opacity:.36;pointer-events:none'}">← Sebelumnya</a>
            <span class="page-indicator">${current} / ${totalPages}</span>
            <a class="chip" ${current < totalPages ? `href="${buildQuery(params, { page: current + 1 })}" data-link` : 'aria-disabled="true"'} style="${current < totalPages ? '' : 'opacity:.36;pointer-events:none'}">Berikutnya →</a>
          </div>`
        : ''
    }`;
}

function buildQuery(params, patch) {
  const next = new URLSearchParams(params);
  for (const [key, value] of Object.entries(patch)) next.set(key, String(value));
  return link(`/katalog?${next.toString()}`);
}

async function anime(signal, slug) {
  setNav('');
  view.innerHTML = `<div class="detail">
      <div class="detail-poster"><div class="skeleton" style="aspect-ratio:2/3"></div></div>
      <div><div class="skeleton-line" style="width:60%;height:26px"></div></div>
    </div>`;

  let data;
  try {
    data = await loadJson(`/data/anime/${encodeURIComponent(slug)}.json`, { signal });
  } catch (error) {
    if (error.name === 'AbortError') return;
    view.innerHTML = errorBox(error.message);
    return;
  }

  const { anime: info, metadata, synopsis, episodes } = data;
  const altTitles = [metadata.English, metadata.Japanese, metadata.Synonyms].filter(
    (value) => value && value.toLowerCase() !== info.title.toLowerCase(),
  );
  const facts = Object.entries(metadata).filter(([key]) => !['English', 'Japanese', 'Synonyms'].includes(key));
  setTitle(info.title);

  view.innerHTML = `
    <div class="detail">
      <div class="detail-poster">
        <img src="${esc(info.cover?.full || info.poster || '')}" alt="" referrerpolicy="no-referrer" />
        <dl class="facts">
          ${facts.map(([key, value]) => `<div><dt>${esc(key)}</dt><dd>${esc(value)}</dd></div>`).join('')}
        </dl>
      </div>
      <div>
        <p class="eyebrow">${esc(metadata.Status || 'Seri')} <span class="sep">/</span> <span class="dim">${esc(metadata.Type || '')} ${metadata['Total Episode'] ? `· ${esc(metadata['Total Episode'])} episode` : ''}</span></p>
        <h1 class="detail-title">${esc(info.title)}${altTitles.length ? `<span class="alt">${esc(altTitles[0])}</span>` : ''}</h1>
        ${synopsis ? `<p class="synopsis is-clamped" id="synopsis">${esc(synopsis)}</p><button class="text-button" id="synopsis-toggle" type="button">Baca selengkapnya</button>` : ''}
        ${sectionHead(`Daftar episode — ${episodes.length}`)}
        ${episodes.length > 6 ? `<input class="ep-filter" id="ep-filter" type="search" placeholder="Saring episode…" />` : ''}
        <div id="ep-list">${rows(episodes)}</div>
      </div>
    </div>`;

  const toggle = document.getElementById('synopsis-toggle');
  if (toggle) {
    toggle.addEventListener('click', () => {
      const box = document.getElementById('synopsis');
      const clamped = box.classList.toggle('is-clamped');
      toggle.textContent = clamped ? 'Baca selengkapnya' : 'Ringkas';
    });
  }

  const filter = document.getElementById('ep-filter');
  if (filter) {
    filter.addEventListener('input', () => {
      const value = filter.value.trim().toLowerCase();
      const visible = episodes.filter(
        (ep) => !value || ep.title.toLowerCase().includes(value) || String(ep.number).includes(value),
      );
      document.getElementById('ep-list').innerHTML = rows(visible);
    });
  }
}

function seriesSlugFrom(url) {
  try {
    const path = new URL(url).pathname.replace(/^\/|\/$/g, '');
    return path.replace(/^anime\//, '');
  } catch {
    return '';
  }
}

async function watch(signal, slug) {
  setNav('');
  view.innerHTML = `<div class="skeleton" style="aspect-ratio:16/9"></div>`;

  let data;
  try {
    data = await loadJson(`/data/watch/${encodeURIComponent(slug)}.json`, { signal });
  } catch (error) {
    if (error.name === 'AbortError') return;
    view.innerHTML = `<div class="notice">
      <p>${error instanceof MissingData ? 'Pemutar untuk episode ini belum ada di build statis.' : esc(error.message)}</p>
      <a class="chip" href="https://v2.samehadaku.how/${esc(slug)}/" target="_blank" rel="noopener noreferrer">Buka di sumber →</a>
    </div>`;
    return;
  }

  const seriesSlug = data.series ? seriesSlugFrom(data.series.url) : '';
  const seriesTitle = data.series?.title || data.title;
  setTitle(data.title);
  pushStore({ slug: data.slug, title: data.title, series: seriesTitle, episode: '' });

  const servers = data.servers.length
    ? data.servers
    : [{ name: 'Utama', embed_url: data.default_embed_url, selected: true }];
  const preferred = serverPref(seriesSlug);
  const initial =
    servers.find((server) => server.name === preferred && server.embed_url) ||
    servers.find((server) => server.selected && server.embed_url) ||
    servers.find((server) => server.embed_url) ||
    servers[0];

  view.innerHTML = `
    <div class="watch-head">
      ${seriesSlug ? `<a class="series-link" href="${link(`/anime/${seriesSlug}`)}" data-link>${esc(seriesTitle)} →</a>` : ''}
    </div>
    <h1 class="watch-title">${esc(data.title)}</h1>
    <div style="height:14px"></div>
    <div class="player" id="player">
      ${
        initial?.embed_url
          ? `<iframe id="player-frame" src="${esc(initial.embed_url)}" allowfullscreen allow="autoplay; fullscreen; encrypted-media; picture-in-picture" referrerpolicy="no-referrer"></iframe>`
          : `<div class="player-empty"><span class="mono">Tidak ada embed</span><span>Server ini tidak menyediakan pemutar publik.</span></div>`
      }
    </div>
    <div class="server-bar" id="server-bar">
      <span class="label">Server</span>
      ${servers
        .map(
          (server) => `<button class="chip ${server === initial ? 'is-active' : ''}" type="button" data-server="${esc(server.name)}" data-url="${esc(server.embed_url || '')}" ${server.embed_url ? '' : 'disabled title="Embed tidak tersedia"'}>${esc(server.name)}</button>`,
        )
        .join('')}
    </div>
    <p class="player-note">Kalau layar kosong atau error, pindah ke server lain. Server premium biasanya butuh akses khusus.</p>
    <div class="watch-grid">
      <div>
        <div class="nav-buttons" id="nav-buttons"></div>
        ${
          data.download.length
            ? `<div class="downloads">${sectionHead('Unduhan')}${data.download
                .map(
                  (group) => `<div class="dl-group"><span class="mono dl-quality">${esc(group.quality || 'MP4')}</span><ul>${group.links
                    .map((item) => `<li><a href="${esc(item.url)}" target="_blank" rel="noopener noreferrer nofollow">${esc(item.label)}</a></li>`)
                    .join('')}</ul></div>`,
                )
                .join('')}</div>`
            : ''
        }
      </div>
      <aside class="watch-side" id="watch-side">
        ${seriesSlug ? '<h3>Episode seri ini</h3><div class="skeleton" style="height:180px"></div>' : ''}
      </aside>
    </div>`;

  const bar = document.getElementById('server-bar');
  bar.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-server]');
    if (!button || button.disabled) return;
    const url = button.dataset.url;
    bar.querySelectorAll('button').forEach((item) => item.classList.toggle('is-active', item === button));
    saveServerPref(seriesSlug, button.dataset.server);
    const player = document.getElementById('player');
    player.innerHTML = url
      ? `<iframe id="player-frame" src="${esc(url)}" allowfullscreen allow="autoplay; fullscreen; encrypted-media; picture-in-picture" referrerpolicy="no-referrer"></iframe>`
      : `<div class="player-empty"><span class="mono">Tidak ada embed</span><span>Server ini tidak menyediakan pemutar publik.</span></div>`;
  });

  if (!seriesSlug) return;

  try {
    const detail = await loadJson(`/data/anime/${encodeURIComponent(seriesSlug)}.json`, { signal });
    const episodes = detail.episodes;
    const index = episodes.findIndex((ep) => ep.slug === data.slug);
    const current = index >= 0 ? episodes[index] : null;
    if (current) pushStore({ slug: data.slug, title: data.title, series: seriesTitle, episode: current.number });

    const prev = index > 0 ? episodes[index - 1] : null;
    const next = index >= 0 && index < episodes.length - 1 ? episodes[index + 1] : null;
    document.getElementById('nav-buttons').innerHTML = `
      ${prev ? `<a class="chip" href="${link(`/tonton/${prev.slug}`)}" data-link>← Ep ${esc(prev.number)}</a>` : ''}
      ${next ? `<a class="chip" href="${link(`/tonton/${next.slug}`)}" data-link>Ep ${esc(next.number)} →</a>` : ''}
      <a class="chip" href="${link(`/anime/${seriesSlug}`)}" data-link>Semua episode</a>`;

    const side = document.getElementById('watch-side');
    side.innerHTML = `<h3>Episode seri ini</h3><div style="max-height:460px;overflow-y:auto">${rows(episodes, data.slug)}</div>`;
    if (current) {
      const active = side.querySelector('a.is-current');
      if (active) active.scrollIntoView({ block: 'center' });
    }
  } catch {
    const side = document.getElementById('watch-side');
    if (side) side.innerHTML = '';
  }
}

async function schedule(signal, params) {
  setNav('schedule');
  setTitle('Jadwal rilis');
  const selected = params.get('hari') || todayKey();
  view.innerHTML = `${pageHead('Jadwal rilis', 'Jadwal mingguan', 'memuat…')}<div class="skeleton" style="height:260px"></div>`;

  let days;
  try {
    days = await loadJson('/data/schedule.json', { signal });
  } catch (error) {
    if (error.name === 'AbortError') return;
    view.innerHTML = pageHead('Jadwal rilis', 'Jadwal mingguan') + errorBox(error.message, '/jadwal');
    return;
  }

  const day = DAY_ORDER.includes(selected) ? selected : 'monday';
  const list = days[day] || [];
  const total = DAY_ORDER.reduce((sum, key) => sum + (days[key]?.length || 0), 0);

  view.innerHTML = `
    ${pageHead('Jadwal rilis', 'Jadwal mingguan', `${total} seri · ${DAY_LABELS[day]}`)}
    <div class="days">
      ${DAY_ORDER.map(
        (key) => `<a class="chip ${key === day ? 'is-active' : ''}" href="${link(`/jadwal?hari=${key}`)}" data-link>${DAY_LABELS[key]} <span style="opacity:.6">${days[key]?.length ?? 0}</span></a>`,
      ).join('')}
    </div>
    ${
      list.length
        ? `<ul class="sched-list">${list
            .map(
              (item) => `<li><a href="${link(`/anime/${item.slug}`)}" data-link>
                <span class="sched-time">${esc(item.time)}</span>
                <span class="sched-title">${esc(item.title)}</span>
                <span class="sched-go">Lihat seri →</span>
              </a></li>`,
            )
            .join('')}</ul>`
        : `<div class="notice"><p>Belum ada seri untuk hari ${DAY_LABELS[day]}.</p></div>`
    }`;
}

function stripBase(pathname) {
  const path = BASE && pathname.startsWith(BASE) ? pathname.slice(BASE.length) : pathname;
  return path.replace(/\/+$/, '') || '/';
}

async function route() {
  if (controller) controller.abort();
  controller = new AbortController();
  const { signal } = controller;
  const url = new URL(location.href);
  const path = stripBase(url.pathname);
  window.scrollTo(0, 0);
  searchInput.value = url.searchParams.get('q') || '';

  try {
    if (path === '/') return await home(signal);
    if (path === '/katalog') return await catalog(signal, url.searchParams);
    if (path === '/jadwal') return await schedule(signal, url.searchParams);
    const animeMatch = path.match(/^\/anime\/([^/]+)$/);
    if (animeMatch) return await anime(signal, decodeURIComponent(animeMatch[1]));
    const watchMatch = path.match(/^\/tonton\/([^/]+)$/);
    if (watchMatch) return await watch(signal, decodeURIComponent(watchMatch[1]));
    view.innerHTML = errorBox('Halaman tidak ada.', '/');
  } catch (error) {
    if (error.name === 'AbortError') return;
    view.innerHTML = errorBox(error.message);
  }
}

document.addEventListener('click', (event) => {
  const anchor = event.target.closest('a[data-link]');
  if (!anchor) return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
  event.preventDefault();
  const target = new URL(anchor.href, location.origin);
  if (target.origin !== location.origin) return;
  history.pushState({}, '', target.pathname + target.search);
  route();
});

searchForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const query = searchInput.value.trim();
  const target = query ? `${BASE}/katalog?q=${encodeURIComponent(query)}` : `${BASE}/katalog`;
  history.pushState({}, '', target);
  route();
  searchInput.blur();
});

window.addEventListener('popstate', route);
route();

loadJson('/data/meta.json')
  .then((data) => {
    const meta = document.getElementById('footer-meta');
    if (!meta) return;
    const when = new Date(data.generated_at).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' });
    meta.textContent = `${data.series} seri · ${data.latest} episode terbaru · data ${when}`;
  })
  .catch(() => {});

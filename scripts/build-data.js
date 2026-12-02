import { mkdir, readFile, writeFile, access } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { latest, catalog, detail, player, schedule } from '../src/source.js';
import { closeTransport } from '../src/transport.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'docs', 'data');
const LIMIT = Number(process.env.BUILD_CONCURRENCY || 3);
const SKIP_DETAIL = process.env.SKIP_DETAIL === '1';
const SKIP_WATCH = process.env.SKIP_WATCH === '1';
const WATCH_BACKFILL = process.env.WATCH_BACKFILL === '1';
const LATEST_PAGES = Number(process.env.LATEST_PAGES || 3);

const exists = (path) =>
  access(path)
    .then(() => true)
    .catch(() => false);

async function writeJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(value));
}

async function readJson(path, fallback) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return fallback;
  }
}

async function pool(items, worker) {
  let cursor = 0;
  let done = 0;
  const runners = Array.from({ length: LIMIT }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      try {
        await worker(items[index], index);
      } catch (error) {
        console.warn(`[skip] ${items[index]?.slug ?? index}: ${error.message}`);
      }
      done += 1;
      if (done % 25 === 0) console.log(`  ${done}/${items.length}`);
    }
  });
  await Promise.all(runners);
}

const started = Date.now();
console.log('1/6 episode terbaru');
const feeds = [];
for (let page = 1; page <= LATEST_PAGES; page += 1) {
  feeds.push(...(await latest(page)));
}
await writeJson(join(OUT, 'latest.json'), feeds);
console.log(`  ${feeds.length} episode`);

console.log('2/6 katalog');
const series = [];
for (let page = 1; ; page += 1) {
  const chunk = await catalog({ page, perPage: 60 });
  series.push(...chunk.items);
  if (page >= chunk.total_pages || page >= 30) break;
}
await writeJson(join(OUT, 'catalog.json'), series);
console.log(`  ${series.length} seri`);

console.log('3/6 jadwal');
await writeJson(join(OUT, 'schedule.json'), await schedule());

const freshIds = new Set(feeds.map((item) => item.series_id));

console.log('4/6 detail seri');
if (SKIP_DETAIL) {
  console.log('  dilewati');
} else {
  const targets = series.filter((item) => freshIds.has(item.id));
  const missing = series.filter((item) => !freshIds.has(item.id));
  const missingList = [];
  for (const item of missing) {
    if (!(await exists(join(OUT, 'anime', `${item.slug}.json`)))) missingList.push(item);
  }
  const todo = [...targets, ...missingList];
  console.log(`  ${targets.length} seri baru, ${missingList.length} belum ada`);
  await pool(todo, async (item) => {
    const data = await detail(item.slug);
    await writeJson(join(OUT, 'anime', `${item.slug}.json`), data);
  });
}

console.log('5/6 pemutar episode');
if (SKIP_WATCH) {
  console.log('  dilewati');
} else {
  const episodes = new Map();
  for (const feed of feeds) episodes.set(feed.slug, feed);
  if (WATCH_BACKFILL) {
    const { readdir } = await import('node:fs/promises');
    const files = await readdir(join(OUT, 'anime')).catch(() => []);
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      const data = await readJson(join(OUT, 'anime', file), null);
      for (const episode of data?.episodes ?? []) {
        if (episode.slug && !episodes.has(episode.slug)) episodes.set(episode.slug, episode);
      }
    }
  }
  const todo = [];
  for (const episode of episodes.values()) {
    if (!(await exists(join(OUT, 'watch', `${episode.slug}.json`)))) todo.push(episode);
  }
  console.log(`  ${todo.length} episode perlu diambil`);
  await pool(todo, async (episode) => {
    const data = await player(episode.slug);
    await writeJson(join(OUT, 'watch', `${episode.slug}.json`), data);
  });
}

console.log('6/6 meta');
const counts = {
  generated_at: new Date().toISOString(),
  latest: feeds.length,
  series: series.length,
  duration_seconds: Math.round((Date.now() - started) / 1000),
};
await writeJson(join(OUT, 'meta.json'), counts);
console.log(counts);

await closeTransport();
process.exit(0);

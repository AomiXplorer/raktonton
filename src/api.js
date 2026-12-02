import * as source from './source.js';
import { cacheSize } from './cache.js';
import { transportStats } from './transport.js';

const toInt = (value, fallback) => {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(parsed) ? parsed : fallback;
};

function statusFor(message) {
  if (/tidak ditemukan/i.test(message)) return 404;
  if (/tidak valid|bilangan bulat/i.test(message)) return 400;
  return 502;
}

export async function resolveRequest(segments, params) {
  const [head, ...rest] = segments;
  try {
    if (head === 'latest') {
      return { body: await source.latest(Math.max(1, toInt(params.get('page'), 1))) };
    }
    if (head === 'catalog') {
      return {
        body: await source.catalog({
          page: Math.max(1, toInt(params.get('page'), 1)),
          perPage: Math.min(48, Math.max(1, toInt(params.get('perPage'), 24))),
          search: String(params.get('q') ?? ''),
        }),
      };
    }
    if (head === 'anime' && rest[0]) {
      return { body: await source.detail(decodeURIComponent(rest[0])) };
    }
    if (head === 'watch' && rest[0]) {
      return { body: await source.player(decodeURIComponent(rest[0])) };
    }
    if (head === 'schedule') {
      return { body: await source.schedule() };
    }
    if (head === 'health' || !head) {
      return {
        body: { ok: true, cache: cacheSize(), ...transportStats(), uptime: Math.round(process.uptime()) },
      };
    }
    return { status: 404, body: { error: 'Endpoint tidak dikenal' } };
  } catch (error) {
    return { status: statusFor(error.message), body: { error: error.message } };
  }
}

export function segmentsFrom(pathname) {
  return pathname
    .replace(/^\/api\/?/, '')
    .split('/')
    .filter(Boolean);
}

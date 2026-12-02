import { resolveRequest } from './api.js';

export async function respond(req, res, segments) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const { status = 200, body } = await resolveRequest(segments, url.searchParams);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', status === 200 ? 'public, max-age=30, stale-while-revalidate=120' : 'no-store');
  res.end(JSON.stringify(body));
}

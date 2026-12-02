import { existsSync } from 'node:fs';
import { chromium as playwrightChromium } from 'playwright-core';

const BASE_URL = process.env.SOURCE_BASE_URL || 'https://v2.samehadaku.how';
const USER_AGENT =
  process.env.SOURCE_USER_AGENT ||
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36';
const SERVERLESS = Boolean(process.env.VERCEL);
const TIMEOUT = Number(process.env.FETCH_TIMEOUT_MS || (SERVERLESS ? 25000 : 45000));
const CHALLENGE = /Just a moment|cf-challenge|challenge-platform|Attention Required|Enable JavaScript and cookies/i;

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/microsoft-edge',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
].filter(Boolean);

async function resolveExecutable() {
  const local = CHROME_CANDIDATES.find((path) => existsSync(path));
  if (local) return { executablePath: local, args: [] };
  if (SERVERLESS) {
    const { default: serverlessChromium } = await import('@sparticuz/chromium');
    serverlessChromium.setGraphicsMode = true;
    const executablePath = await serverlessChromium.executablePath();
    return { executablePath, args: serverlessChromium.args };
  }
  const bundled = playwrightChromium.executablePath();
  return { executablePath: bundled && existsSync(bundled) ? bundled : null, args: [] };
}

const POOL_SIZE = Math.max(1, Number(process.env.BROWSER_POOL || (SERVERLESS ? 1 : 2)));
let browserPromise = null;
let contextPromise = null;
let pages = [];
let idle = [];
let waiting = [];
let creating = 0;

async function clearChallenge(page) {
  const deadline = Date.now() + (SERVERLESS ? 18000 : 30000);
  while (Date.now() < deadline) {
    const html = await page.content();
    if (!CHALLENGE.test(html.slice(0, 6000))) return true;
    await page.waitForTimeout(800);
  }
  return false;
}
let browserBroken = false;
let directHits = 0;
let browserHits = 0;

async function launch() {
  const { executablePath, args } = await resolveExecutable();
  if (!executablePath) throw new Error('Chrome tidak ditemukan. Set CHROME_PATH ke binary Chrome/Chromium.');
  const browser = await playwrightChromium.launch({
    executablePath,
    headless: true,
    args: [
      ...args,
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--disable-blink-features=AutomationControlled',
      '--no-first-run',
      '--mute-audio',
    ],
  });
  return browser;
}

async function ensureContext() {
  if (!browserPromise) browserPromise = launch();
  const browser = await browserPromise;
  if (!contextPromise) {
    contextPromise = (async () => {
      const context = await browser.newContext({
        userAgent: USER_AGENT,
        locale: 'id-ID',
        timezoneId: 'Asia/Jakarta',
        viewport: { width: 1440, height: 900 },
        javaScriptEnabled: true,
      });
      await context.route('**/*', (route) => {
        const type = route.request().resourceType();
        if (type === 'image' || type === 'media' || type === 'font' || type === 'stylesheet') return route.abort();
        return route.continue();
      });
      return context;
    })();
  }
  return contextPromise;
}

async function newPage() {
  const context = await ensureContext();
  const page = await context.newPage();
  page.setDefaultTimeout(TIMEOUT);
  await page.goto(BASE_URL + '/', { waitUntil: 'domcontentloaded', timeout: TIMEOUT });
  if (!(await clearChallenge(page))) throw new Error('Cloudflare challenge tidak selesai');
  return page;
}


async function acquirePage() {
  if (idle.length) return idle.pop();
  if (pages.length + creating < POOL_SIZE) {
    creating += 1;
    try {
      const page = await newPage();
      pages.push(page);
      return page;
    } finally {
      creating -= 1;
    }
  }
  return new Promise((resolve) => waiting.push(resolve));
}

function releasePage(page) {
  if (page.isClosed()) {
    pages = pages.filter((item) => item !== page);
    const next = waiting.shift();
    if (next) {
      newPage()
        .then((fresh) => {
          pages.push(fresh);
          next(fresh);
        })
        .catch(() => next(page));
    }
    return;
  }
  const next = waiting.shift();
  if (next) return next(page);
  idle.push(page);
}

async function withPage(task) {
  const page = await acquirePage();
  try {
    return await task(page);
  } finally {
    if (!page.isClosed()) releasePage(page);
  }
}

async function direct(url, accept) {
  const response = await fetch(url, {
    headers: {
      'User-Agent': USER_AGENT,
      Accept: accept,
      'Accept-Language': 'id-ID,id;q=0.9,en;q=0.8',
    },
    signal: AbortSignal.timeout(SERVERLESS ? 6000 : TIMEOUT),
    redirect: 'follow',
  });
  const text = await response.text();
  return {
    status: response.status,
    contentType: response.headers.get('content-type') || '',
    headers: Object.fromEntries(response.headers),
    text,
    challenged: CHALLENGE.test(text.slice(0, 4000)),
  };
}

async function throughBrowser(url, accept) {
  if (accept.includes('json')) {
    const result = await withPage((page) =>
      page.evaluate(
        async ([target, acceptHeader]) => {
        const response = await fetch(target, { headers: { Accept: acceptHeader }, credentials: 'include' });
        const headers = {};
        response.headers.forEach((value, key) => {
          headers[key.toLowerCase()] = value;
        });
        return { status: response.status, contentType: headers['content-type'] || '', headers, text: await response.text() };
      },
        [url, accept],
      ),
    );
    if (CHALLENGE.test(result.text.slice(0, 4000))) throw new Error('Cloudflare challenge belum selesai');
    return { ...result, challenged: false };
  }
  return withPage(async (page) => {
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: TIMEOUT });
    await page.waitForTimeout(150);
    let html = await page.content();
    if (CHALLENGE.test(html.slice(0, 6000))) {
      if (!(await clearChallenge(page))) throw new Error('Cloudflare challenge tidak selesai');
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: TIMEOUT });
      await page.waitForTimeout(150);
      html = await page.content();
    }
    return {
      status: response ? response.status() : 200,
      contentType: response ? response.headers()['content-type'] || 'text/html' : 'text/html',
      headers: response ? response.headers() : {},
      text: html,
      challenged: CHALLENGE.test(html.slice(0, 6000)),
    };
  });
}

export async function fetchText(url, { accept = 'text/html,application/xhtml+xml', forceBrowser = false } = {}) {
  if (!forceBrowser && process.env.FETCH_MODE !== 'browser') {
    try {
      const result = await direct(url, accept);
      if (result.status < 400 && !result.challenged) {
        directHits += 1;
        return result;
      }
    } catch {
      // lanjut ke browser
    }
  }
  if (browserBroken) throw new Error('Pengambil data browser tidak tersedia');
  browserHits += 1;
  try {
    const result = await throughBrowser(url, accept);
    if (result.status >= 400) throw new Error(`Sumber mengembalikan HTTP ${result.status} untuk ${url}`);
    return result;
  } catch (error) {
    if (/Executable doesn't exist|Chrome tidak ditemukan|ENOENT|browserType\.launch|Target (page|closed)|Cannot find module/i.test(error.message)) {
      browserBroken = true;
      await closeBrowser();
    }
    throw error;
  }
}

async function closeBrowser() {
  if (browserPromise) {
    const browser = await browserPromise.catch(() => null);
    if (browser) await browser.close().catch(() => {});
  }
  browserPromise = null;
  contextPromise = null;
}

export async function closeTransport() {
  if (contextPromise) {
    const context = await contextPromise.catch(() => null);
    if (context) await context.close().catch(() => {});
  }
  contextPromise = null;
  pages = [];
  idle = [];
  waiting = [];
  await closeBrowser();
}

export function transportStats() {
  return { baseUrl: BASE_URL, direct: directHits, browser: browserHits, browserBroken, serverless: SERVERLESS };
}

export { BASE_URL };

import { routeHub } from './routes';
import appJs from 'asset:app-js';
import appCss from 'asset:app-css';
import serviceWorker from 'asset:service-worker';
import icon192 from 'asset:icon-192';
import icon512 from 'asset:icon-512';
import appleIcon from 'asset:apple-touch-icon';
import dateCardCovers from 'asset:date-card-covers';

type Env = Record<string, unknown>;
const decodeBase64 = (value: string) => {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
};

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data:",
  "connect-src 'self'",
  "manifest-src 'self'",
  "worker-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self' https:",
  "frame-ancestors 'none'",
].join('; ');

function headers(contentType: string, cache = 'public, max-age=300') {
  return {
    'content-type': contentType,
    'cache-control': cache,
    'content-security-policy': CSP,
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'strict-origin-when-cross-origin',
    'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  };
}

function html(path: string) {
  const title = path === '/setup' ? 'Set up your space · Date Organiser'
    : path === '/set-password' ? 'Sign up · Date Organiser'
    : path === '/setup/guide/openai' ? 'OpenAI setup guide · Date Organiser' : 'Date Organiser';
  return `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#f8f3fb"><meta name="referrer" content="no-referrer"><meta name="description" content="Make time for the things you love doing together."><title>${title}</title><link rel="manifest" href="/manifest.webmanifest"><link rel="icon" href="/icon-192.png"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><link rel="stylesheet" href="/assets/app.css"><script src="/assets/app.js" defer></script></head><body><div id="root"><main class="loading-screen"><div class="brand-mark">d.</div><p role="status"><span class="loading-spinner" aria-hidden="true"></span> Opening your Date Organiser…</p></main></div></body></html>`;
}

const manifest = JSON.stringify({
  name: 'Date Organiser', short_name: 'Date Organiser', description: 'Make time for the things you love doing together.',
  start_url: '/', display: 'standalone', background_color: '#f8f3fb', theme_color: '#f8f3fb',
  icons: [
    { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
    { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
  ],
});

export function serveAssets(request: Request): Response {
    const url = new URL(request.url);
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', { status: 405, headers: { allow: 'GET, HEAD' } });
    let body: BodyInit;
    let type = 'text/plain; charset=utf-8';
    let cache = 'public, max-age=300';
    switch (url.pathname) {
      case '/':
      case '/set-password':
      case '/setup':
      case '/setup/guide':
      case '/setup/guide/openai':
        body = html(url.pathname); type = 'text/html; charset=utf-8'; cache = 'no-store'; break;
      case '/assets/app.js':
        body = appJs; type = 'text/javascript; charset=utf-8'; cache = 'no-cache'; break;
      case '/assets/app.css':
        body = appCss; type = 'text/css; charset=utf-8'; cache = 'no-cache'; break;
      case '/sw.js':
        body = serviceWorker; type = 'text/javascript; charset=utf-8'; cache = 'no-cache'; break;
      case '/manifest.webmanifest':
        body = manifest; type = 'application/manifest+json; charset=utf-8'; break;
      case '/icon-192.png':
        body = decodeBase64(icon192); type = 'image/png'; cache = 'public, max-age=31536000, immutable'; break;
      case '/icon-512.png':
        body = decodeBase64(icon512); type = 'image/png'; cache = 'public, max-age=31536000, immutable'; break;
      case '/apple-touch-icon.png':
        body = decodeBase64(appleIcon); type = 'image/png'; cache = 'public, max-age=31536000, immutable'; break;
      default:
        if (url.pathname.startsWith('/date-cards/')) {
          const filename = url.pathname.slice('/date-cards/'.length);
          if (Object.hasOwn(dateCardCovers, filename)) {
            body = decodeBase64(dateCardCovers[filename]); type = 'image/webp'; cache = 'public, max-age=86400'; break;
          }
        }
        return new Response('Not found', { status: 404, headers: headers('text/plain; charset=utf-8', 'no-store') });
    }
    return new Response(request.method === 'HEAD' ? null : body, { headers: headers(type, cache) });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return await routeHub(request, env, fetch) ?? serveAssets(request);
  },
};

// HTTP-Teil: nur lesend. Erst die Methode, dann der Pfad, dann die Anmeldung.
import { createHmac, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createAuth } from './auth.mjs';
import { createModel } from './model.mjs';
import { createPoller } from './poll.mjs';
import { createPosters } from './posters.mjs';
import { loadStatics } from './statics.mjs';
import { createUpstream } from './upstream.mjs';

const BASE = '/lenzflix-queue/';
const POSTER = `${BASE}api/poster/`;
// Wie charts-worker/public/_headers
const SECURITY = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};
const ERRORS = { unauthorized: 401, 'not-found': 404, 'method-not-allowed': 405, internal: 500, 'auth-unavailable': 502, busy: 503 };

function send(req, res, status, headers, body = '') {
  const data = Buffer.isBuffer(body) ? body : Buffer.from(body);
  res.writeHead(status, { ...SECURITY, ...headers, ...(status === 304 ? {} : { 'Content-Length': data.length }) });
  res.end(req.method === 'HEAD' || status === 304 ? undefined : data);
}

const sendJson = (req, res, status, value, headers = {}) => send(req, res, status,
  { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers }, JSON.stringify(value));

const sendError = (req, res, error, headers) => sendJson(req, res, ERRORS[error], { error }, headers);

function sendFile(req, res, file) {
  const headers = { 'Cache-Control': file.cache, ETag: file.etag };
  // Ein Proxy darf die Kennung beim Komprimieren abschwächen (W/"…").
  const known = String(req.headers['if-none-match'] || '').split(',').map((t) => t.trim().replace(/^W\//, ''));
  if (known.includes(file.etag)) return send(req, res, 304, headers);
  return send(req, res, 200, { ...headers, 'Content-Type': file.type }, file.body);
}

/**
 * @param {object} o
 * @param {ReturnType<import('./config.mjs').loadConfig>} o.config
 * @param {typeof fetch} [o.fetchImpl]
 * @param {(file: string) => Promise<object>} [o.readHelper] liest die Statusdatei des Hilfsskripts
 * @param {() => number} [o.now]
 * @param {(line: string) => void} [o.log] bekommt nur Kurzcodes wie „sab: timeout“
 * @param {string} [o.publicDir]
 * @param {{ waitMs?: number, timeouts?: object }} [o.limits] nur für Tests und Harness
 */
export function createHandler({ config, fetchImpl = fetch, readHelper, now = Date.now, log = console.log,
  publicDir = fileURLToPath(new URL('../public/', import.meta.url)), limits = {} }) {
  const secret = randomBytes(32);
  const opaque = (scope, value) => createHmac('sha256', secret).update(`${scope}|${value}`).digest('base64url').slice(0, 22);
  const files = loadStatics(publicDir);
  const upstream = createUpstream({ config, fetchImpl, timeouts: limits.timeouts });
  const auth = createAuth({ upstream, now, log });
  const poller = createPoller({ config, upstream, now, log, waitMs: limits.waitMs, readHelper });
  const model = createModel({ opaque });
  const posters = createPosters({ upstream, now });

  async function api(req, res, path) {
    const session = await auth.check(req.headers.authorization);
    if (session.error) return sendError(req, res, session.error);
    if (path === `${BASE}api/queue`) {
      await poller.refresh();
      const result = model.build({ sources: poller.sources, speed: poller.speed.value, userId: session.userId, time: now() });
      posters.setCurrent(result.posters);
      return sendJson(req, res, 200, result.body);
    }
    const image = await posters.get(path.slice(POSTER.length));
    if (!image) return sendError(req, res, 'not-found');
    return send(req, res, 200, { 'Content-Type': image.type, 'Cache-Control': 'private, max-age=3600', Vary: 'Authorization' }, image.body);
  }

  async function route(req, res) {
    // Connection: close, damit ein ungelesener Anfragekörper die Verbindung nicht offen hält
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendError(req, res, 'method-not-allowed', { Allow: 'GET, HEAD', Connection: 'close' });
    const [path, query = ''] = req.url.split('?', 2); // bewusst ohne Dekodieren: Es gelten nur exakte Pfade
    if (path === '/healthz') return send(req, res, 200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }, 'ok');
    if (path === `${BASE}api/queue` || path.startsWith(POSTER)) return api(req, res, path);
    if (path === BASE.slice(0, -1)) {
      const theme = /(?:^|&)theme=([a-z]{1,16})(?:&|$)/.exec(query); // sonst ginge das gewählte Design verloren
      return send(req, res, 308, { Location: BASE + (theme ? `?theme=${theme[1]}` : ''), 'Cache-Control': 'no-cache' });
    }
    const file = path.startsWith(BASE) ? files.get(path.slice(BASE.length) || 'index.html') : null;
    return file ? sendFile(req, res, file) : sendError(req, res, 'not-found');
  }

  const handler = (req, res) => {
    route(req, res).catch(() => {
      log('http: internal');
      if (res.headersSent) res.destroy();
      else sendError(req, res, 'internal');
    });
  };
  // CONNECT und „Expect“ beantwortet Node sonst selbst: Auch dort gilt „nur GET und HEAD“.
  handler.attach = (server) => {
    server.on('checkContinue', handler);
    server.on('checkExpectation', handler);
    server.on('connect', (req, socket) => {
      socket.on('error', () => socket.destroy());
      socket.end('HTTP/1.1 405 Method Not Allowed\r\nAllow: GET, HEAD\r\nContent-Length: 0\r\nConnection: close\r\n\r\n', () => socket.destroy());
    });
    return server;
  };
  return handler;
}

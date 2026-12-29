// Lokaler Server für die Downloads-Seite (tools/download-queue/) mit erfundenen Daten.
// Start: node build/queue-dev.mjs [--port 5181]   Bindet nur 127.0.0.1, nichts verlässt den Rechner.
//   http://127.0.0.1:5181/lenzflix-queue/dev-login.html?theme=flix|plus|prime|retro&scene=<Szene>[&login=1]
//   Szenen: normal | leer | 150 | pausiert | ausfall-downloads | ausfall-titel | ausfall-wuensche | haengt | haengt-ohne-skript | defekt
//     haengt = hängende Importe mit Hilfsskript (alle vier Meldungen), haengt-ohne-skript = dieselben ohne; ausfall-* = Quelle fiel vor 7 Minuten aus.
//     Zusätzlich: ausfall-start (Download-Programm nie erreicht), abgelaufen (Anmeldung wird abgelehnt).
//   login=1: ohne Sitzung, zeigt das Formular. Jede Anmeldung klappt, ein Szenenname als Benutzername wählt die Szene.
// Es läuft der echte Dienst (createHandler), nur seine Quellen sind nachgebildet. Jeder dev-login bekommt ein eigenes
// Token „devscene-<Szene>-<n>“ und damit einen eigenen Dienst mit eigener Uhr: Fälle können parallel laufen.
// Der Fortschritt läuft in Echtzeit weiter (Laden → Entpacken → Einsortieren → weg).
import http from 'node:http';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import { loadConfig } from '../tools/download-queue/src/config.mjs';
import { createHandler } from '../tools/download-queue/src/http.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const PAGE_DIR = join(ROOT, 'tools', 'download-queue', 'public');
const SHARED_DIR = join(ROOT, 'charts-worker', 'public', 'lenzflix-stats'); // Rückfall, solange `npm run build` nicht kopiert hat
const HOST = '127.0.0.1';
const BASE = '/lenzflix-queue/';
const argPort = process.argv.indexOf('--port');
const PORT = argPort > 0 ? Number(process.argv[argPort + 1]) : Number(process.env.PORT) || 5181;

const SCENES = ['normal', 'leer', '150', 'pausiert', 'ausfall-downloads', 'ausfall-titel', 'ausfall-wuensche', 'haengt', 'haengt-ohne-skript', 'defekt', 'ausfall-start', 'abgelaufen'];
const ME = 'a1'.repeat(16);
const OTHER = 'b2'.repeat(16);
const USER = { Id: ME, Name: 'Testkonto' };
const GB = 1e9;
const MIB = 1024 * 1024;
const RATE = 46e6; // Bytes/s
const UNPACK_S = 45;
const IMPORT_S = 40;

const HELPER_FILE = join(ROOT, 'erfunden.json'); // wird nie gelesen, siehe readHelper
const CONFIG = loadConfig({
  SABNZBD_URL: 'http://sab.test', SABNZBD_API_KEY: 'erfunden-sab',
  RADARR_URL: 'http://radarr.test', RADARR_API_KEY: 'erfunden-radarr',
  SONARR_URL: 'http://sonarr.test', SONARR_API_KEY: 'erfunden-sonarr',
  SEERR_URL: 'http://seerr.test', SEERR_API_KEY: 'erfunden-seerr',
  JELLYFIN_URL: 'http://jellyfin.test', HELPER_STATUS_FILE: HELPER_FILE,
});

// ---- Erfundene Titel ------------------------------------------------------------------------------------------------

const TITLES = {
  duenen: { kind: 'movie', id: 11, title: 'Das Leuchten hinter den Dünen', year: 2025 },
  krause: { kind: 'movie', id: 12, title: 'Kapitän Krause und das Geheimnis der siebenundzwanzig verschwundenen Leuchttürme', year: 2024 },
  kartografin: { kind: 'movie', id: 13, title: 'Die Kartografin der Stille', year: 2023 },
  mondsteuer: { kind: 'movie', id: 14, title: 'Mondsteuer', year: 1987 },
  oktober: { kind: 'movie', id: 15, title: 'Ein Oktober ohne Dienstage', year: 2026, noPoster: true },
  protokoll: { kind: 'series', id: 21, title: 'Das Nordwind-Protokoll', year: 2022 },
  hafen: { kind: 'series', id: 22, title: 'Hafenmeisterei Süd', year: 2019 },
  zwieback: { kind: 'series', id: 23, title: 'Zwieback & Söhne', year: 2021 },
  orbit: { kind: 'series', id: 24, title: 'Orbit der langen Schatten', year: 2024 },
  donau: { kind: 'series', id: 25, title: 'Donaudampfschifffahrtsgesellschaftskapitänsgeschichten', year: 2020 },
};

const movie = (key, gb, extra) => ({ title: TITLES[key], bytes: gb * GB, episodes: [], ...extra });
const show = (key, season, episodes, gb, extra) => ({ title: TITLES[key], season, episodes, bytes: gb * GB, ...extra });
const each = (key, season, episodes, gb, extra) => episodes.map((e) => show(key, season, [e], gb * (0.9 + (e % 4) * 0.07), extra));
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

/** Von mir angefragt: alle Staffeln bzw. der Film. Der Rest gehört anderen Konten. */
const WISHES = [
  { key: 'kartografin', user: ME },
  { key: 'protokoll', user: ME, seasons: [2] },
  { key: 'hafen', user: ME, seasons: [4] },
  { key: 'duenen', user: OTHER },
  { key: 'zwieback', user: OTHER, seasons: [1] },
];

const NORMAL = () => [
  movie('duenen', 14.2, { got: 0.41 }),
  ...each('protokoll', 2, range(3, 12), 2.4),
  movie('krause', 21.7),
  show('zwieback', 1, range(1, 10), 38.5),
  { title: null, bytes: 1.3 * GB, episodes: [] },
  movie('kartografin', 11.8),
  ...each('orbit', 4, [3, 4, 5, 8], 3.1),
  show('donau', 0, [2], 0.7),
  movie('oktober', 62.4),
  movie('mondsteuer', 7.9),
];

/** `fixed`: Zustand bleibt stehen, statt mit der Zeit weiterzulaufen. */
const UNPACKING = () => ({ ...show('hafen', 4, [6], 3.4), fixed: 'unpacking' });

function manyJobs() {
  const keys = Object.keys(TITLES);
  const jobs = [];
  for (let i = 0; jobs.length < 150; i++) {
    const key = keys[i % keys.length];
    const season = 1 + Math.floor(i / keys.length);
    if (TITLES[key].kind === 'movie') jobs.push(movie(key, 6 + (i % 7) * 3.3));
    else if (i % 4 === 0) jobs.push(...each(key, season, range(1, 8), 2.2));
    else if (i % 4 === 1) jobs.push(show(key, season, range(1, 10), 24));
    else jobs.push(...each(key, season, [1, 2, 5], 1.6));
  }
  jobs[0].got = 0.2;
  return jobs.slice(0, 150);
}

/** `helper`: Wert, den das Hilfsskript für diesen Auftrag meldet. */
const STUCK = () => [
  { ...movie('mondsteuer', 7.9), fixed: 'review', helper: 'manual' },
  { ...show('orbit', 3, range(1, 8), 26), fixed: 'review', helper: 'auto' },
  { ...show('hafen', 4, [6], 3.4), fixed: 'review', helper: 'later' },
  { ...show('protokoll', 2, [2], 2.4), fixed: 'review', helper: 'title' },
  ...NORMAL().slice(0, 12),
];

const WORLDS = {
  leer: () => [],
  150: manyJobs,
  pausiert: NORMAL,
  haengt: STUCK,
  'haengt-ohne-skript': STUCK,
  defekt: () => [{ ...movie('krause', 21.7), fixed: 'failed' }, { ...show('protokoll', 2, [2], 2.4), fixed: 'failed' }, movie('duenen', 14.2, { got: 0.41 }), ...each('orbit', 4, [3, 4], 3.1)],
};

// ---- Nachgebildete Quellen --------------------------------------------------------------------------------------------

function createWorld(scene, clock) {
  const start = clock();
  const jobs = (WORLDS[scene] || (() => [UNPACKING(), ...NORMAL()]))().map((j, i) => ({ ...j, nzo: `SABnzbd_nzo_dev${i}`, record: 1000 + i }));
  const paused = scene === 'pausiert';

  /** Zustand aller Aufträge zur Zeit t: { job, state, left }, Verschwundenes fehlt. */
  function snapshot() {
    const elapsed = paused ? 0 : (clock() - start) / 1000;
    let budget = elapsed * RATE;
    let seconds = 0;
    const out = [];
    for (const job of jobs) {
      if (job.fixed) {
        out.push({ job, state: job.fixed, left: 0 });
        continue;
      }
      const open = job.bytes * (1 - (job.got || 0));
      if (budget < open) {
        out.push({ job, state: 'queued', left: open - budget });
        budget = 0;
        continue;
      }
      budget -= open;
      seconds += open / RATE;
      const since = elapsed - seconds;
      if (since < UNPACK_S) out.push({ job, state: 'unpacking', left: 0 });
      else if (since < UNPACK_S + IMPORT_S) out.push({ job, state: 'importing', left: 0 });
    }
    return out;
  }

  const speed = () => (paused ? 0 : RATE * (1 + 0.06 * Math.sin(clock() / 7000)));

  function sabQueue(startAt) {
    const list = snapshot().filter((s) => s.state === 'queued');
    return {
      queue: {
        paused, status: paused ? 'Paused' : 'Downloading', kbpersec: (speed() / 1024).toFixed(2), noofslots: list.length, noofslots_total: list.length,
        slots: list.slice(startAt, startAt + 100).map(({ job, left }, i) => ({
          nzo_id: job.nzo, filename: 'Erfundener.Auftragsname', status: paused ? 'Paused' : i + startAt === 0 ? 'Downloading' : 'Queued',
          mb: (job.bytes / MIB).toFixed(2), mbleft: (left / MIB).toFixed(2),
        })),
      },
    };
  }

  function sabHistory() {
    const status = { unpacking: 'Extracting', importing: 'Completed', review: 'Completed', failed: 'Failed' };
    return {
      history: {
        slots: snapshot().filter((s) => status[s.state]).map(({ job, state }) => ({
          nzo_id: job.nzo, name: 'Erfundener.Auftragsname', status: status[state], bytes: job.bytes, completed: Math.floor(clock() / 1000) - 60,
        })),
      },
    };
  }

  function arrQueue(kind) {
    const tracked = { review: 'importBlocked', importing: 'importPending', failed: 'failedPending' };
    const records = [];
    const list = snapshot();
    const front = list.find((s) => s.state === 'queued');
    for (const entryState of list) {
      const { job, state, left } = entryState;
      if (!job.title || job.title.kind !== kind) continue;
      const t = job.title;
      const entry = { id: t.id, title: t.title, year: t.year, tmdbId: 9000 + t.id, tvdbId: 8000 + t.id, images: t.noPoster ? [] : [{ coverType: 'poster' }] };
      const base = { downloadId: job.nzo, title: 'Erfundener.Release.Name', status: state !== 'queued' ? 'completed' : entryState === front ? 'downloading' : 'queued', trackedDownloadState: tracked[state] || 'downloading', trackedDownloadStatus: 'ok', size: job.bytes, sizeleft: left };
      if (kind === 'movie') records.push({ ...base, id: job.record, movie: entry });
      else job.episodes.forEach((e) => records.push({ ...base, id: job.record * 100 + e, series: entry, episode: { seasonNumber: job.season, episodeNumber: e } }));
    }
    return records;
  }

  async function readHelper() {
    if (scene === 'haengt-ohne-skript') throw new Error('keine Statusdatei');
    return { at: clock(), busy: new Set(), jobs: new Map(jobs.filter((j) => j.helper).map((j) => [j.nzo.toLowerCase(), j.helper])) };
  }

  return { sabQueue, sabHistory, arrQueue, readHelper };
}

function seerrRequests() {
  const results = WISHES.map((w) => ({
    type: TITLES[w.key].kind === 'movie' ? 'movie' : 'tv', status: 2,
    media: { tmdbId: 9000 + TITLES[w.key].id, tvdbId: 8000 + TITLES[w.key].id },
    seasons: (w.seasons || []).map((n) => ({ seasonNumber: n })),
    requestedBy: { jellyfinUserId: w.user, displayName: 'Erfundener Name' },
  }));
  return { pageInfo: { results: results.length }, results };
}

/** Kleines erfundenes Poster: Verlauf, Scheibe und Bergkante, Farben je Titel. */
function posterPng(seed) {
  const w = 200;
  const h = 300;
  const hue = (seed * 67) % 360;
  const rgb = (deg, s, l) => [0, 8, 4].map((n) => {
    const k = (n + deg / 30) % 12;
    return Math.round(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  });
  const top = rgb(hue, 0.6, 0.52);
  const low = rgb((hue + 45) % 360, 0.65, 0.16);
  const disc = rgb((hue + 180) % 360, 0.7, 0.74);
  const cx = 60 + (seed * 37) % 80;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const t = y / h;
      let c = top.map((v, i) => v + (low[i] - v) * t);
      if ((x - cx) ** 2 + (y - 105) ** 2 < 42 ** 2) c = disc;
      const ridge = 195 + 26 * Math.sin((x + seed * 20) / 23) + 14 * Math.sin(x / 9 + seed);
      if (y > ridge) c = low.map((v) => v * (y > ridge + 45 ? 0.45 : 0.75));
      raw.set(c.map(Math.round), y * (w * 3 + 1) + 1 + x * 3);
    }
  }
  const chunk = (type, data) => {
    const out = Buffer.alloc(data.length + 12);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 'latin1');
    data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, data.length + 8)), data.length + 8);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const jsonRes = (value) => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });

function createFetch(scene, world, st) {
  const dead = (host) => (scene === 'ausfall-start' && host === 'sab.test') || (scene === 'ausfall-wuensche' && host === 'seerr.test')
    || (st.live && ((scene === 'ausfall-downloads' && host === 'sab.test') || (scene === 'ausfall-titel' && (host === 'radarr.test' || host === 'sonarr.test'))));
  return async (input) => {
    const url = new URL(input);
    if (dead(url.hostname)) return new Response('', { status: 503 });
    if (url.hostname === 'jellyfin.test') return st.live && scene === 'abgelaufen' ? new Response('', { status: 401 }) : jsonRes(USER);
    if (url.hostname === 'sab.test') return jsonRes(url.searchParams.get('mode') === 'queue' ? world.sabQueue(Number(url.searchParams.get('start'))) : world.sabHistory());
    if (url.hostname === 'seerr.test') return jsonRes(seerrRequests());
    const cover = /^\/api\/v3\/mediacover\/(\d+)\//.exec(url.pathname);
    if (cover) return new Response(posterPng(Number(cover[1])), { headers: { 'Content-Type': 'image/png' } });
    const records = world.arrQueue(url.hostname === 'radarr.test' ? 'movie' : 'series');
    const page = Number(url.searchParams.get('page'));
    const size = Number(url.searchParams.get('pageSize'));
    return jsonRes({ totalRecords: records.length, records: records.slice((page - 1) * size, page * size) });
  };
}

// ---- Je Token ein eigener Dienst ----------------------------------------------------------------------------------------

const services = new Map();
let counter = 0;
const newToken = (scene) => `devscene-${SCENES.includes(scene) ? scene : 'normal'}-${Date.now().toString(36)}${counter++}`;

/** Ein Aufruf am Dienst vorbei an HTTP, damit Ausfall-Szenen schon einen (alten) Stand haben. */
const prime = (handler, token) => new Promise((done) => {
  handler({ method: 'GET', url: `${BASE}api/queue`, headers: { authorization: `MediaBrowser Token="${token}"` } }, { writeHead() {}, end: done });
});

function serviceFor(token) {
  const m = /^devscene-([a-z0-9-]+)-[a-z0-9]+$/.exec(token || '');
  if (!m || !SCENES.includes(m[1])) return null;
  if (!services.has(token)) {
    const st = { live: false, offset: m[1].startsWith('ausfall-') ? -7 * 60000 : 0 };
    const now = () => Date.now() + st.offset;
    const world = createWorld(m[1], now);
    const handler = createHandler({ config: CONFIG, fetchImpl: createFetch(m[1], world, st), readHelper: world.readHelper, now, log() {}, publicDir: PAGE_DIR });
    const ready = (st.offset ? prime(handler, token) : Promise.resolve()).then(() => {
      st.offset = 0;
      st.live = true;
      return handler;
    });
    services.set(token, ready);
    if (services.size > 60) services.delete(services.keys().next().value);
  }
  return services.get(token);
}

function loginPage(q) {
  const token = q.get('login') ? '' : newToken(q.get('scene'));
  const creds = JSON.stringify({ Servers: [{ Id: 'devserver', AccessToken: token, UserId: ME }] });
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><title>Dev-Login</title></head><body><p>Dev-Login …</p><script>
(function () {
  var theme = new URLSearchParams(location.search).get('theme');
  ['lfx-stats-auth', 'lfx-stats-ignore-web', 'jellyfin_credentials'].forEach(function (k) { localStorage.removeItem(k); });
  if (${JSON.stringify(token)}) localStorage.setItem('jellyfin_credentials', ${JSON.stringify(creds)});
  location.replace('${BASE}' + (theme ? '?theme=' + encodeURIComponent(theme) : ''));
})();
</script></body></html>`;
}

const tokenOf = (req) => (/Token="([^"]*)"/.exec(req.headers.authorization || '') || [])[1];

function send(res, status, body, type = 'application/json; charset=utf-8', extra = {}) {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', ...extra });
  res.end(body);
}

async function readBody(req) {
  let text = '';
  for await (const part of req) text += part;
  try { return JSON.parse(text); } catch { return {}; }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${HOST}:${PORT}`);
  const p = url.pathname;
  try {
    if (p === '/') return send(res, 302, '', 'text/plain', { Location: `${BASE}dev-login.html?theme=flix&scene=normal` });
    if (p === `${BASE}dev-login.html`) return send(res, 200, loginPage(url.searchParams), 'text/html; charset=utf-8');
    if (p === '/System/Info/Public') return send(res, 200, JSON.stringify({ ServerName: 'Testserver', Version: '12.4.0' }));
    if (p === '/Users/Me') return serviceFor(tokenOf(req)) ? send(res, 200, JSON.stringify(USER)) : send(res, 401, '');
    if (p === '/Users/AuthenticateByName' && req.method === 'POST') {
      const body = await readBody(req);
      return send(res, 200, JSON.stringify({ AccessToken: newToken(body.Username), User: USER }));
    }
    if (p === '/Sessions/Logout') return send(res, 204, '');
    if (p.startsWith(`${BASE}api/`)) {
      // Fremdes Token: gleiche Antwort wie der Dienst
      const service = await serviceFor(tokenOf(req));
      return service ? service(req, res) : send(res, 401, '{"error":"unauthorized"}');
    }
    // Seite mit den echten Kopfzeilen des Dienstes; jedes Mal frisch gelesen, damit Änderungen sofort sichtbar sind
    const name = p.slice(BASE.length) || 'index.html';
    const shared = /^[A-Za-z0-9._-]+$/.test(name) && !existsSync(join(PAGE_DIR, name));
    return createHandler({ config: CONFIG, fetchImpl: () => Promise.reject(new Error('aus')), log() {}, publicDir: shared ? SHARED_DIR : PAGE_DIR })(req, res);
  } catch (e) {
    return send(res, 500, String(e && e.message), 'text/plain');
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Downloads-Dev-Server: http://${HOST}:${PORT}${BASE}dev-login.html?theme=flix|plus|prime|retro&scene=${SCENES.join('|')}`);
});

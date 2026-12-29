// Erfundene Upstreams für die Tests der Download-Warteschlange. Alle Fremdfelder tragen Köderwerte („KOEDER“).
import { Buffer } from 'node:buffer';
import { createServer, request } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../../../tools/download-queue/src/config.mjs';
import { createHandler } from '../../../tools/download-queue/src/http.mjs';

export const BASE = '/lenzflix-queue/';
export const USER_A = '0a1b2c3d4e5f60718293a4b5c6d7e8f9';
export const USER_B = 'ffffffffeeeeddddccccbbbbbbbbbbbb';
export const TOKEN_A = 'tokenAAAAAAAAAAAAAAA1';
export const TOKEN_B = 'tokenBBBBBBBBBBBBBBB2';
export const ENV = {
  SABNZBD_URL: 'http://sab-koeder:8080', SABNZBD_API_KEY: 'KOEDERsabkey01',
  RADARR_URL: 'http://radarr-koeder:7878', RADARR_API_KEY: 'KOEDERradarrkey',
  SONARR_URL: 'http://sonarr-koeder:8989', SONARR_API_KEY: 'KOEDERsonarrkey',
  SEERR_URL: 'http://seerr-koeder:5055', SEERR_API_KEY: 'KOEDERseerrkey==',
  JELLYFIN_URL: 'http://jellyfin-koeder:8096',
};
const MIB = 1024 * 1024;
export const mib = (n) => n * MIB;
export const dashed = (id) => id.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5').toUpperCase();

export const slot = (id, status, mb, mbleft, more = {}) => ({
  nzo_id: id, status, mb: String(mb), mbleft: String(mbleft), percentage: '1', filename: 'KOEDER.Release.1080p-GRP',
  cat: 'KOEDER-kat', script: 'KOEDER.py', password: 'KOEDER-pw', avg_age: '3d', ...more,
});
export const hist = (id, status, bytes, completed, more = {}) => ({
  nzo_id: id, status, bytes, completed, name: 'KOEDER.Release', nzb_name: 'KOEDER.nzb', storage: '/KOEDER/pfad', path: '/KOEDER/pfad',
  fail_message: 'KOEDER Fehlertext', url: 'http://indexer-koeder/x?apikey=KOEDER', stage_log: [{ name: 'KOEDER', actions: ['KOEDER.usenet.example'] }], ...more,
});
const arrJunk = {
  title: 'KOEDER.Release.2160p-GRP', indexer: 'KOEDER-Indexer', outputPath: '/KOEDER/pfad', errorMessage: 'KOEDER Fehlertext',
  downloadClient: 'KOEDER-Client', statusMessages: [{ title: 'KOEDER', messages: ['KOEDER Fehlertext'] }],
};
let recordId = 1;
export const movieRec = (downloadId, movie, more = {}) => ({
  ...arrJunk, id: recordId++, downloadId, status: 'downloading', trackedDownloadStatus: 'ok', trackedDownloadState: 'downloading', size: 1000, sizeleft: 500,
  movie: { path: '/KOEDER/filme', overview: 'KOEDER', images: [{ coverType: 'poster', remoteUrl: 'http://KOEDER/x.jpg' }], ...movie }, ...more,
});
export const epRec = (downloadId, series, season, episode, more = {}) => ({
  ...arrJunk, id: recordId++, downloadId, status: 'downloading', trackedDownloadStatus: 'ok', trackedDownloadState: 'downloading', size: 1000, sizeleft: 500,
  seasonNumber: season, episode: { seasonNumber: season, episodeNumber: episode, title: 'KOEDER Folgentitel' },
  series: { path: '/KOEDER/serien', images: [{ coverType: 'poster' }], ...series }, ...more,
});
export const request_ = (type, media, user, seasons, more = {}) => ({
  id: recordId++, type, status: 2, media: { ...media, serviceUrl: 'http://KOEDER' }, seasons: (seasons || []).map((n) => ({ seasonNumber: n })),
  requestedBy: { jellyfinUserId: user, email: 'KOEDER@example.org', jellyfinUsername: 'KOEDER-Name', plexToken: 'KOEDER' }, ...more,
});

export const FILM = { id: 11, title: 'Der stille Leuchtturm', year: 2024, tmdbId: 5001 };
export const FILM2 = { id: 12, title: 'Nordlicht', year: 2020, tmdbId: 5002 };
export const SERIE = { id: 21, title: 'Hafenlichter', year: 2019, tvdbId: 7001, tmdbId: 6001 };

const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json', 'x-koeder': 'KOEDER' } });

/** Zulässige Aufrufe, hier bewusst unabhängig vom Dienst formuliert. */
const ALLOWED = [
  /^http:\/\/sab-koeder:8080\/api\?mode=(queue|history)&output=json&start=\d+&limit=(100|60)&apikey=KOEDERsabkey01$/,
  /^http:\/\/radarr-koeder:7878\/api\/v3\/queue\?page=\d+&pageSize=200&includeMovie=true&includeUnknownMovieItems=false$/,
  /^http:\/\/sonarr-koeder:8989\/api\/v3\/queue\?page=\d+&pageSize=200&includeSeries=true&includeEpisode=true&includeUnknownSeriesItems=false$/,
  /^http:\/\/(radarr-koeder:7878|sonarr-koeder:8989)\/api\/v3\/mediacover\/\d+\/poster-500\.jpg$/,
  /^http:\/\/seerr-koeder:5055\/api\/v1\/request\?take=100&skip=\d+&sort=added&filter=all$/,
  /^http:\/\/jellyfin-koeder:8096\/Users\/Me$/,
];

/** Startet Dienst + erfundene Upstreams. state ist im Test frei änderbar. */
export async function startWorld({ helper, ...over } = {}, env = {}, limits = {}) {
  const state = {
    queue: { paused: false, status: 'Downloading', kbpersec: '10240.0', slots: [] }, history: [], radarr: [], sonarr: [], requests: [],
    users: { [TOKEN_A]: USER_A, [TOKEN_B]: USER_B }, broken: {}, posterType: 'image/jpeg', time: Date.UTC(2030, 0, 5, 12), ...over,
  };
  const calls = [];
  const logs = [];
  const leaks = []; // alles, was der Dienst nach außen gibt

  const answer = async (url, init) => {
    const u = new URL(url);
    const src = u.hostname.split('-')[0];
    const broken = state.broken[u.pathname.includes('mediacover') ? 'poster' : src];
    if (broken === 'timeout') throw Object.assign(new Error('KOEDER timeout'), { name: 'TimeoutError' });
    if (broken === 'haengt') return new Promise(() => {});
    if (broken === 'netz') throw new TypeError(`KOEDER fetch failed ${url}`);
    if (broken === 'html') return new Response('<html>KOEDER</html>', { status: 200, headers: { 'content-type': 'text/html' } });
    if (broken === 'abgelehnt') return json({ status: false, error: 'KOEDER API Key Incorrect' });
    if (broken) return json({ error: 'KOEDER' }, broken);
    if (src === 'jellyfin') {
      const id = state.users[/Token="([^"]*)"/.exec(init.headers.Authorization)[1]];
      return id ? json({ Id: id, Name: 'KOEDER-Name', ServerId: 'KOEDER' }) : json({ error: 'KOEDER' }, 401);
    }
    if (u.pathname.includes('mediacover')) return new Response(new Uint8Array(state.posterBytes || [1, 2, 3]), { headers: { 'content-type': state.posterType, 'x-koeder': 'KOEDER' } });
    const p = (k) => Number(u.searchParams.get(k));
    if (src === 'sab') {
      if (u.searchParams.get('mode') === 'history') return json({ history: { noofslots: state.history.length, slots: state.history } });
      const { slots, ...head } = state.queue;
      return json({ queue: { ...head, noofslots_total: slots.length, slots: slots.slice(p('start'), p('start') + p('limit')), diskspace1: 'KOEDER' } });
    }
    if (src === 'seerr') return json({ pageInfo: { results: state.requests.length }, results: state.requests.slice(p('skip'), p('skip') + p('take')) });
    const list = state[src];
    return json({ totalRecords: list.length, records: list.slice((p('page') - 1) * p('pageSize'), p('page') * p('pageSize')) });
  };
  const fetchImpl = (url, init) => {
    calls.push({ url, method: init.method, redirect: init.redirect, src: new URL(url).hostname.split('-')[0] });
    return answer(url, init);
  };

  const publicDir = mkdtempSync(join(tmpdir(), 'lfxq-'));
  for (const [name, text] of Object.entries({ 'index.html': '<!doctype html><title>x</title>', 'app.js': '1;', 'app.css': 'a{}', 'schrift.woff2': 'w', 'logo.svg': '<svg/>', '.env': 'KOEDER', 'notiz.json': 'KOEDER' })) writeFileSync(join(publicDir, name), text);
  mkdirSync(join(publicDir, 'ordner.js'));

  // Statusdatei des Hilfsskripts: echte Datei, nur wenn der Test eine angibt (null = eingerichtet, aber nicht da)
  const helperFile = join(publicDir, 'KOEDER-status.json');
  const setHelper = (value) => {
    if (value === null) rmSync(helperFile, { force: true });
    else writeFileSync(helperFile, typeof value === 'string' ? value : JSON.stringify({ version: 1, at: new Date(state.time).toISOString(), busy: [], jobs: {}, ...value }));
  };
  if (helper !== undefined) setHelper(helper);
  const helperEnv = helper === undefined ? {} : { HELPER_STATUS_FILE: helperFile };

  const handler = createHandler({ config: loadConfig({ ...ENV, ...helperEnv, ...env }), fetchImpl, now: () => state.time, log: (l) => logs.push(String(l)), publicDir, limits });
  const server = handler.attach(createServer(handler));
  await new Promise((done) => { server.listen(0, '127.0.0.1', done); });

  /** Roher Aufruf (kein fetch), damit Pfade unverändert ankommen. */
  const send = (path, { method = 'GET', token, headers = {}, body } = {}) => new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: server.address().port, path, method, agent: false,
      headers: { ...(token ? { Authorization: `MediaBrowser Token="${token}"` } : {}), ...headers } }, (res) => {
      const parts = [];
      res.on('data', (c) => parts.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(parts);
        const text = raw.toString('utf8');
        leaks.push(text, JSON.stringify(res.headers));
        let data = null;
        try { data = JSON.parse(text); } catch { /* kein JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, raw, text, json: data });
      });
    });
    req.on('error', reject);
    req.end(body);
  });

  return {
    state, calls, logs, send, setHelper,
    port: server.address().port,
    count: (src) => calls.filter((c) => c.src === src).length,
    pass: (seconds) => { state.time += seconds * 1000; },
    queue: async (token = TOKEN_A) => {
      const res = await send(`${BASE}api/queue`, { token });
      if (res.status !== 200) throw new Error(`Status ${res.status}`);
      return res.json;
    },
    /** Prüft Mitschnitt und Lecks und räumt auf. Liefert Verstöße. */
    async close() {
      server.closeAllConnections();
      await new Promise((done) => { server.close(done); });
      rmSync(publicDir, { recursive: true, force: true });
      return {
        verboten: calls.filter((c) => c.method !== 'GET' || c.redirect !== 'error' || !ALLOWED.some((re) => re.test(c.url))),
        lecks: [...leaks, ...logs].filter((t) => /koeder|token[AB]{3}|sab_nzo|apikey|http:\/\//i.test(t)),
      };
    },
  };
}

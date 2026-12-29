// @vitest-environment node
// Dienst der Download-Warteschlange: Zugriff, Geheimhaltung, Upstream-Wächter, Ausfälle, Takt.
import { connect } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BASE, ENV, FILM, FILM2, SERIE, TOKEN_A, TOKEN_B, USER_A, dashed, epRec, hist, mib, movieRec, request_, slot, startWorld,
} from './fixtures/queue/world.mjs';
import { ConfigError, loadConfig } from '../tools/download-queue/src/config.mjs';
import { tokenFrom } from '../tools/download-queue/src/auth.mjs';

const API = `${BASE}api/queue`;
const worlds = [];
const world = async (...args) => { const w = await startWorld(...args); worlds.push(w); return w; };

// Gilt für jedes Szenario dieser Datei: nur erlaubte Aufrufe, kein Köderwert in Antwort, Kopfzeilen oder Log.
afterEach(async () => {
  for (const w of worlds.splice(0)) expect(await w.close()).toEqual({ verboten: [], lecks: [] });
});

const full = () => ({
  queue: { paused: false, status: 'Downloading', kbpersec: '10240.0', slots: [
    slot('SAB_nzo_a', 'Downloading', 1000, 250), slot('SAB_nzo_b', 'Queued', 2000, 2000), slot('SAB_nzo_x', 'Queued', 100, 100)] },
  history: [hist('SAB_nzo_c', 'Extracting', 5000, 0), hist('SAB_nzo_d', 'Completed', 6000, 1), hist('SAB_nzo_alt', 'Completed', 6000, 1)],
  radarr: [movieRec('sab_NZO_A', FILM), movieRec('SAB_nzo_d', FILM2, { trackedDownloadState: 'importBlocked', trackedDownloadStatus: 'warning' })],
  sonarr: [3, 1, 2].map((n) => epRec('SAB_nzo_b', SERIE, 2, n)),
  requests: [request_('movie', { tmdbId: 5001 }, dashed(USER_A))],
});

describe('Zugriff', () => {
  it('beantwortet jede andere Methode auf jedem Pfad mit 405, ohne Upstream-Aufruf', async () => {
    const w = await world(full());
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'TRACE', 'PROPFIND']) {
      for (const path of ['/', '/healthz', '/lenzflix-queue', BASE, `${BASE}app.js`, API, `${BASE}api/poster/x`, '/api?mode=pause']) {
        const res = await w.send(path, { method, token: TOKEN_A, headers: { 'X-HTTP-Method-Override': 'GET' } });
        expect([method, path, res.status, res.headers.allow, res.json]).toEqual([method, path, 405, 'GET, HEAD', { error: 'method-not-allowed' }]);
      }
    }
    expect((await w.send(API, { method: 'POST', token: TOKEN_A, body: 'x'.repeat(200000) }).catch(() => ({ status: 405 }))).status).toBe(405);
    expect(w.calls).toEqual([]);
  });

  it('beantwortet auch CONNECT und unbekannte Erwartungen selbst', async () => {
    const w = await world(full());
    const raw = (text) => new Promise((done, fail) => {
      let out = '';
      const s = connect(w.port, '127.0.0.1', () => s.write(text));
      s.on('data', (d) => { out += d; }).on('close', () => done(out.split('\r\n')[0])).on('error', fail);
    });
    const tail = 'Host: x\r\nConnection: close\r\n';
    expect(await raw(`CONNECT example.org:443 HTTP/1.1\r\n${tail}\r\n`)).toBe('HTTP/1.1 405 Method Not Allowed');
    for (const expectation of ['100-continue', 'irgendwas']) {
      expect(await raw(`POST ${API} HTTP/1.1\r\n${tail}Expect: ${expectation}\r\nContent-Length: 5\r\n\r\n`)).toBe('HTTP/1.1 405 Method Not Allowed');
    }
    expect(w.calls).toEqual([]);
  });

  it('verlangt für Liste und Poster ein gültiges Token und fragt sonst höchstens Jellyfin', async () => {
    const w = await world(full());
    const poster = (await w.queue()).items[0].poster;
    w.calls.length = 0;
    const bad = [
      undefined, '', 'Bearer abcdefghijkl', `MediaBrowser Token=${TOKEN_A}`, 'MediaBrowser Token=""', 'MediaBrowser Token="kurz"',
      'MediaBrowser Token="abc/../../defgh"', `MediaBrowser Token="${TOKEN_A}", Token="${TOKEN_A}"`, `MediaBrowser Token="${'a'.repeat(300)}"`, 'MediaBrowser Token="falschesToken123"',
    ];
    for (const path of [API, `${BASE}api/poster/${poster}`]) {
      for (const Authorization of bad) {
        const res = await w.send(path, { headers: Authorization === undefined ? {} : { Authorization } });
        expect([Authorization, res.status, res.json]).toEqual([Authorization, 401, { error: 'unauthorized' }]);
        expect(res.headers['cache-control']).toBe('no-store');
      }
      for (const query of [`?token=${TOKEN_A}`, `?ApiKey=${TOKEN_A}`]) expect((await w.send(path + query)).status).toBe(401);
      expect((await w.send(path, { headers: { 'X-Emby-Token': TOKEN_A, Cookie: `token=${TOKEN_A}` } })).status).toBe(401);
    }
    expect(w.calls.map((c) => c.src)).toEqual(['jellyfin']); // nur das wohlgeformte falsche, danach 30 s gemerkt
  });

  it('liest das Token auch aus dem vollständigen Kopf', () => {
    expect(tokenFrom(`MediaBrowser Client="LenzFlix Downloads", Device="Chrome, PC", Token="${TOKEN_A}"`)).toBe(TOKEN_A);
    expect(tokenFrom(`MediaBrowser Device="x Token=", Token="${TOKEN_A}`)).toBe(null);
  });

  it('verwirft böse Pfade und lässt keine Eingabe in eine Upstream-Adresse', async () => {
    const w = await world(full());
    await w.queue();
    w.calls.length = 0;
    for (const path of [
      `${BASE}../.env`, `${BASE}.env`, `${BASE}%2e%2e/server.mjs`, `${BASE}notiz.json`, `${BASE}ordner.js`, `${BASE}app.js/`, `${BASE}/app.js`, '//evil.example/x', '/lenzflix-queue/api', `${API}/`,
      `${BASE}api/poster/`, `${BASE}api/poster/11`, `${BASE}api/poster/../../queue`, `${BASE}api/poster/%2e%2e%2fsystem`, `${BASE}api/poster/${'A'.repeat(22)}`, `${BASE}api/poster/__proto__`, `${BASE}constructor`, 'http://evil.example/',
    ]) expect([path, (await w.send(path, { token: TOKEN_A })).status]).toEqual([path, 404]);
    expect(w.calls).toEqual([]);
    w.pass(100);
    expect((await w.send(`${API}?start=5&mode=pause&apikey=evil&page=9&host=evil`, { token: TOKEN_A })).status).toBe(200);
    expect(w.calls.length).toBeGreaterThan(4);
    expect(w.calls.filter((c) => /evil|pause|page=9|start=5/.test(c.url))).toEqual([]);
  });

  it('liefert statische Dateien mit Sicherheitsköpfen, ETag und HEAD ohne Körper', async () => {
    const w = await world();
    const page = await w.send(BASE);
    expect(page.status).toBe(200);
    expect(page.headers).toMatchObject({ 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' });
    expect(page.headers['content-security-policy']).toContain("default-src 'none'; script-src 'self'");
    const again = await w.send(BASE, { headers: { 'If-None-Match': `W/${page.headers.etag}` } });
    expect([again.status, again.text]).toEqual([304, '']);
    const head = await w.send(`${BASE}app.css`, { method: 'HEAD' });
    expect([head.status, head.text, head.headers['content-length']]).toEqual([200, '', '3']);
    expect((await w.send(`${BASE}schrift.woff2`)).headers['cache-control']).toMatch(/max-age=\d{5,}/);
    for (const [path, target] of [['', ''], ['?theme=plus', '?theme=plus'], ['?theme=//evil&x=1', '']]) {
      const moved = await w.send(`/lenzflix-queue${path}`);
      expect([moved.status, moved.headers.location]).toEqual([308, BASE + target]);
    }
    expect((await w.send('/healthz')).text).toBe('ok');
    expect((await w.send(API, { method: 'HEAD', token: TOKEN_A })).text).toBe('');
    for (const path of ['/x', API]) expect((await w.send(path)).headers['content-security-policy']).toBe(page.headers['content-security-policy']);
  });
});

describe('Anmeldung und Jellyfin', () => {
  it('merkt sich ein Ergebnis 60 s und legt gleichzeitige Prüfungen zusammen', async () => {
    const w = await world(full());
    await Promise.all(Array.from({ length: 12 }, () => w.queue()));
    w.pass(59);
    await w.queue();
    expect(w.count('jellyfin')).toBe(1);
    w.pass(2);
    await w.queue();
    expect(w.count('jellyfin')).toBe(2);
  });

  it.each(['timeout', 'netz', 500, 503, 'html'])('überbrückt %s höchstens 10 min, aber nur für bekannte Token', async (kind) => {
    const w = await world(full());
    await w.queue();
    w.state.broken.jellyfin = kind;
    w.pass(120);
    expect((await w.send(API, { token: TOKEN_A })).status).toBe(200);
    const other = await w.send(API, { token: TOKEN_B });
    expect([other.status, other.json]).toEqual([502, { error: 'auth-unavailable' }]);
    w.pass(481);
    expect((await w.send(API, { token: TOKEN_A })).status).toBe(502);
    expect(w.logs.filter((l) => l.startsWith('jellyfin'))).toHaveLength(1);
  });

  it.each([401, 403])('überbrückt %s nie und vergisst die Anmeldung', async (status) => {
    const w = await world(full());
    await w.queue();
    w.pass(61);
    w.state.broken.jellyfin = status;
    expect((await w.send(API, { token: TOKEN_A })).status).toBe(401);
    w.state.broken.jellyfin = 500;
    expect((await w.send(API, { token: TOKEN_A })).status).toBe(401);
    w.pass(31);
    expect((await w.send(API, { token: TOKEN_A })).status).toBe(502);
    w.state.broken = {};
    expect((await w.send(API, { token: TOKEN_A })).status).toBe(200);
  });

  it('prüft höchstens 8 Token gleichzeitig', async () => {
    const w = await world({ broken: { jellyfin: 'haengt' } }, {}, { timeouts: { jellyfin: 300 } });
    const all = await Promise.all(Array.from({ length: 12 }, (_, i) => w.send(API, { token: `fremdesToken${i}` })));
    expect(all.map((r) => r.status).sort()).toEqual([...Array(8).fill(502), ...Array(4).fill(503)]);
    expect(w.count('jellyfin')).toBe(8);
  });

  it('fremde Token sperren bekannte Zuschauer nicht aus', async () => {
    const w = await world(full(), {}, { timeouts: { jellyfin: 300 } });
    await w.queue();
    w.pass(61);
    w.state.broken.jellyfin = 'haengt';
    const flood = Array.from({ length: 12 }, (_, i) => w.send(API, { token: `fremdesToken${i}` }));
    await new Promise((done) => { setTimeout(done, 100); });
    expect((await w.send(API, { token: TOKEN_A })).status).toBe(200);
    await Promise.all(flood);
  });
});

describe('Ausgabe', () => {
  it('enthält genau die vereinbarten Felder', async () => {
    const w = await world(full());
    const body = await w.queue();
    expect(Object.keys(body)).toEqual(['version', 'updatedAt', 'notes', 'totals', 'items']);
    expect(Object.keys(body.totals)).toEqual(['count', 'active', 'waiting', 'bytesLeft', 'bytesPerSecond', 'paused', 'finishAt']);
    for (const item of body.items) {
      expect(Object.keys(item)).toEqual(['id', 'kind', 'title', 'year', 'season', 'episodes', 'status', 'progress', 'bytes', 'secondsLeft', 'startsAt', 'position', 'poster', 'mine']);
    }
    const [a, c, d, b, x] = body.items;
    expect(body.items).toHaveLength(5);
    expect(a).toMatchObject({ kind: 'movie', title: FILM.title, year: 2024, season: null, episodes: [], status: 'downloading', progress: 75, bytes: mib(1000), secondsLeft: 25, startsAt: null, position: null, mine: true });
    expect(c).toMatchObject({ kind: 'other', title: 'Weiterer Download', year: null, status: 'unpacking', progress: 100, poster: null, mine: false });
    expect(d).toMatchObject({ title: FILM2.title, status: 'review' });
    expect(b).toMatchObject({ kind: 'series', title: SERIE.title, season: 2, episodes: [1, 2, 3], status: 'waiting', secondsLeft: 225, startsAt: '2030-01-05T12:00:25.000Z', position: 1, mine: false });
    expect(x).toMatchObject({ kind: 'other', status: 'waiting', position: 2 });
    expect(body.totals).toEqual({ count: 5, active: 3, waiting: 2, bytesLeft: mib(2350), bytesPerSecond: mib(10), paused: false, finishAt: '2030-01-05T12:03:55.000Z' });
    expect([body.version, body.updatedAt, body.notes]).toEqual([1, '2030-01-05T12:00:00.000Z', []]);
    expect(w.logs).toEqual([]);
  });

  it('liefert Poster nur für Titel der aktuellen Liste', async () => {
    const w = await world(full());
    const { poster } = (await w.queue()).items[0];
    const path = `${BASE}api/poster/${poster}`;
    const all = await Promise.all([1, 2, 3].map(() => w.send(path, { token: TOKEN_A })));
    for (const res of all) {
      expect([res.status, [...res.raw]]).toEqual([200, [1, 2, 3]]);
      expect(res.headers).toMatchObject({ 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=3600', vary: 'Authorization' });
    }
    expect(w.calls.filter((c) => c.url.includes('mediacover')).map((c) => c.url)).toEqual(['http://radarr-koeder:7878/api/v3/mediacover/11/poster-500.jpg']);
    w.state.queue.slots.shift();
    w.pass(20);
    await w.queue();
    expect((await w.send(path, { token: TOKEN_A })).status).toBe(404);
  });

  it.each([
    ['falscher Typ', { posterType: 'image/svg+xml' }], ['HTML', { posterType: 'text/html' }], ['zu groß', { posterBytes: 2 * 1024 * 1024 + 1 }],
    ['Ausfall', { broken: { poster: 500 } }], ['Timeout', { broken: { poster: 'timeout' } }],
  ])('macht aus einem unbrauchbaren Poster 404: %s', async (_, over) => {
    const w = await world({ ...full(), ...over, posterBytes: over.posterBytes && new Array(over.posterBytes).fill(0) });
    const { poster } = (await w.queue()).items[0];
    expect((await w.send(`${BASE}api/poster/${poster}`, { token: TOKEN_A })).status).toBe(404);
  });
});

describe('Ausfälle', () => {
  const KINDS = ['timeout', 'netz', 500, 'html'];
  const cases = ['sab', 'radarr', 'sonarr', 'seerr'].flatMap((src) => KINDS.map((kind) => [src, kind]));
  const note = { sab: 'downloads-stale', radarr: 'titles-stale', sonarr: 'titles-stale', seerr: 'mine-unavailable' };

  it.each(cases)('%s fällt von Anfang an aus (%s)', async (src, kind) => {
    const w = await world({ ...full(), broken: { [src]: kind } });
    const body = await w.queue();
    expect(body.notes).toEqual([note[src]]);
    const titles = body.items.map((i) => i.title);
    if (src === 'sab') {
      // Rückfall auf Radarr/Sonarr: Titel und Fortschritt, aber keine Zeiten
      expect(titles.sort()).toEqual([FILM.title, SERIE.title, FILM2.title].sort());
      expect(body.items.find((i) => i.title === SERIE.title)).toMatchObject({ progress: 50, bytes: 1000, secondsLeft: null });
      expect(body.totals).toMatchObject({ bytesPerSecond: 0, finishAt: null });
    } else {
      expect(titles.includes(FILM.title)).toBe(src !== 'radarr');
      expect(titles.includes(SERIE.title)).toBe(src !== 'sonarr');
      expect(body.items.some((i) => i.mine)).toBe(src === 'sonarr');
    }
    expect(w.logs).toHaveLength(1);
    expect(w.logs[0]).toMatch(new RegExp(`^${src}: [a-z0-9-]+$`));
  });

  it.each(cases)('%s fällt nach gutem Stand aus (%s): letzter Stand bleibt', async (src, kind) => {
    const w = await world(full());
    const before = await w.queue();
    w.state.broken[src] = kind;
    w.pass(70);
    await w.queue();
    const body = await w.queue(); // Seerr frischt nebenher auf
    expect(body.items.map((i) => [i.title, i.status, i.mine])).toEqual(before.items.map((i) => [i.title, i.status, i.mine]));
    expect(body.notes).toEqual(src === 'seerr' ? [] : [note[src]]);
    if (src === 'sab') {
      expect(body.updatedAt).toBe(before.updatedAt);
      expect(body.items.every((i) => i.secondsLeft === null && i.startsAt === null)).toBe(true);
    }
    w.state.broken = {};
    w.pass(70);
    expect((await w.queue()).notes).toEqual([]);
    expect(w.logs.at(-1)).toBe(`${src}: ok`);
  });

  it('erkennt Fehler, die mit Status 200 kommen, und meldet einen Ausfall nur einmal', async () => {
    const w = await world({ ...full(), broken: { sab: 'abgelehnt' } });
    for (let i = 0; i < 4; i++) { expect((await w.queue()).notes).toEqual(['downloads-stale']); w.pass(10); }
    expect(w.logs).toEqual(['sab: rejected']);
  });

  it('antwortet auch ganz ohne Stand mit einer leeren Liste', async () => {
    const w = await world({ broken: { sab: 500, radarr: 500, sonarr: 500, seerr: 500 } });
    expect(await w.queue()).toEqual({ version: 1, updatedAt: null, notes: ['downloads-stale', 'titles-stale', 'mine-unavailable'],
      totals: { count: 0, active: 0, waiting: 0, bytesLeft: 0, bytesPerSecond: 0, paused: false, finishAt: null }, items: [] });
  });

  it('wartet nur begrenzt auf eine hängende Quelle', async () => {
    const w = await world({ ...full(), broken: { sonarr: 'haengt' } }, {}, { waitMs: 50, timeouts: { arr: 200 } });
    expect((await w.queue()).items[0].title).toBe(FILM.title);
    await new Promise((done) => { setTimeout(done, 250); });
    expect(w.logs).toEqual(['sonarr: timeout']);
  });

  it('läuft ohne die freiwilligen Schlüssel', async () => {
    const w = await world(full(), { RADARR_API_KEY: '', SONARR_API_KEY: undefined, SEERR_API_KEY: ' ' });
    const body = await w.queue();
    expect(body.notes).toEqual([]);
    expect(body.items.every((i) => i.kind === 'other')).toBe(true);
    expect(new Set(w.calls.map((c) => c.src))).toEqual(new Set(['jellyfin', 'sab']));
  });
});

describe('Takt', () => {
  it('fragt ohne Zuschauer nichts und für viele Zuschauer nur einmal', async () => {
    const w = await world(full());
    await w.send(BASE);
    await w.send('/healthz');
    expect(w.calls).toEqual([]);
    const round = () => Promise.all(Array.from({ length: 20 }, (_, i) => w.queue(i % 2 ? TOKEN_A : TOKEN_B)));
    const counts = () => ['sab', 'radarr', 'sonarr', 'seerr'].map(w.count); // sab: Schlange + Verlauf
    await round();
    expect(counts()).toEqual([2, 1, 1, 1]);
    w.pass(4);
    await round();
    expect(counts()).toEqual([2, 1, 1, 1]);
    w.pass(2);
    await round();
    expect(counts()).toEqual([4, 1, 1, 1]);
    w.pass(10);
    await round();
    expect(counts()).toEqual([6, 2, 2, 1]);
    w.pass(3600);
    expect(counts()).toEqual([6, 2, 2, 1]);
  });

  it('fragt eine ausgefallene Quelle nicht häufiger', async () => {
    const w = await world({ ...full(), broken: { radarr: 500, seerr: 500 } });
    for (let i = 0; i < 14; i++) { await w.queue(); w.pass(1); }
    expect([w.count('radarr'), w.count('seerr')]).toEqual([1, 1]);
  });
});

describe('Statusdatei des Hilfsskripts', () => {
  it('wird nur für angemeldete Zuschauer und höchstens alle 15 s gelesen', async () => {
    const w = await world({ ...full(), helper: null });
    await w.send(`${BASE}api/queue`);
    w.pass(60);
    expect(w.logs).toEqual([]);
    const status = async () => (await w.queue()).items.find((i) => i.title === FILM2.title).status;
    expect(await status()).toBe('review');
    expect(w.logs).toEqual(['helper: missing']);
    w.setHelper({});
    w.pass(14);
    expect(await status()).toBe('review');
    w.pass(2);
    expect(await status()).toBe('fixing');
  });
});

describe('Konfiguration', () => {
  it('nennt bei Fehlern nur den Namen der Variablen', () => {
    for (const [name, value] of [['SABNZBD_API_KEY', ''], ['RADARR_API_KEY', 'KOEDER mit Leerzeichen'], ['SONARR_URL', 'KOEDER'], ['SEERR_URL', 'ftp://KOEDER'], ['JELLYFIN_URL', 'http://u:KOEDER@h'], ['PORT', 'KOEDER'], ['PORT', '70000'], ['HOST', 'KOEDER/x'],
      ['HELPER_STATUS_FILE', 'KOEDER/status.json'], ['HELPER_STATUS_FILE', '/KOEDER\u0000/status.json']]) {
      let error;
      try { loadConfig({ ...ENV, [name]: value }); } catch (err) { error = err; }
      expect(error).toBeInstanceOf(ConfigError);
      expect(error.message).toContain(name);
      expect(error.message).not.toContain('KOEDER');
    }
  });

  it('kennt Standardwerte und Unterpfade', () => {
    const c = loadConfig({ SABNZBD_API_KEY: '12345678', RADARR_URL: 'http://nas:1/radarr/' });
    expect(c.helper).toEqual({ file: null });
    expect(loadConfig({ ...ENV, HELPER_STATUS_FILE: ' /status/helper.json ' }).helper.file).toBe('/status/helper.json');
    expect([c.port, c.host, c.sab.url, c.radarr.url, c.sonarr.url, c.seerr.url, c.jellyfin.url]).toEqual(
      [8095, '0.0.0.0', 'http://gluetun:8080', 'http://nas:1/radarr', 'http://sonarr:8989', 'http://seerr:5055', 'http://jellyfin:8096']);
  });
});

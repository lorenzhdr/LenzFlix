// @vitest-environment node
// Dienst der Download-Warteschlange: Zuordnung, Status, Zeiten und „Von dir“.
import { afterEach, describe, expect, it } from 'vitest';
import {
  FILM, FILM2, SERIE, TOKEN_B, USER_A, USER_B, dashed, epRec, hist, mib, movieRec, request_, slot, startWorld,
} from './fixtures/queue/world.mjs';

const worlds = [];
const world = async (...args) => { const w = await startWorld(...args); worlds.push(w); return w; };
afterEach(async () => {
  for (const w of worlds.splice(0)) expect(await w.close()).toEqual({ verboten: [], lecks: [] });
});

const queueOf = (slots, more = {}) => ({ paused: false, status: 'Downloading', kbpersec: '1024', slots, ...more });
const brief = (body) => body.items.map((i) => [i.title, i.status, i.position]);
const NOW_S = Date.UTC(2030, 0, 5, 12) / 1000;

describe('Aufträge', () => {
  it('zeigt eine leere Schlange als leer, ohne Hinweise', async () => {
    const w = await world({ queue: queueOf([], { status: 'Idle', kbpersec: '0' }) });
    const body = await w.queue();
    expect([body.items, body.notes, body.totals.count, body.totals.finishAt]).toEqual([[], [], 0, null]);
    expect(body.updatedAt).not.toBe(null);
  });

  it('liest 150 Aufträge über mehrere Seiten, zusammen über 1 TB', async () => {
    const slots = Array.from({ length: 150 }, (_, i) => slot(`SAB_nzo_${i}`, i ? 'Queued' : 'Downloading', 8000, 8000));
    const w = await world({
      queue: queueOf(slots),
      radarr: slots.slice(0, 40).map((s, i) => movieRec(s.nzo_id, { id: i + 1, title: `Film ${i}`, year: 2000, tmdbId: i + 1 })),
      // 110 Pakete mit je 5 Folgen = 550 Datensätze, drei Seiten
      sonarr: slots.slice(40).flatMap((s, i) => [1, 2, 3, 4, 5].map((n) => epRec(s.nzo_id, { ...SERIE, id: i + 1, title: `Serie ${i}` }, 1, n))),
    });
    const body = await w.queue();
    expect(body.items).toHaveLength(150);
    expect(new Set(body.items.map((i) => i.id)).size).toBe(150);
    expect(body.items.filter((i) => i.kind === 'other')).toEqual([]);
    expect(body.items[149]).toMatchObject({ title: 'Serie 109', episodes: [1, 2, 3, 4, 5], position: 149, secondsLeft: 1200000 });
    expect(body.totals).toMatchObject({ count: 150, active: 1, waiting: 149, bytesLeft: mib(8000) * 150 });
    expect(body.totals.bytesLeft).toBeGreaterThan(1e12);
    expect([w.count('sab'), w.count('radarr'), w.count('sonarr')]).toEqual([3, 1, 3]);
  });

  it('entdoppelt Aufträge, die beim Blättern verrutschen, und solche in Schlange und Verlauf', async () => {
    const slots = [...Array.from({ length: 100 }, (_, i) => slot(`n${i}`, 'Queued', 10, 10)), slot('n99', 'Queued', 10, 10)];
    const w = await world({ queue: queueOf(slots), history: [hist('n0', 'Verifying', 10, 0)] });
    const body = await w.queue();
    expect(body.items).toHaveLength(100);
    expect(body.items[0].status).toBe('unpacking');
  });

  it('zählt nur den vordersten ladenden Auftrag als aktiv', async () => {
    const w = await world({ queue: queueOf([
      slot('p', 'Paused', 100, 100), slot('q', 'Paused', 100, 40), slot('a', 'Downloading', 100, 50), slot('b', 'Downloading', 100, 90), slot('c', 'Queued', 100, 100)]) });
    const body = await w.queue();
    expect(body.items.map((i) => [i.status, i.progress, i.position, i.secondsLeft])).toEqual([
      ['downloading', 50, null, 50], ['paused', 60, null, null], ['paused', 0, 1, null], ['waiting', 10, 2, 140], ['waiting', 0, 3, 240]]);
    expect(body.totals).toMatchObject({ active: 2, waiting: 3, paused: false });
  });

  it('nennt bei globaler Pause keine Zeiten und hält nur den angefangenen Auftrag an', async () => {
    for (const status of ['Queued', 'Paused']) { // je nach Fassung meldet das Programm die Aufträge verschieden
      const w = await world({ queue: queueOf([slot('a', status, 100, 100), slot('b', status, 100, 50), slot('c', status, 100, 100)], { paused: true, status: 'Paused', kbpersec: '55' }) });
      const body = await w.queue();
      expect(body.items.map((i) => [i.status, i.progress, i.secondsLeft, i.startsAt])).toEqual([['paused', 50, null, null], ['waiting', 0, null, null], ['waiting', 0, null, null]]);
      expect(body.totals).toMatchObject({ paused: true, bytesPerSecond: 0, finishAt: null, active: 1, waiting: 2 });
    }
  });

  it('glättet die Geschwindigkeit nur für die Schätzung', async () => {
    const w = await world({ queue: queueOf([slot('a', 'Downloading', 1000, 1000)]) });
    expect((await w.queue()).items[0].secondsLeft).toBe(1000);
    w.state.queue.kbpersec = '0';
    w.pass(6);
    const body = await w.queue();
    expect(body.totals.bytesPerSecond).toBe(0);
    expect(body.items[0].secondsLeft).toBe(Math.ceil(1000 / 0.65));
  });

  it.each([
    ['Queued', 'unpacking'], ['QuickCheck', 'unpacking'], ['Verifying', 'unpacking'], ['Repairing', 'unpacking'], ['Fetching', 'unpacking'], ['Extracting', 'unpacking'], ['Running', 'unpacking'], ['Moving', 'importing'],
  ])('übersetzt den Nachbearbeitungsschritt %s in %s', async (step, status) => {
    const w = await world({ history: [hist('a', step, 10, 0)] });
    expect((await w.queue()).items.map((i) => i.status)).toEqual([status]);
  });

  it.each([
    [{ trackedDownloadState: 'importPending' }, 'importing'], [{ trackedDownloadState: 'importing' }, 'importing'],
    [{ trackedDownloadState: 'importBlocked' }, 'review'], [{ trackedDownloadState: 'importPending', trackedDownloadStatus: 'warning' }, 'review'],
  ])('zeigt fertige Aufträge, solange sie noch geführt werden: %j', async (more, status) => {
    const w = await world({ history: [hist('a', 'Completed', 10, NOW_S)], radarr: [movieRec('a', FILM, more), movieRec('nur-hier', FILM2, more)] });
    expect(brief(await w.queue())).toEqual([[FILM.title, status, null], [FILM2.title, status, null]]);
    w.state.radarr = [];
    w.pass(20);
    expect((await w.queue()).items).toEqual([]);
  });

  it('ignoriert Einträge ohne Auftrag, solange das Download-Programm antwortet', async () => {
    const w = await world({ radarr: [movieRec('torrent1', FILM), movieRec(undefined, FILM2, { status: 'delay', trackedDownloadState: undefined })] });
    expect((await w.queue()).items).toEqual([]);
  });

  it('nennt ohne Film-/Seriendaten nie den Release-Namen', async () => {
    const w = await world({ queue: queueOf([slot('a', 'Downloading', 10, 5)]), radarr: [movieRec('a', FILM, { movie: undefined })], sonarr: [epRec('a', SERIE, 1, 1, { series: null })] });
    expect((await w.queue()).items[0]).toMatchObject({ kind: 'other', title: 'Weiterer Download' });
  });

  it('lässt bei Paketen über mehrere Staffeln Staffel und Folgen weg', async () => {
    const w = await world({ queue: queueOf([slot('a', 'Queued', 10, 10)]), sonarr: [epRec('a', SERIE, 1, 1), epRec('a', SERIE, 2, 1)], requests: [request_('tv', { tvdbId: 7001 }, USER_A, [2])] });
    expect((await w.queue()).items).toMatchObject([{ season: null, episodes: [], mine: true }]);
  });

  it('rechnet aufgeteilte Paketgrößen im Rückfall zusammen', async () => {
    const w = await world({ broken: { sab: 500 }, sonarr: [epRec('a', SERIE, 1, 1, { size: 300, sizeleft: 0 }), epRec('a', SERIE, 1, 2, { size: 100, sizeleft: 100 })] });
    expect((await w.queue()).items).toMatchObject([{ bytes: 400, progress: 75, episodes: [1, 2] }]);
  });
});

describe('Teilausfälle', () => {
  it('Rückfall ohne Download-Programm: nur der erste angefangene Auftrag lädt', async () => {
    const w = await world({ broken: { sab: 500 }, radarr: [1, 2, 3, 4].map((n) => movieRec(`f${n}`, { ...FILM, id: n, title: `Film ${n}` }, { size: 1000, sizeleft: n < 2 || n > 3 ? 1000 : 400 })) });
    expect(brief(await w.queue())).toEqual([['Film 2', 'downloading', null], ['Film 1', 'waiting', 1], ['Film 3', 'waiting', 2], ['Film 4', 'waiting', 3]]);
  });

  it('behält hängende Importe, wenn das Download-Programm ausfällt und die Verwalter ihre Liste leeren', async () => {
    const w = await world({ radarr: [movieRec('a', FILM, { trackedDownloadState: 'importBlocked' }), movieRec('b', FILM2, { trackedDownloadState: 'importing' })] });
    const before = brief(await w.queue());
    expect(before).toHaveLength(2);
    w.state.broken.sab = 'netz';
    w.state.radarr = [];
    w.pass(20);
    expect(brief(await w.queue())).toEqual(before);
    w.pass(31 * 60);
    expect(brief(await w.queue())).toEqual([[FILM.title, 'review', null]]); // „wird einsortiert“ gilt nicht ewig
    w.state.broken = {};
    w.pass(20);
    expect((await w.queue()).items).toEqual([]);
  });

  it('zeigt „wird einsortiert“ nicht endlos, wenn der Verwalter ausfällt', async () => {
    const w = await world({ history: [hist('a', 'Completed', 10, NOW_S)], radarr: [movieRec('a', FILM, { trackedDownloadState: 'importing' })] });
    await w.queue();
    w.state.broken.radarr = 500;
    w.pass(29 * 60);
    expect((await w.queue()).items).toHaveLength(1);
    w.pass(2 * 60);
    expect((await w.queue()).items).toEqual([]);
  });

  it('ein einzelner Aussetzer blendet einen langen Import nicht aus', async () => {
    const w = await world({ history: [hist('a', 'Completed', 10, NOW_S)], radarr: [movieRec('a', FILM, { trackedDownloadState: 'importing' })] });
    for (let i = 0; i < 5; i++) { expect((await w.queue()).items).toHaveLength(1); w.pass(600); }
    await w.queue();
    w.state.broken.radarr = 500;
    w.pass(20);
    expect((await w.queue()).items).toHaveLength(1);
  });

  it('Force-Auftrag lädt trotz globaler Pause', async () => {
    const w = await world({ queue: queueOf([slot('a', 'Downloading', 100, 50, { priority: 'Force' }), slot('b', 'Paused', 100, 100)], { paused: true }) });
    const body = await w.queue();
    expect(body.items.map((i) => [i.status, i.secondsLeft])).toEqual([['downloading', null], ['waiting', null]]);
    expect(body.totals.paused).toBe(true);
  });

  it('meldet eine über 24 h alte Anfragenliste als fehlend', async () => {
    const w = await world({ queue: queueOf([slot('a', 'Queued', 10, 10)]), radarr: [movieRec('a', FILM)], requests: [request_('movie', { tmdbId: 5001 }, USER_A)] });
    await w.queue();
    w.state.broken.seerr = 500;
    const later = async (s) => { w.pass(s); await w.queue(); const b = await w.queue(); return [b.items[0].mine, b.notes]; };
    expect(await later(3600)).toEqual([true, []]);
    expect(await later(24 * 3600)).toEqual([false, ['mine-unavailable']]);
  });
});

describe('Defekte Downloads', () => {
  it('bleiben sichtbar, wenn der Verlauf geräumt wird, und verschwinden beim erneuten Laden', async () => {
    const w = await world({ history: [hist('a', 'Failed', 10, NOW_S)], radarr: [movieRec('a', FILM, { trackedDownloadState: 'failedPending' })] });
    await w.queue();
    Object.assign(w.state, { history: [], radarr: [] });
    w.pass(20);
    expect((await w.queue()).items).toMatchObject([{ title: FILM.title, status: 'failed', bytes: 10 }]);
    w.pass(30 * 60);
    expect((await w.queue()).items).toEqual([]);

    const v = await world({ history: [hist('a', 'Failed', 10, NOW_S)], radarr: [movieRec('a', FILM)] });
    await v.queue();
    Object.assign(v.state, { history: [], queue: queueOf([slot('a', 'Downloading', 10, 5)]) });
    v.pass(20);
    expect(brief(await v.queue())).toEqual([[FILM.title, 'downloading', null]]);
    Object.assign(v.state, { queue: queueOf([]), radarr: [] });
    v.pass(20);
    expect((await v.queue()).items).toEqual([]);
  });

  it('zeigt sie mit bekannter Zuordnung höchstens 30 min', async () => {
    const w = await world({ queue: queueOf([slot('a', 'Downloading', 10, 5)]), radarr: [movieRec('a', FILM)] });
    await w.queue();
    w.state.queue.slots = [];
    w.state.radarr = []; // Radarr räumt selbst auf, die Zuordnung bleibt im Dienst
    w.state.history = [hist('a', 'Failed', 10, NOW_S + 10), hist('unbekannt', 'Failed', 10, NOW_S + 10)];
    w.pass(20);
    expect(brief(await w.queue())).toEqual([[FILM.title, 'failed', null]]);
    w.pass(29 * 60);
    expect((await w.queue()).items).toHaveLength(1);
    w.pass(60);
    expect((await w.queue()).items).toEqual([]);
  });

  it('zeigt auch nachträglich verworfene Downloads 30 min', async () => {
    const w = await world({ history: [hist('a', 'Completed', 10, NOW_S - 60)], radarr: [movieRec('a', FILM, { trackedDownloadState: 'failedPending' })] });
    await w.queue();
    w.state.radarr = [];
    w.pass(29 * 60);
    expect(brief(await w.queue())).toEqual([[FILM.title, 'failed', null]]);
    w.pass(2 * 60);
    expect((await w.queue()).items).toEqual([]);
  });

  it('ersetzt sie durch den neuen Versuch, auch nachdem der fertig ist', async () => {
    const w = await world({ history: [hist('a', 'Failed', 10, NOW_S)], sonarr: [epRec('a', SERIE, 2, 3, { trackedDownloadState: 'failedPending' })] });
    expect(brief(await w.queue())).toEqual([[SERIE.title, 'failed', null]]);
    w.state.queue = queueOf([slot('andere', 'Queued', 10, 10), slot('neu', 'Queued', 10, 10)]);
    w.state.sonarr = [epRec('andere', SERIE, 2, 4)];
    w.pass(20);
    expect((await w.queue()).items.map((i) => i.status)).toEqual(['failed', 'waiting', 'waiting']);
    w.state.sonarr.push(epRec('neu', SERIE, 2, 3));
    w.pass(20);
    expect((await w.queue()).items.map((i) => i.status)).toEqual(['waiting', 'waiting']);
    w.state.queue.slots = [];
    w.state.sonarr = [];
    w.pass(20);
    expect((await w.queue()).items).toEqual([]);
  });

  it('erkennt auch vom Verwalter gemeldete Defekte in der Schlange', async () => {
    const w = await world({ queue: queueOf([slot('a', 'Paused', 10, 5)]), radarr: [movieRec('a', FILM, { trackedDownloadState: 'failedPending' })] });
    expect(brief(await w.queue())).toEqual([[FILM.title, 'failed', null]]);
  });
});

describe('Von dir', () => {
  const setup = (requests) => world({
    queue: queueOf([slot('f', 'Queued', 10, 10), slot('s2', 'Queued', 10, 10), slot('s3', 'Queued', 10, 10)]),
    radarr: [movieRec('f', FILM)], sonarr: [epRec('s2', SERIE, 2, 1), epRec('s3', SERIE, 3, 1)], requests,
  });
  const mine = async (w, token) => (await w.queue(token)).items.map((i) => i.mine);

  it('vergleicht IDs mit und ohne Bindestriche', async () => {
    const w = await setup([request_('movie', { tmdbId: 5001 }, dashed(USER_A)), request_('movie', { tmdbId: 9 }, USER_B)]);
    expect(await mine(w)).toEqual([true, false, false]);
    expect(await mine(w, TOKEN_B)).toEqual([false, false, false]);
  });

  it('gilt nach Staffel, sonst für alle Anfragenden der Serie', async () => {
    const w = await setup([request_('tv', { tvdbId: 7001, tmdbId: 1 }, USER_A, [2]), request_('tv', { tmdbId: 6001 }, USER_B, [1])]);
    expect(await mine(w)).toEqual([false, true, true]);
    expect(await mine(w, TOKEN_B)).toEqual([false, false, true]);
  });

  it('zählt abgelehnte Anfragen und fehlende IDs nicht', async () => {
    const w = await setup([
      request_('movie', { tmdbId: 5001 }, USER_A, [], { status: 3 }), request_('movie', { tmdbId: 5001 }, null), request_('movie', { tmdbId: 5001 }, ''),
      request_('movie', { tmdbId: 5001 }, undefined, [], { requestedBy: null }), request_('movie', { tmdbId: 6001 }, USER_A), request_('tv', { tvdbId: 8, tmdbId: 6001 }, USER_A, [2]),
    ]);
    expect(await mine(w)).toEqual([false, false, false]);
  });

  it('liest alle Seiten der Anfragen', async () => {
    const w = await setup([...Array.from({ length: 230 }, (_, i) => request_('movie', { tmdbId: i + 1 }, USER_B)), request_('movie', { tmdbId: 5001 }, USER_A)]);
    expect((await mine(w))[0]).toBe(true);
    expect(w.count('seerr')).toBe(3);
  });
});

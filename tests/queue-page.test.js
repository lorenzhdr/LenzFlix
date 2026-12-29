// @vitest-environment jsdom
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (p) => readFileSync(resolve(import.meta.dirname, '..', p), 'utf8');
const NOW = new Date(2026, 11, 2, 20, 0, 0).getTime(); // Mittwoch, 2. Dezember 2026, 20:00
const NBSP = '\u00a0';
const at = (...a) => new Date(...a).toISOString();
const st = (o) => ({ now: NOW, paused: false, stale: false, ...o });

let L;
let P;

beforeAll(() => {
  window.__LFX_QUEUE_TEST__ = true;
  new Function(read('charts-worker/public/lenzflix-stats/common.js'))();
  new Function(read('tools/download-queue/public/app.js'))();
  L = window.LfxQueue;
  P = window.LfxPage;
});

/* ---------- Bausteine ---------- */

let nextId = 0;
const item = (o) => ({
  id: `i${nextId++}`, kind: 'movie', title: 'Mondsteuer', year: 1987, season: null, episodes: [], status: 'waiting', progress: 0, bytes: 8e9,
  secondsLeft: null, startsAt: null, position: 1, poster: null, mine: false, ...o,
});
const ep = (n, position, o) => item({ id: `e${n}`, kind: 'series', title: 'Nordwind', year: 2022, season: 2, episodes: [n], bytes: 2e9, position, ...o });
const answer = (items, o = {}) => {
  const waiting = items.filter((i) => i.status === 'waiting').length;
  return {
    version: 1, updatedAt: at(2026, 11, 2, 20, 0), notes: [], items, ...o,
    totals: { count: items.length, active: items.length - waiting, waiting, bytesLeft: 5e10, bytesPerSecond: 4.4e7, paused: false, finishAt: at(2026, 11, 2, 21, 31), ...o.totals },
  };
};

describe('Formatierer', () => {
  it('fmtLeft: gerundet und natürlich', () => {
    expect(L.fmtLeft(20)).toBe('weniger als 1 Minute');
    expect(L.fmtLeft(65)).toBe('etwa 1 Minute');
    expect(L.fmtLeft(240)).toBe('etwa 4 Minuten');
    expect(L.fmtLeft(24 * 60)).toBe('etwa 25 Minuten');
    expect(L.fmtLeft(59 * 60)).toBe('etwa 1 Stunde');
    expect(L.fmtLeft(5400)).toBe('etwa 1,5 Stunden');
    expect(L.fmtLeft(3.1 * 3600)).toBe('etwa 3 Stunden');
    expect(L.fmtLeft(35.9 * 3600)).toBe('etwa 2 Tage');
    expect(L.fmtLeft(2 * 86400)).toBe('etwa 2 Tage');
    expect(L.fmtLeft(null)).toBe('');
  });
  it('fmtWhen: heute, morgen, Wochentag, danach Datum', () => {
    expect(L.fmtWhen(at(2026, 11, 2, 20, 2), NOW)).toBe('gleich');
    expect(L.fmtWhen(at(2026, 11, 2, 21, 31), NOW)).toBe('heute gegen 21:30');
    expect(L.fmtWhen(at(2026, 11, 2, 21, 59), NOW)).toBe(`heute gegen 22${NBSP}Uhr`);
    expect(L.fmtWhen(at(2026, 11, 3, 4, 4), NOW)).toBe(`morgen gegen 4${NBSP}Uhr`);
    expect(L.fmtWhen(at(2026, 11, 4, 17, 40), NOW)).toBe(`Freitag gegen 18${NBSP}Uhr`);
    expect(L.fmtWhen(at(2026, 11, 12, 9), NOW)).toBe(`etwa am 12.${NBSP}Dezember`);
    expect(L.fmtWhen(null, NOW)).toBe('');
    expect(L.fmtWhen('kaputt', NOW)).toBe('');
  });
  it('Aufrunden über Mitternacht zählt als morgen', () => {
    expect(L.fmtWhen(at(2026, 11, 2, 23, 58), NOW)).toBe(`morgen gegen 0${NBSP}Uhr`);
  });
  it('fmtRanges, subText', () => {
    expect(L.fmtRanges([8, 3, 4, 5, 5])).toBe('3–5, 8');
    expect(L.fmtRanges([1, 3, 5, 7, 9, 11, 12])).toBe('1, 3, 5, 7 und 3 weitere');
    expect(L.subText(ep(3, 1))).toBe('Staffel 2, Folge 3');
    expect(L.subText(ep(3, 1, { season: 0, episodes: [1, 2] }))).toBe('Extras, Folgen 1–2');
    expect(L.subText(ep(3, 1, { season: null, episodes: [] }))).toBe('Serie');
    expect(L.subText(item())).toBe('Film, 1987');
    expect(L.subText(item({ kind: 'other' }))).toBe('');
  });
  it('Geschwindigkeit dezimal, Prozent abgerundet', () => {
    expect(L.fmtSpeed(44.4e6)).toBe('44 MB/s');
    expect(L.fmtSpeed(4.44e6)).toBe('4,4 MB/s');
    expect(L.fmtSpeed(5000)).toBe('< 0,1 MB/s');
    expect(L.fmtSpeed(0)).toBe('0 MB/s');
    expect(L.percent(99.9)).toBe(99);
  });
  it('Fertig-Kachel und Beginn behaupten bei Pause und altem Stand nichts', () => {
    const t = { paused: false, finishAt: at(2026, 11, 3, 4) };
    expect(L.finishTile(t, st())).toEqual({ label: 'Fertig um', value: `4${NBSP}Uhr`, sub: 'morgen, geschätzt' });
    expect(L.finishTile({ paused: true, finishAt: null }, st()).value).toBe('–');
    expect(L.finishTile({ finishAt: at(2026, 11, 2, 19) }, st({ stale: true })).sub).toBe('Zeit noch unklar');
    const g = { status: 'waiting', startsAt: at(2026, 11, 2, 19) };
    expect(L.startText(g, st())).toBe('Beginn gleich');
    expect(L.startText(g, st({ stale: true }))).toBe('Beginn noch unklar');
    expect(L.startText(g, st({ paused: true }))).toBe('Beginnt nach der Pause');
  });
  it('Kachel „Lädt gerade“ zählt nur, was wirklich lädt', () => {
    const tile = (...status) => L.activeTile(status.map((x) => ({ status: x, queued: x === 'waiting' })));
    expect(tile('downloading', 'waiting')).toEqual({ value: '1', sub: '' });
    expect(tile('downloading', 'unpacking', 'failed')).toEqual({ value: '1', sub: '2 in Bearbeitung' });
    expect(tile('paused', 'review', 'waiting')).toEqual({ value: '0', sub: '1 angehalten, 1 in Bearbeitung' });
  });
});

describe('Zusammenfassen', () => {
  it('nur direkt aufeinanderfolgende Folgen derselben Staffel mit gleicher Angabe', () => {
    const g = L.groupItems([ep(3, 4, { startsAt: 'A' }), ep(4, 5, { startsAt: 'B' }), ep(5, 6, { mine: true }), item({ position: 7 }), ep(6, 8), ep(1, 9, { season: 3 })], {});
    expect(g.map((x) => x.episodes)).toEqual([[3, 4], [5], [], [6], [1]]);
    expect(g[0]).toMatchObject({ first: 4, last: 5, bytes: 4e9, startsAt: 'A' });
  });
  it('ladende Folgen bleiben einzeln', () => {
    expect(L.groupItems([ep(1, null, { status: 'downloading' }), ep(2, 1), ep(3, 2)], {}).map((g) => g.ids.length)).toEqual([1, 2]);
  });
  it('Schlüssel bleibt, wenn vorne eine Folge wegfällt; geteilte Gruppen bekommen eindeutige Schlüssel', () => {
    const a = L.groupItems([ep(1, 1), ep(2, 2), ep(3, 3)], {});
    const b = L.groupItems([ep(1, null, { status: 'downloading' }), ep(2, 1), ep(3, 2)], {});
    expect(b[1].key).not.toBe(a[0].key);
    const c = L.groupItems([ep(2, 1), ep(3, 2)], L.keyMap(a));
    expect(c[0].key).toBe(a[0].key);
    const d = L.groupItems([ep(2, 1), item({ position: 2 }), ep(3, 3), ep(1, 4)], L.keyMap(a));
    expect(new Set(d.map((g) => g.key)).size).toBe(3);
  });
  it('stayPut: möglichst viele bleiben, der Fokus immer', () => {
    expect(L.stayPut([1, 2, 3, 0], -1)).toEqual({ 0: true, 1: true, 2: true });
    expect(L.stayPut([1, 2, 3, 0], 3)).toEqual({ 3: true });
  });
  it('changeText: fertig, neu, Dienst-Neustart', () => {
    const a = item({ id: 'a', title: 'A', status: 'importing' });
    const b = item({ id: 'b', title: 'B' });
    expect(L.changeText([a, b], [b, item({ title: 'C' }), item({ title: 'D' })])).toBe('Fertig: A. Neu in der Liste: C und 1 weiterer Titel.');
    expect(L.changeText([a], [b])).toBe('');
    expect(L.changeText([a, b], [a])).toBe('');
  });
});

describe('Seite', () => {
  let data;
  let status;
  let calls;
  let hidden;
  const app = () => document.getElementById('lfx-app');
  const $ = (s) => app().querySelector(s);
  const $$ = (s) => [...app().querySelectorAll(s)];
  const visible = (s) => !!$(s) && !$(s).closest('[hidden]');
  const queueCalls = () => calls.filter((u) => u.endsWith('/api/queue')).length;
  const flush = () => vi.advanceTimersByTimeAsync(0);
  const tick = () => vi.advanceTimersByTimeAsync(10000);
  const setVisible = (on) => {
    hidden = !on;
    document.dispatchEvent(new Event('visibilitychange'));
  };

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    document.body.innerHTML = '<main id="lfx-app"></main>';
    localStorage.clear();
    data = answer([]);
    status = 200;
    calls = [];
    hidden = false;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
    URL.createObjectURL = vi.fn(() => `blob:${calls.length}`);
    URL.revokeObjectURL = vi.fn();
    window.fetch = vi.fn((url) => {
      calls.push(url);
      if (status === 'hang') return new Promise(() => {});
      if (status === 'down') return Promise.reject(new Error('x'));
      if (url.includes('/api/poster/')) return Promise.resolve({ ok: !url.endsWith('bad'), status: 200, blob: () => Promise.resolve({}) });
      return Promise.resolve({ ok: status === 200, status, text: () => Promise.resolve(JSON.stringify(data)) });
    });
    P.state.token = 'tok';
  });
  afterEach(() => {
    L.stop();
    vi.useRealTimers();
    delete document.hidden;
  });

  const open = async (d) => {
    data = d;
    L.load();
    await flush();
  };

  it('zeigt Kacheln, Listen, Abzeichen und Fortschritt; Token nur im Kopf', async () => {
    await open(answer([item({ title: 'Dünen', status: 'downloading', progress: 41.7, secondsLeft: 1500, position: null, mine: true }), ep(3, 1), ep(4, 2)]));
    expect($$('.kpi-v').map((n) => n.textContent)).toEqual(['1', '2', '44 MB/s', '21:30']);
    const bar = $('.q-active [role=progressbar]');
    expect(bar.getAttribute('aria-valuenow')).toBe('41');
    expect(bar.firstChild.style.width).toBe('41%');
    expect($('.q-active .q-left').textContent).toBe('noch etwa 25 Minuten');
    expect($('.q-active .q-badge').hidden).toBe(false);
    expect($('.q-next .q-badge').hidden).toBe(true);
    expect($('.q-next .q-sub').textContent).toBe('Staffel 2, Folgen 3–4');
    expect($('.q-next .q-pos').textContent).toBe('Platz 1–2');
    expect($('.q-wishes .q-state').textContent).toBe(`Lädt · 41${NBSP}% · noch etwa 25 Minuten`);
    expect(window.fetch.mock.calls[0][1].headers.Authorization).toBe('MediaBrowser Token="tok"');
    expect(calls.join()).not.toContain('tok');
  });

  it('hängender Import: Text je Status, bei Staffelpaketen derselbe', async () => {
    const texts = {
      fixing: 'Automatische Nachbearbeitung nötig, dauert etwa 30 Minuten',
      'fixing-later': 'Automatische Nachbearbeitung nötig, dauert diesmal länger',
      'awaiting-title': 'Geladen, wartet auf den offiziellen Folgentitel',
      review: 'Geladen, muss manuell überprüft werden',
    };
    const states = Object.keys(texts);
    const o = { progress: 100, position: null, mine: true };
    await open(answer(states.flatMap((status, i) => [ep(i, null, { ...o, status, episodes: [1, 2, 3] }), item({ ...o, status, mine: false })])));
    expect($$('.q-active .q-status').map((n) => n.textContent)).toEqual(states.flatMap((s) => [texts[s], texts[s]]));
    expect($$('.q-wishes .q-state').map((n) => n.textContent)).toEqual(Object.values(texts));
    expect($$('.q-active .q-card').map((n) => n.className)).toEqual(states.flatMap((s) => [`q-card is-${s}`, `q-card is-${s}`]));
  });

  it('Warnfarbe nur bei „review“, in allen Designs', () => {
    const css = read('tools/download-queue/public/app.css').replace(/\/\*[\s\S]*?\*\//g, '');
    const warn = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => /#f5a623|#ffc266|--rt-hot|#ff5a1f/.test(m[2]) && /\.is-/.test(m[1]));
    expect(warn.length).toBeGreaterThan(3);
    for (const m of warn) for (const sel of m[1].split(',')) expect(sel).toContain('.is-review ');
  });

  it('Titel mit HTML bleibt Text', async () => {
    await open(answer([item({ title: '<img src=x onerror=alert(1)>', mine: true })]));
    expect($('.q-next .q-name').textContent).toBe('<img src=x onerror=alert(1)>');
    expect($('img')).toBeNull();
  });

  it('ohne eigene Titel kein Abschnitt „Deine Wünsche“', async () => {
    await open(answer([item()]));
    expect(visible('.q-wishes h2')).toBe(false);
    expect(visible('.q-active h2')).toBe(false);
  });

  it('leer: freundlicher Text statt Kacheln', async () => {
    await open(answer([]));
    expect(visible('.q-tiles')).toBe(false);
    expect($('.q-empty').textContent).toContain('Gerade wird nichts geladen');
  });

  it('20 Zeilen, dann mehr mit Fokus auf der ersten neuen', async () => {
    await open(answer(Array.from({ length: 50 }, (_, i) => item({ title: `T${i}`, position: i + 1 }))));
    expect($$('.q-row')).toHaveLength(20);
    const more = $('.q-next .q-more');
    expect(more.textContent).toBe('Mehr anzeigen (30 weitere)');
    more.click();
    expect($$('.q-row')).toHaveLength(40);
    expect(document.activeElement).toBe($$('.q-row')[20]);
    more.click();
    expect($$('.q-row')).toHaveLength(50);
    expect(more.hidden).toBe(true);
    await tick();
    expect($$('.q-row')).toHaveLength(50);
  });

  it('Aktualisierung behält Knoten, Fokus und unveränderte Texte', async () => {
    const [a, b, c] = ['A', 'B', 'C'].map((t, i) => item({ title: t, position: i + 1 }));
    await open(answer([a, ep(1, 4), ep(2, 5), b, c]));
    const before = $$('.q-row');
    before[3].tabIndex = -1;
    before[3].focus();
    const blur = vi.fn();
    before[3].addEventListener('blur', blur);
    const seen = [];
    const mo = new MutationObserver((l) => seen.push(...l));
    mo.observe(app(), { subtree: true, childList: true, characterData: true, attributes: true });
    await tick();
    expect(queueCalls()).toBe(2);
    expect(seen).toHaveLength(0);
    data = answer([c, ep(2, 2), a, b]);
    await tick();
    mo.disconnect();
    expect($$('.q-row')).toEqual([before[3], before[1], before[0], before[2]]);
    expect($$('.q-row')[1].querySelector('.q-sub').textContent).toBe('Staffel 2, Folge 2');
    expect(document.activeElement).toBe(before[3]);
    expect(blur).not.toHaveBeenCalled();
  });

  it('nächste Abfrage erst 10 s nach der letzten Antwort, hängende Anfrage endet', async () => {
    await open(answer([item()]));
    status = 'hang';
    await tick();
    expect(queueCalls()).toBe(2);
    await vi.advanceTimersByTimeAsync(14000);
    expect(queueCalls()).toBe(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(visible('.q-notice')).toBe(true);
    status = 200;
    await tick();
    expect(queueCalls()).toBe(3);
    expect(visible('.q-notice')).toBe(false);
  });

  it('unsichtbarer Tab fragt nicht, beim Zurückkehren sofort', async () => {
    await open(answer([item()]));
    setVisible(false);
    await vi.advanceTimersByTimeAsync(60000);
    expect(queueCalls()).toBe(1);
    setVisible(true);
    setVisible(true);
    await flush();
    expect(queueCalls()).toBe(2);
    await tick();
    expect(queueCalls()).toBe(3);
  });

  it('Ausfall später: letzter Stand bleibt mit Hinweis stehen', async () => {
    await open(answer([item({ title: 'Bleibt' })]));
    status = 502;
    await tick();
    expect($('.q-next .q-name').textContent).toBe('Bleibt');
    expect($('.q-notice').textContent).toContain('Stand: heute, 20:00 Uhr');
    expect($$('.kpi-v')[2].textContent).toBe('–');
  });

  it('Ausfall beim ersten Laden: erneut versuchen', async () => {
    status = 'down';
    await open(answer([item()]));
    expect($('.q-page')).toBeNull();
    status = 200;
    $('.btn').click();
    await flush();
    expect($$('.q-row')).toHaveLength(1);
  });

  it('Hinweise des Dienstes', async () => {
    await open(answer([item()], { notes: ['downloads-stale', 'titles-stale', 'mine-unavailable'], updatedAt: at(2026, 11, 2, 19, 5) }));
    expect($('.q-notice').textContent).toContain('heute, 19:05 Uhr');
    expect($('.foot').textContent).toContain('etwas später');
    expect($('.foot').textContent).toContain('von dir');
    data = answer([], { notes: ['downloads-stale'], updatedAt: null });
    await tick();
    expect($('.q-notice').textContent).toContain('nicht abrufbar');
    expect($('.q-empty').textContent).not.toContain('Gerade wird nichts geladen');
  });

  it('401 führt zur Anmeldung und beendet die Abfragen', async () => {
    await open(answer([item()]));
    status = 401;
    await tick();
    expect($('.login')).not.toBeNull();
    expect(P.state.token).toBeNull();
    await vi.advanceTimersByTimeAsync(60000);
    expect(queueCalls()).toBe(2);
  });

  it('401 mit neuer Anmeldung aus einem anderen Tab: übernehmen statt löschen', async () => {
    await open(answer([item()]));
    localStorage.setItem('lfx-stats-auth', JSON.stringify({ token: 'neu', userId: 'u', own: true }));
    status = 401;
    window.fetch.mockImplementationOnce(() => { status = 200; return Promise.resolve({ ok: false, status: 401, text: () => Promise.resolve('{}') }); });
    await tick();
    expect(P.state.token).toBe('neu');
    expect($('.login')).toBeNull();
    expect(JSON.parse(localStorage.getItem('lfx-stats-auth')).token).toBe('neu');
    status = 401; // auch das neue Token gilt nicht mehr: genau ein Versuch, dann Anmeldung
    await tick();
    expect($('.login')).not.toBeNull();
    expect(localStorage.getItem('lfx-stats-auth')).toBeNull();
  });

  it('Fokus geht zur Überschrift, wenn die Liste leer wird', async () => {
    await open(answer([item()]));
    const li = $('.q-next li');
    li.tabIndex = -1;
    li.focus();
    data = answer([]);
    await tick();
    expect(document.activeElement).toBe($('h1'));
  });

  it('Antwort nach dem Abmelden wird verworfen', async () => {
    await open(answer([item()]));
    await vi.advanceTimersByTimeAsync(9999);
    vi.advanceTimersByTime(1); // Anfrage läuft
    [...$$('.actions .btn')].pop().click();
    await flush();
    expect($('.login')).not.toBeNull();
    expect($('.q-page')).toBeNull();
  });

  it('Poster: je ID eine Anfrage, Freigabe, Fehlschlag erst später erneut', async () => {
    const good = item({ status: 'downloading', position: null, poster: 'good', mine: true });
    const bad = item({ title: 'Zwei', status: 'unpacking', position: null, poster: 'bad' });
    const count = (id) => calls.filter((u) => u.endsWith(`/poster/${id}`)).length;
    await open(answer([good, bad]));
    await flush();
    expect(count('good')).toBe(1);
    expect($$('.q-poster img')).toHaveLength(2); // Wunsch + Karte
    expect($$('.q-active .q-poster')[1].textContent).toBe('Z');
    await tick();
    expect(count('good')).toBe(1);
    expect(count('bad')).toBe(1);
    await vi.advanceTimersByTimeAsync(5 * 60000 + 10000);
    expect(count('bad')).toBe(2);
    data = answer([bad]);
    await tick();
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
  });
});

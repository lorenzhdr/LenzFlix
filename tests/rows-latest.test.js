// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../src/js/core/api.js', async () => {
  const actual = await vi.importActual('../src/js/core/api.js');
  return {
    ...actual,
    getUserId: () => 'u1',
    getUser: vi.fn(),
    getViews: vi.fn(),
    getJson: vi.fn(),
    getItems: vi.fn(),
    getResume: vi.fn(),
    getNextUp: vi.fn(),
    getLatest: vi.fn(),
    getSimilar: vi.fn(),
  };
});
vi.mock('../src/js/core/theme.js', () => ({ getTheme: () => 'flix', brandName: () => 'LENZFLIX' }));

import * as api from '../src/js/core/api.js';
import { buildRowDefs, resetSourceCache } from '../src/js/features/rows/sources.js';
import { mergeLatest } from '../src/js/features/rows/logic.js';
import { clearCache } from '../src/js/core/cache.js';

const D = (day) => `2026-01-${String(day).padStart(2, '0')}T00:00:00Z`;
const mov = (id, day) => ({ Id: id, Type: 'Movie', DateCreated: D(day) });
const ids = (l) => l.map((i) => i.Id);

describe('mergeLatest', () => {
  it('eine Liste bleibt unverändert (gekürzt)', () => {
    const l = [mov('a', 1), mov('b', 5), mov('c', 3)];
    expect(ids(mergeLatest([l], 2))).toEqual(['a', 'b']);
  });
  it('zwei Listen werden nach Datum verschränkt', () => {
    expect(ids(mergeLatest([[mov('a', 10), mov('b', 4)], [mov('c', 8), mov('d', 2)]], 10))).toEqual(['a', 'c', 'b', 'd']);
  });
  it('Season ohne Datum bleibt hinter ihrem Vorgänger', () => {
    const l1 = [mov('a', 10), { Id: 's', Type: 'Season', DateCreated: D(30) }];
    const out = mergeLatest([l1, [mov('c', 8)]], 10);
    expect(ids(out)).toEqual(['a', 's', 'c']);
  });
  it('Series nutzt DateLastMediaAdded statt DateCreated', () => {
    const ser = { Id: 'x', Type: 'Series', DateCreated: D(1), DateLastMediaAdded: D(20) };
    expect(ids(mergeLatest([[ser], [mov('m', 10)]], 10))).toEqual(['x', 'm']);
    const bad = { Id: 'y', Type: 'Series', DateCreated: D(30), DateLastMediaAdded: '0001-01-01T00:00:00.0000000Z' };
    expect(ids(mergeLatest([[bad], [mov('m', 10)]], 10))).toEqual(['y', 'm']); // ungültig = unbekannt, erster Platz der Liste
  });
  it('dedupliziert nach Id und beachtet das Limit', () => {
    const out = mergeLatest([[mov('a', 10), mov('b', 9)], [mov('a', 10), mov('c', 8)]], 10);
    expect(ids(out)).toEqual(['a', 'b', 'c']);
    expect(ids(mergeLatest([[mov('a', 10), mov('b', 9)], [mov('c', 8)]], 2))).toEqual(['a', 'b']);
  });
});

describe('Zeilen „Neu hinzugefügt“ je Bibliothek', () => {
  beforeEach(() => {
    resetSourceCache();
    clearCache();
    vi.clearAllMocks();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    api.getJson.mockResolvedValue({ Items: [] });
    api.getUser.mockResolvedValue({ Configuration: {} });
    api.getLatest.mockResolvedValue([]);
  });
  afterEach(() => vi.restoreAllMocks());
  const setViews = (list) => api.getViews.mockResolvedValue({ Items: list.map(([Id, CollectionType]) => ({ Id, CollectionType })) });
  const defOf = async (id, seed) => (await buildRowDefs({ seed })).find((d) => d.id === id);

  it('zwei Film-Bibliotheken: zwei Abfragen mit ParentId, Ergebnis gemischt', async () => {
    setViews([['m1', 'movies'], ['m2', 'movies']]);
    api.getLatest.mockImplementation(async (p) => (p.ParentId === 'm1' ? [mov('a', 10), mov('b', 2)] : [mov('c', 5)]));
    const def = await defOf('latest-movies', 's1');
    expect(ids(await def.load())).toEqual(['a', 'c', 'b']);
    const calls = api.getLatest.mock.calls.map((c) => c[0]);
    expect(calls.map((c) => c.ParentId).sort()).toEqual(['m1', 'm2']);
    expect(calls[0].Fields).toContain('DateLastMediaAdded');
  });

  it('eine Bibliothek: genau ein Aufruf mit ParentId', async () => {
    setViews([['m1', 'movies'], ['t1', 'tvshows']]);
    const def = await defOf('latest-movies', 's2');
    await def.load();
    expect(api.getLatest).toHaveBeenCalledTimes(1);
    expect(api.getLatest.mock.calls[0][0].ParentId).toBe('m1');
  });

  it('ausgeschlossene Bibliothek wird nicht abgefragt', async () => {
    setViews([['m1', 'movies'], ['m2', 'movies']]);
    api.getUser.mockResolvedValue({ Configuration: { LatestItemsExcludes: ['m2'] } });
    const def = await defOf('latest-movies', 's3');
    await def.load();
    expect(api.getLatest.mock.calls.map((c) => c[0].ParentId)).toEqual(['m1']);
  });

  it('hängt getUser, lädt die Zeile nach 3 s ohne Ausschlüsse', async () => {
    setViews([['m1', 'movies'], ['m2', 'movies']]);
    const def = await defOf('latest-movies', 's7');
    api.getUser.mockReturnValue(new Promise(() => {}));
    vi.useFakeTimers();
    try {
      const p = def.load();
      await vi.advanceTimersByTimeAsync(3000);
      await p;
    } finally { vi.useRealTimers(); }
    expect(api.getLatest.mock.calls.map((c) => c[0].ParentId).sort()).toEqual(['m1', 'm2']);
  });

  it('eine von zwei Abfragen schlägt fehl: die andere Liste kommt', async () => {
    setViews([['m1', 'movies'], ['m2', 'movies']]);
    api.getLatest.mockImplementation(async (p) => { if (p.ParentId === 'm1') throw new Error('x'); return [mov('c', 5)]; });
    const def = await defOf('latest-movies', 's4');
    expect(ids(await def.load())).toEqual(['c']);
  });

  it('alle Abfragen schlagen fehl: Fehler wird geworfen', async () => {
    setViews([['m1', 'movies'], ['m2', 'movies']]);
    api.getLatest.mockRejectedValue(new Error('boom'));
    const def = await defOf('latest-movies', 's5');
    await expect(def.load()).rejects.toThrow('boom');
  });

  it('ohne Film-Bibliothek keine Filme-Zeile', async () => {
    setViews([['t1', 'tvshows']]);
    const defs = await buildRowDefs({ seed: 's6' });
    expect(defs.some((d) => d.id === 'latest-movies')).toBe(false);
    expect(defs.some((d) => d.id === 'latest-series')).toBe(true);
  });
});

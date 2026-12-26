// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import feature from '../src/js/features/tvlatest.js';
import { features } from '../src/js/features/index.js';
import {
  startTvLatest, stopTvLatest, latestViews, planFor, TVL_TITLES, TVL_WAIT_MS, TVL_LATE_MS,
} from '../src/js/tvlatest/tvlatest.js';

const V = {
  film: { Id: 'v1', Name: 'Filme', CollectionType: 'movies' },
  serien: { Id: 'v2', Name: 'Serien', CollectionType: 'tvshows' },
  testfilme: { Id: 'v3', Name: 'Testfilme', CollectionType: 'movies' },
  testserien: { Id: 'v4', Name: 'Testserien', CollectionType: 'tvshows' },
  musik: { Id: 'v5', Name: 'Musik', CollectionType: 'music' },
  listen: { Id: 'v6', Name: 'Wiedergabelisten', CollectionType: 'playlists' },
};
const iso = (d) => new Date(Date.UTC(2026, 11, d)).toISOString();
const mov = (id, d) => ({ Id: id, Type: 'Movie', DateCreated: iso(d) });
const ser = (id, d) => ({ Id: id, Type: 'Series', DateLastMediaAdded: iso(d) });

const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

/** Nachbau von Jellyfins emby-itemscontainer (refreshItems/onDataFetched) für eine Neuheiten-Zeile. */
function makeSection(parent, view, nativeItems) {
  const frag = document.createElement('div');
  frag.className = 'verticalSection hide';
  frag.innerHTML = `<div class="sectionTitleContainer"><h2 class="sectionTitle sectionTitle-cards">Kürzlich hinzugefügt in ${view.Name}</h2></div>`
    + '<div is="emby-scroller"><div is="emby-itemscontainer" class="itemsContainer scrollSlider"></div></div>';
  parent.appendChild(frag);
  const ic = frag.querySelector('.itemsContainer');
  ic.fetchData = vi.fn(() => Promise.resolve(nativeItems));
  ic.getItemsHtml = (items) => items.map((it) => `<div class="card" data-id="${it.Id}"></div>`).join('');
  ic.parentContainer = frag;
  ic.refreshItems = function () {
    return this.fetchData().then((result) => {
      const items = result.Items || result;
      frag.classList.toggle('hide', !items.length);
      this.innerHTML = this.getItemsHtml(items);
      if (this.afterRefresh) this.afterRefresh(result);
    });
  };
  return frag;
}

function buildHome(views) {
  document.body.innerHTML = '<div id="indexPage" class="page"><div class="sections homeSectionsContainer">'
    + '<div class="verticalSection section0"></div><div class="verticalSection section1"></div></div></div>';
  const host = document.querySelector('.section1');
  const out = {};
  for (const v of views) out[v.Id] = makeSection(host, v, [mov(`native-${v.Id}`, 1)]);
  return out;
}

const ids = (frag) => [...frag.querySelectorAll('.card')].map((c) => c.getAttribute('data-id'));
const title = (frag) => frag.querySelector('.sectionTitle').textContent;
const ic = (frag) => frag.querySelector('.itemsContainer');
const refreshAll = (secs) => Promise.all(Object.values(secs).map((f) => ic(f).refreshItems()));

function mkApi({ views, excludes = [], latest = {}, fail = [], hangViews = false }) {
  const calls = [];
  const c = {
    getCurrentUserId: () => 'u1',
    getUrl: (path, params) => ({ path, params: params || {} }),
    getJSON: vi.fn((u) => {
      calls.push(u);
      if (u.path === '/UserViews') return hangViews ? new Promise(() => {}) : Promise.resolve({ Items: views });
      if (u.path === '/Users/u1') return Promise.resolve({ Id: 'u1', Configuration: { LatestItemsExcludes: excludes } });
      if (u.path === '/Items/Latest') {
        if (fail.includes(u.params.ParentId)) return Promise.reject(new Error('x'));
        return Promise.resolve(latest[u.params.ParentId] || []);
      }
      return Promise.reject(new Error('unbekannt'));
    }),
  };
  c.calls = calls;
  return c;
}

const ALL4 = [V.film, V.serien, V.testfilme, V.testserien];
const LATEST4 = {
  v1: [mov('f1', 10), mov('f2', 5)],
  v3: [mov('t1', 8), mov('t2', 2)],
  v2: [ser('s1', 3)],
  v4: [ser('ts1', 9)],
};

describe('tvlatest: reine Logik', () => {
  it('latestViews filtert wie Jellyfin (Ausschlüsse, Typen, ohne Id)', () => {
    const list = latestViews([V.film, V.listen, V.serien, { Name: 'x' }, V.testfilme, V.musik], ['v2']);
    expect(list.map((v) => v.Id)).toEqual(['v1', 'v3', 'v5']);
    expect(latestViews([{ Id: 'm', Name: 'Gemischt' }], []).length).toBe(1); // ohne CollectionType bleibt drin
  });

  it('planFor: erste je Typ mischt, weitere leer, Einzel-/Fremdtypen null', () => {
    const list = [V.film, V.serien, V.testfilme, V.musik];
    expect(planFor(0, list)).toEqual({ role: 'merge', type: 'movies', views: [V.film, V.testfilme] });
    expect(planFor(2, list)).toEqual({ role: 'empty' });
    expect(planFor(1, list)).toBeNull(); // nur eine Serienbibliothek
    expect(planFor(3, list)).toBeNull();
    expect(planFor(9, list)).toBeNull();
  });
});

describe('tvlatest: TV-Startseite', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    document.documentElement.className = 'layout-tv';
    delete window.ApiClient;
  });
  afterEach(() => {
    stopTvLatest();
    if (window.__lfxTvLatest) window.__lfxTvLatest.destroy();
    vi.useRealTimers();
    document.documentElement.className = '';
    document.body.innerHTML = '';
  });

  it('Feature registriert, match nur bei layout-tv', () => {
    expect(features.map((f) => f.name)).toContain('tvlatest');
    expect(feature.match()).toBe(true);
    document.documentElement.className = 'layout-desktop';
    expect(feature.match()).toBe(false);
  });

  it('mischt je Typ in die erste Zeile, weitere Zeilen werden leer und versteckt, Titel umbenannt', async () => {
    window.ApiClient = mkApi({ views: ALL4, latest: LATEST4 });
    startTvLatest();
    const secs = buildHome(ALL4);
    await flush(); // Observer patcht vor Jellyfins resume
    await refreshAll(secs);
    await flush();
    expect(ids(secs.v1)).toEqual(['f1', 't1', 'f2', 't2']);
    expect(ids(secs.v2)).toEqual(['ts1', 's1']);
    expect(secs.v3.classList.contains('hide')).toBe(true);
    expect(secs.v4.classList.contains('hide')).toBe(true);
    expect(ids(secs.v3)).toEqual([]);
    expect(title(secs.v1)).toBe(TVL_TITLES.movies);
    expect(title(secs.v2)).toBe(TVL_TITLES.tvshows);
    expect(title(secs.v3)).toBe('Kürzlich hinzugefügt in Testfilme');
    const latestCalls = window.ApiClient.calls.filter((u) => u.path === '/Items/Latest');
    expect(latestCalls.map((u) => u.params.ParentId).sort()).toEqual(['v1', 'v2', 'v3', 'v4']);
    expect(latestCalls[0].params).toMatchObject({ userId: 'u1', GroupItems: true, Limit: 20 });
    expect(latestCalls[0].params.Fields).toContain('DateCreated');
  });

  it('zweiter Abruf (Websocket-Refresh) findet die Zeile trotz neuem Titel wieder', async () => {
    window.ApiClient = mkApi({ views: ALL4, latest: LATEST4 });
    startTvLatest();
    const secs = buildHome(ALL4);
    await flush();
    await refreshAll(secs);
    await flush();
    await ic(secs.v1).refreshItems();
    await flush();
    expect(ids(secs.v1)).toEqual(['f1', 't1', 'f2', 't2']);
    expect(title(secs.v1)).toBe(TVL_TITLES.movies);
  });

  it('nur eine Bibliothek je Typ: Jellyfins Original bleibt', async () => {
    window.ApiClient = mkApi({ views: [V.film, V.serien], latest: LATEST4 });
    startTvLatest();
    const secs = buildHome([V.film, V.serien]);
    await flush();
    await refreshAll(secs);
    await flush();
    expect(ids(secs.v1)).toEqual(['native-v1']);
    expect(title(secs.v1)).toBe('Kürzlich hinzugefügt in Filme');
    expect(window.ApiClient.calls.some((u) => u.path === '/Items/Latest')).toBe(false);
  });

  it('LatestItemsExcludes und übersprungene Typen verschieben die Zuordnung korrekt', async () => {
    const views = [V.listen, V.film, V.serien, V.testfilme, V.testserien];
    window.ApiClient = mkApi({ views, excludes: ['v4'], latest: LATEST4 });
    startTvLatest();
    const secs = buildHome([V.film, V.serien, V.testfilme]); // Jellyfin: ohne Wiedergabelisten und ohne v4
    await flush();
    await refreshAll(secs);
    await flush();
    expect(ids(secs.v1)).toEqual(['f1', 't1', 'f2', 't2']);
    expect(ids(secs.v2)).toEqual(['native-v2']);
    expect(secs.v3.classList.contains('hide')).toBe(true);
  });

  it('DOM passt nicht zur Liste (Titel/Anzahl) → überall Original', async () => {
    window.ApiClient = mkApi({ views: ALL4, latest: LATEST4 });
    startTvLatest();
    const secs = buildHome([V.film, V.serien, V.testfilme, { ...V.testserien, Name: 'Anders' }]);
    await flush();
    await refreshAll(secs);
    await flush();
    expect(ids(secs.v1)).toEqual(['native-v1']);
    expect(ids(secs.v3)).toEqual(['native-v3']);
    expect(secs.v3.classList.contains('hide')).toBe(false);
  });

  it('Views hängen → nach der Wartezeit Original', async () => {
    window.ApiClient = mkApi({ views: ALL4, latest: LATEST4, hangViews: true });
    startTvLatest();
    const secs = buildHome(ALL4);
    await flush();
    const p = refreshAll(secs);
    await flush();
    expect(ids(secs.v1)).toEqual([]);
    vi.advanceTimersByTime(TVL_WAIT_MS);
    await p;
    await flush();
    expect(ids(secs.v1)).toEqual(['native-v1']);
    expect(ids(secs.v3)).toEqual(['native-v3']);
  });

  it('eine Bibliothek schlägt fehl → Rest gemischt; alle fehl → Original', async () => {
    window.ApiClient = mkApi({ views: ALL4, latest: LATEST4, fail: ['v3', 'v2', 'v4'] });
    startTvLatest();
    const secs = buildHome(ALL4);
    await flush();
    await refreshAll(secs);
    await flush();
    expect(ids(secs.v1)).toEqual(['f1', 'f2']);
    expect(ids(secs.v2)).toEqual(['native-v2']);
    expect(title(secs.v2)).toBe('Kürzlich hinzugefügt in Serien');
  });

  it('spät gestartet (Seite schon da) → patcht und lädt selbst neu', async () => {
    window.ApiClient = mkApi({ views: ALL4, latest: LATEST4 });
    const secs = buildHome(ALL4);
    await refreshAll(secs); // Jellyfin hat schon nativ gerendert
    expect(ids(secs.v1)).toEqual(['native-v1']);
    startTvLatest();
    await flush();
    expect(ids(secs.v1)).toEqual(['f1', 't1', 'f2', 't2']);
    expect(secs.v3.classList.contains('hide')).toBe(true);
  });

  it('früh gepatcht, aber Jellyfin lädt nie → Rückfall-Anstoß nach TVL_LATE_MS', async () => {
    window.ApiClient = mkApi({ views: ALL4, latest: LATEST4 });
    startTvLatest();
    const secs = buildHome(ALL4);
    await flush();
    expect(ids(secs.v1)).toEqual([]);
    vi.advanceTimersByTime(TVL_LATE_MS);
    await flush();
    expect(ids(secs.v1)).toEqual(['f1', 't1', 'f2', 't2']);
  });

  it('älteres natives Ergebnis rendert nach dem Patch → genau ein Neuladen', async () => {
    window.ApiClient = mkApi({ views: ALL4, latest: LATEST4 });
    const secs = buildHome(ALL4);
    let release;
    const c = ic(secs.v1);
    c.fetchData = vi.fn(() => new Promise((r) => { release = () => r([mov('alt', 1)]); }));
    const inflight = c.refreshItems(); // nativer Abruf läuft noch
    startTvLatest();
    await flush();
    expect(ids(secs.v1)).toEqual(['f1', 't1', 'f2', 't2']);
    release();
    await inflight;
    expect(ids(secs.v1)).toEqual(['alt']);
    await flush();
    expect(ids(secs.v1)).toEqual(['f1', 't1', 'f2', 't2']);
  });

  it('ohne layout-tv passiert nichts', async () => {
    document.documentElement.className = 'layout-desktop';
    window.ApiClient = mkApi({ views: ALL4, latest: LATEST4 });
    startTvLatest();
    const secs = buildHome(ALL4);
    await flush();
    await refreshAll(secs);
    await flush();
    expect(ids(secs.v1)).toEqual(['native-v1']);
    expect(window.ApiClient.getJSON).not.toHaveBeenCalled();
  });

  it('kein Doppel-Patch, nur eine Instanz; stop stellt Original und Titel wieder her', async () => {
    window.ApiClient = mkApi({ views: ALL4, latest: LATEST4 });
    const secs = buildHome(ALL4);
    const orig = ic(secs.v1).fetchData;
    expect(startTvLatest()).toBe(true);
    expect(startTvLatest()).toBe(false);
    expect(window.__lfxTvLatest.version).toBe('1');
    await flush();
    const patchedFn = ic(secs.v1).fetchData;
    expect(patchedFn).not.toBe(orig);
    secs.v1.parentNode.appendChild(document.createElement('div')).className = 'verticalSection'; // Mutation → erneuter Scan
    await flush();
    expect(ic(secs.v1).fetchData).toBe(patchedFn);
    expect(title(secs.v1)).toBe(TVL_TITLES.movies);
    stopTvLatest();
    expect(window.__lfxTvLatest).toBeUndefined();
    expect(ic(secs.v1).fetchData).toBe(orig);
    expect(title(secs.v1)).toBe('Kürzlich hinzugefügt in Filme');
    await flush();
    expect(ids(secs.v1)).toEqual(['native-v1']);
  });
});

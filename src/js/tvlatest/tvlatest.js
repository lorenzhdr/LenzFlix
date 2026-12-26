// LenzFlix TV: „Neu hinzugefügt“ über alle Film-/Serienbibliotheken auf Jellyfins nativer TV-Startseite (html.layout-tv).
// Jellyfin baut dort je Bibliothek eine Zeile „Kürzlich hinzugefügt in <Name>“ (homesections/sections/recentlyAdded.ts):
// .homeSectionsContainer > .verticalSection.section<i> > .verticalSection (je Bibliothek, Reihenfolge = /UserViews ohne
// LatestItemsExcludes und ohne SKIP_TYPES) mit .itemsContainer (Properties fetchData / getItemsHtml / parentContainer).
// Wir ersetzen nur fetchData: die erste Bibliothek eines Typs liefert die gemischte Liste (mergeLatest), weitere desselben
// Typs liefern [] (Jellyfin blendet den Abschnitt dann selbst per .hide aus), alles andere bleibt beim Original.
// Im Zweifel (Zuordnung unklar, Timeout, Fehler) immer Jellyfins Original. Keine React-Knoten (TV-Startseite ist Legacy).
// Eigenständig (nur der importfreie Merge), Chromium-53-tauglich: Hauptbundle (Feature tvlatest) und Zusatzskript
// lenzupnext.js tragen denselben Code; wer zuerst startet, besitzt über window.__lfxTvLatest.
import { mergeLatest } from '../shared/latestmerge.js';

export const TVLATEST_VERSION = '1';
export const TVL_LIMIT = 20;
export const TVL_WAIT_MS = 3000;
export const TVL_LATE_MS = 1500;
export const TVL_TTL_MS = 5 * 60 * 1000;
export const TVL_TITLES = { movies: 'Neu hinzugefügt: Filme', tvshows: 'Neu hinzugefügt: Serien' };
const SKIP_TYPES = ['playlists', 'livetv', 'boxsets', 'channels', 'folders'];
const MERGE_TYPES = ['movies', 'tvshows'];
const SUB = '.homeSectionsContainer > .verticalSection > .verticalSection';
const FIELDS = 'PrimaryImageAspectRatio,Path,DateCreated,DateLastMediaAdded';
const MARK = '__lfxTvl';

const api = () => window.ApiClient || null;
const isTvLayout = () => document.documentElement.classList.contains('layout-tv');

function uidNow(c) {
  try {
    return c && typeof c.getCurrentUserId === 'function' ? c.getCurrentUserId() || null : null;
  } catch {
    return null;
  }
}

function getJson(c, path, params) {
  try {
    const url = c.getUrl(path, params);
    if (typeof c.getJSON === 'function') return Promise.resolve(c.getJSON(url));
    return Promise.resolve(c.ajax({ type: 'GET', url, dataType: 'json' }));
  } catch (e) {
    return Promise.reject(e);
  }
}

const asItems = (r) => (Array.isArray(r) ? r : r && Array.isArray(r.Items) ? r.Items : []);

/** Bibliotheken mit eigener „Kürzlich hinzugefügt“-Zeile, in Jellyfins Reihenfolge (gleiche Filterung wie recentlyAdded.ts). */
export function latestViews(views, excludes) {
  const ex = excludes || [];
  return (views || []).filter((v) => v && v.Id && ex.indexOf(v.Id) === -1
    && !(v.CollectionType && SKIP_TYPES.indexOf(v.CollectionType) !== -1));
}

/**
 * Rolle des Abschnitts an Position `index` der Zeilen aus `list` (latestViews):
 * { role: 'merge', type, views } für die erste Bibliothek eines Typs mit ≥ 2 Bibliotheken, { role: 'empty' } für weitere
 * desselben Typs, sonst null (Original).
 */
export function planFor(index, list) {
  const v = list[index];
  if (!v || MERGE_TYPES.indexOf(v.CollectionType) === -1) return null;
  const group = list.filter((x) => x.CollectionType === v.CollectionType);
  if (group.length < 2) return null;
  return group[0] === v ? { role: 'merge', type: v.CollectionType, views: group } : { role: 'empty' };
}

const titleEl = (sub) => sub.querySelector('.sectionTitle');

/** Passt das DOM zur Liste? Gleiche Anzahl Abschnitte und jeder Titel enthält den Bibliotheksnamen (oder ist schon unserer). */
export function matches(subs, list) {
  if (subs.length !== list.length) return false;
  for (let i = 0; i < subs.length; i++) {
    const st = subs[i].querySelector('.itemsContainer');
    const mark = st && st[MARK];
    const h = titleEl(subs[i]);
    const text = mark && mark.title != null ? mark.title : h ? h.textContent || '' : '';
    if (!list[i].Name || text.indexOf(list[i].Name) === -1) return false;
  }
  return true;
}

function siblings(sub) {
  const p = sub.parentNode;
  if (!p) return [];
  const out = [];
  for (let i = 0; i < p.children.length; i++) {
    const el = p.children[i];
    if (el.classList.contains('verticalSection')) out.push(el);
  }
  return out;
}

function tagged(items, st) {
  st.last = items;
  return items;
}

function create() {
  let alive = true;
  let ctx = null; // { uid, at, promise }
  const patched = [];
  let mo = null;

  function loadCtx() {
    const c = api();
    const uid = uidNow(c);
    if (!c || !uid || typeof c.getUrl !== 'function') return Promise.resolve(null);
    if (ctx && ctx.uid === uid && Date.now() - ctx.at < TVL_TTL_MS) return ctx.promise;
    const p = Promise.all([
      getJson(c, '/UserViews', { userId: uid }),
      getJson(c, '/Users/' + uid),
    ]).then((r) => ({
      c,
      uid,
      views: asItems(r[0]),
      excludes: (r[1] && r[1].Configuration && r[1].Configuration.LatestItemsExcludes) || [],
    }));
    const entry = { uid, at: Date.now(), promise: p };
    ctx = entry;
    p.catch(() => {
      if (ctx === entry) ctx = null;
    });
    return p;
  }

  function ctxWithin(ms) {
    let timer;
    return Promise.race([
      loadCtx().catch(() => null),
      new Promise((resolve) => { timer = setTimeout(() => resolve(null), ms); }),
    ]).then((v) => {
      clearTimeout(timer);
      return v;
    });
  }

  function fetchMerged(x, views) {
    const jobs = views.map((v) => getJson(x.c, '/Items/Latest', {
      userId: x.uid, ParentId: v.Id, GroupItems: true, Limit: TVL_LIMIT, Fields: FIELDS,
      ImageTypeLimit: 1, EnableImageTypes: 'Primary,Backdrop,Thumb', EnableUserData: true,
    }).then(asItems, () => null));
    return Promise.all(jobs).then((lists) => {
      const ok = lists.filter((l) => l);
      if (!ok.length) throw new Error('Neueste Medien nicht ladbar');
      return mergeLatest(ok, TVL_LIMIT);
    });
  }

  function setTitle(sub, st, text) {
    const h = titleEl(sub);
    if (!h) return;
    if (st.origTitle == null) st.origTitle = h.textContent;
    st.title = st.origTitle;
    if (h.textContent !== text) h.textContent = text;
  }

  function wrapped(ic, sub, st) {
    st.called = true;
    const native = () => Promise.resolve(st.orig.call(ic)).then((r) => tagged(r, st));
    if (!alive) return native();
    return ctxWithin(TVL_WAIT_MS).then((x) => {
      if (!x || !alive || ic[MARK] !== st) return native();
      const list = latestViews(x.views, x.excludes);
      const subs = siblings(sub);
      if (!matches(subs, list)) return native();
      const plan = planFor(subs.indexOf(sub), list);
      if (!plan) return native();
      if (plan.role === 'empty') return tagged([], st);
      return fetchMerged(x, plan.views).then((items) => {
        if (ic[MARK] === st) setTitle(sub, st, TVL_TITLES[plan.type]);
        return tagged(items, st);
      }, () => native());
    }, () => native());
  }

  function patch(sub, late) {
    const ic = sub.querySelector('.itemsContainer');
    if (!ic || ic[MARK] || typeof ic.fetchData !== 'function') return;
    const st = { orig: ic.fetchData, after: ic.afterRefresh, last: null, retried: false, called: false, origTitle: null, title: null, timer: 0 };
    ic[MARK] = st;
    ic.fetchData = function () { return wrapped(ic, sub, st); };
    // Ein älterer Abruf (vor dem Patch gestartet) kann später noch rendern → dann genau einmal neu laden.
    ic.afterRefresh = function (result) {
      if (typeof st.after === 'function') st.after.call(this, result);
      if (alive && ic[MARK] === st && result !== st.last && !st.retried && typeof ic.refreshItems === 'function') {
        st.retried = true;
        ic.refreshItems();
      }
    };
    patched.push({ ic, sub, st });
    const kick = () => {
      if (alive && ic[MARK] === st && !st.called && document.contains(ic) && typeof ic.refreshItems === 'function') ic.refreshItems();
    };
    if (late) kick();
    else st.timer = setTimeout(kick, TVL_LATE_MS); // Jellyfin lädt sonst selbst per resume({refresh:true})
  }

  function scan(late) {
    if (!alive || !isTvLayout()) return;
    const subs = document.querySelectorAll(SUB);
    for (let i = 0; i < subs.length; i++) patch(subs[i], late);
    // Verwaiste Einträge (Seite neu aufgebaut) vergessen.
    for (let i = patched.length - 1; i >= 0; i--) {
      if (!document.contains(patched[i].ic)) {
        clearTimeout(patched[i].st.timer);
        patched.splice(i, 1);
      }
    }
  }

  function onMutations(records) {
    if (!isTvLayout()) return;
    for (let i = 0; i < records.length; i++) {
      const added = records[i].addedNodes;
      for (let j = 0; j < added.length; j++) {
        const n = added[j];
        if (n.nodeType === 1 && n.classList.contains('verticalSection')) {
          scan(false);
          return;
        }
      }
    }
  }

  if (typeof MutationObserver === 'function' && document.body) {
    mo = new MutationObserver(onMutations);
    mo.observe(document.body, { childList: true, subtree: true });
  }
  if (isTvLayout()) loadCtx().catch(() => null); // vorladen, damit der erste Abruf nicht wartet
  scan(true);

  return function destroy() {
    if (!alive) return;
    alive = false;
    if (mo) mo.disconnect();
    for (let i = 0; i < patched.length; i++) {
      const p = patched[i];
      clearTimeout(p.st.timer);
      if (p.ic[MARK] !== p.st) continue;
      p.ic.fetchData = p.st.orig;
      p.ic.afterRefresh = p.st.after;
      try {
        delete p.ic[MARK];
      } catch {
        p.ic[MARK] = undefined;
      }
      const h = titleEl(p.sub);
      if (h && p.st.origTitle != null) h.textContent = p.st.origTitle;
      if (document.contains(p.ic) && typeof p.ic.refreshItems === 'function') p.ic.refreshItems();
    }
    patched.length = 0;
    if (inst === destroy) inst = null;
    if (window.__lfxTvLatest && window.__lfxTvLatest.destroy === destroy) {
      try {
        delete window.__lfxTvLatest;
      } catch {
        window.__lfxTvLatest = undefined;
      }
    }
  };
}

let inst = null;

/** Startet die gemischten TV-Zeilen. false, wenn schon eine Instanz (dieses oder des anderen Bundles) besitzt. */
export function startTvLatest() {
  if (window.__lfxTvLatest || inst) return false;
  const destroy = create();
  inst = destroy;
  window.__lfxTvLatest = { version: TVLATEST_VERSION, destroy };
  return true;
}

/** Räumt nur ab, wenn diese Instanz Besitzer ist. */
export function stopTvLatest() {
  if (inst) inst();
}

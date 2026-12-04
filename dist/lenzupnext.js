(() => {
  // src/js/autonext/autonext.js
  var AUTONEXT_VERSION = "2";
  var AUTONEXT_DELAY_MS = 5e3;
  var AUTONEXT_TICK_MS = 400;
  var AUTONEXT_EVENT = "lfx:autonext";
  var PREFS_ID = "lenzflix-player";
  var PREFS_CLIENT = "lenzflix";
  var PREFS_KEY = "autoNext";
  var MIRROR = "lfx.autonext.";
  var PAGE = '[id="videoOsdPage"]:not(.hide)';
  var UP = ".upNextContainer:not(.hide):not(.upNextDialog-hidden)";
  var FILL = "lfx-autonext__fill";
  var HOST = "lfx-autonext-host";
  var RETRY_MS = 3e4;
  var inst = null;
  var evSeq = 0;
  var writeChain = Promise.resolve();
  function blocked() {
    return document.documentElement.classList.contains("lfx-theme-store") || Boolean(document.getElementById("lfx-store-park"));
  }
  function warn(e) {
    try {
      console.warn("[LenzFlix] Auto-Weiter", e && e.message ? e.message : "Fehler");
    } catch (e2) {
    }
  }
  var api = () => window.ApiClient || null;
  function uidNow() {
    try {
      const c = api();
      return c && typeof c.getCurrentUserId === "function" ? c.getCurrentUserId() || null : null;
    } catch (e) {
      return null;
    }
  }
  var mirrorKey = (uid) => MIRROR + (uid || "anon");
  function readMirror(uid) {
    try {
      const v = window.localStorage.getItem(mirrorKey(uid));
      return v === "0" ? false : v === "1" ? true : null;
    } catch (e) {
      return null;
    }
  }
  function writeMirror(uid, on) {
    try {
      window.localStorage.setItem(mirrorKey(uid), on ? "1" : "0");
    } catch (e) {
    }
  }
  function getAutoNextEnabled() {
    const m = readMirror(uidNow());
    return m === null ? true : m;
  }
  function readServer() {
    const c = api();
    const uid = uidNow();
    if (!c || !uid || typeof c.getDisplayPreferences !== "function") return null;
    const seq = evSeq;
    let p;
    try {
      p = Promise.resolve(c.getDisplayPreferences(PREFS_ID, uid, PREFS_CLIENT));
    } catch (err) {
      p = Promise.reject(err);
    }
    return p.then((prefs) => {
      const cp = prefs && prefs.CustomPrefs ? prefs.CustomPrefs : null;
      const on = !cp || cp[PREFS_KEY] !== "0";
      if (seq !== evSeq) return getAutoNextEnabled();
      writeMirror(uid, on);
      return on;
    });
  }
  function create() {
    let timer = 0;
    let alive = true;
    let enabled = getAutoNextEnabled();
    let pageWasVisible = false;
    let needLoad = true;
    let busy = false;
    let retryAt = 0;
    let curStart = null;
    let run = null;
    let pending = false;
    const activePage = () => document.querySelector(PAGE);
    function fillOf(btn) {
      for (let n = btn.firstChild; n; n = n.nextSibling) {
        if (n.nodeType === 1 && n.classList.contains(FILL)) return n;
      }
      return null;
    }
    function ensureFill(btn) {
      btn.classList.add(HOST);
      if (fillOf(btn)) return;
      const fill = document.createElement("span");
      fill.className = FILL;
      fill.setAttribute("aria-hidden", "true");
      btn.insertBefore(fill, btn.firstChild);
    }
    function removeFill(btn) {
      btn.classList.remove("is-running");
      btn.classList.remove(HOST);
      let f = fillOf(btn);
      while (f) {
        btn.removeChild(f);
        f = fillOf(btn);
      }
    }
    function removeAllFills() {
      const list = document.querySelectorAll("." + HOST + ", ." + FILL);
      for (let i = 0; i < list.length; i++) {
        const el = list[i];
        if (el.classList.contains(FILL)) {
          if (el.parentNode) el.parentNode.removeChild(el);
        } else {
          el.classList.remove("is-running");
          el.classList.remove(HOST);
        }
      }
    }
    function videoEl() {
      return document.querySelector("video.htmlvideoplayer");
    }
    function onVideoAbort() {
      if (run) endRun();
    }
    function onSeeking() {
      if (run && run.video && run.video.currentTime < run.startTime - 1) endRun();
    }
    function unbindVideo() {
      if (!run || !run.video) return;
      run.video.removeEventListener("pause", onVideoAbort);
      run.video.removeEventListener("emptied", onVideoAbort);
      run.video.removeEventListener("seeking", onSeeking);
    }
    function endRun() {
      unbindVideo();
      run = null;
      if (curStart) curStart.classList.remove("is-running");
    }
    function startRun() {
      const btn = curStart;
      if (!btn || !enabled || blocked()) return;
      if (run) endRun();
      const video = videoEl();
      run = { deadline: Date.now() + AUTONEXT_DELAY_MS, startTime: video ? video.currentTime : 0, video };
      if (video) {
        video.addEventListener("pause", onVideoAbort);
        video.addEventListener("emptied", onVideoAbort);
        video.addEventListener("seeking", onSeeking);
      }
      ensureFill(btn);
      btn.classList.remove("is-running");
      void btn.offsetWidth;
      btn.classList.add("is-running");
    }
    function tryStart() {
      if (!pending || run || !enabled) return;
      const v = videoEl();
      if (v && v.paused) return;
      pending = false;
      startRun();
    }
    function fire() {
      const page = activePage();
      const sb = page && page.querySelector(UP + " .btnStartNow");
      endRun();
      if (!sb || blocked() || sb !== curStart) return;
      sb.click();
    }
    function onToggle(ev) {
      const on = Boolean(ev && ev.detail && ev.detail.on);
      if (on === enabled) return;
      enabled = on;
      if (!on) {
        pending = false;
        endRun();
        if (curStart) removeFill(curStart);
      } else if (curStart && !blocked()) {
        ensureFill(curStart);
        pending = true;
        tryStart();
      }
    }
    let seenEvents = 0;
    function onEvent(ev) {
      seenEvents++;
      onToggle(ev);
    }
    function sync() {
      if (!alive || busy || !needLoad || Date.now() < retryAt) return;
      const seq = evSeq;
      const seen = seenEvents;
      const p = readServer();
      if (!p) return;
      busy = true;
      p.then((on) => {
        busy = false;
        if (!alive) return;
        needLoad = false;
        if (seq !== evSeq || seen !== seenEvents) return;
        onToggle({ detail: { on } });
      }, (e) => {
        busy = false;
        if (!alive) return;
        retryAt = Date.now() + RETRY_MS;
        warn(e);
      });
    }
    function tick() {
      if (!alive) return;
      if (blocked()) {
        endRun();
        pending = false;
        curStart = null;
        removeAllFills();
        pageWasVisible = false;
        return;
      }
      const page = activePage();
      if (page && !pageWasVisible) needLoad = true;
      pageWasVisible = Boolean(page);
      sync();
      const up = page && page.querySelector(UP);
      const start2 = up && up.querySelector(".btnStartNow");
      if (!start2) {
        if (run) endRun();
        pending = false;
        curStart = null;
        return;
      }
      const fresh = start2 !== curStart;
      if (fresh) {
        if (run) endRun();
        curStart = start2;
        pending = enabled;
      }
      if (enabled) ensureFill(start2);
      else if (fillOf(start2) || start2.classList.contains(HOST)) removeFill(start2);
      tryStart();
      if (!run) return;
      if (run.video && run.video.currentTime < run.startTime - 1) {
        endRun();
        return;
      }
      if (Date.now() >= run.deadline) fire();
    }
    window.addEventListener(AUTONEXT_EVENT, onEvent);
    timer = window.setInterval(tick, AUTONEXT_TICK_MS);
    tick();
    return function destroy() {
      if (!alive) return;
      alive = false;
      window.clearInterval(timer);
      window.removeEventListener(AUTONEXT_EVENT, onEvent);
      endRun();
      removeAllFills();
      curStart = null;
      if (inst === destroy) inst = null;
      if (window.__lfxAutoNext && window.__lfxAutoNext.destroy === destroy) {
        try {
          delete window.__lfxAutoNext;
        } catch (e) {
          window.__lfxAutoNext = void 0;
        }
      }
    };
  }
  function startAutoNext() {
    if (window.__lfxAutoNext || inst) return false;
    const destroy = create();
    inst = destroy;
    window.__lfxAutoNext = { version: AUTONEXT_VERSION, destroy };
    return true;
  }

  // src/js/shared/latestmerge.js
  var validTime = (s) => {
    const t = Date.parse(s);
    return Number.isFinite(t) && t > 0 ? t : null;
  };
  function mergeLatest(lists, limit) {
    if (lists.length === 1) return lists[0].slice(0, limit);
    const all = [];
    lists.forEach((list, li) => {
      let prev = Infinity;
      list.forEach((item, pos) => {
        let t = null;
        if (item.Type === "Series") t = validTime(item.DateLastMediaAdded);
        else if (item.Type !== "Season") t = validTime(item.DateCreated);
        prev = Math.min(t != null ? t : Infinity, prev);
        all.push({ item, eff: prev, pos, li });
      });
    });
    all.sort((a, b) => (b.eff === a.eff ? 0 : b.eff > a.eff ? 1 : -1) || a.pos - b.pos || a.li - b.li);
    const seen = /* @__PURE__ */ new Set();
    const out = [];
    for (const { item } of all) {
      if (item.Id != null) {
        if (seen.has(item.Id)) continue;
        seen.add(item.Id);
      }
      out.push(item);
      if (out.length >= limit) break;
    }
    return out;
  }

  // src/js/tvlatest/tvlatest.js
  var TVLATEST_VERSION = "1";
  var TVL_LIMIT = 20;
  var TVL_WAIT_MS = 3e3;
  var TVL_LATE_MS = 1500;
  var TVL_TTL_MS = 5 * 60 * 1e3;
  var TVL_TITLES = { movies: "Neu hinzugef\xFCgt: Filme", tvshows: "Neu hinzugef\xFCgt: Serien" };
  var SKIP_TYPES = ["playlists", "livetv", "boxsets", "channels", "folders"];
  var MERGE_TYPES = ["movies", "tvshows"];
  var SUB = ".homeSectionsContainer > .verticalSection > .verticalSection";
  var FIELDS = "PrimaryImageAspectRatio,Path,DateCreated,DateLastMediaAdded";
  var MARK = "__lfxTvl";
  var api2 = () => window.ApiClient || null;
  var isTvLayout = () => document.documentElement.classList.contains("layout-tv");
  function uidNow2(c) {
    try {
      return c && typeof c.getCurrentUserId === "function" ? c.getCurrentUserId() || null : null;
    } catch (e) {
      return null;
    }
  }
  function getJson(c, path, params) {
    try {
      const url = c.getUrl(path, params);
      if (typeof c.getJSON === "function") return Promise.resolve(c.getJSON(url));
      return Promise.resolve(c.ajax({ type: "GET", url, dataType: "json" }));
    } catch (e) {
      return Promise.reject(e);
    }
  }
  var asItems = (r) => Array.isArray(r) ? r : r && Array.isArray(r.Items) ? r.Items : [];
  function latestViews(views, excludes) {
    const ex = excludes || [];
    return (views || []).filter((v) => v && v.Id && ex.indexOf(v.Id) === -1 && !(v.CollectionType && SKIP_TYPES.indexOf(v.CollectionType) !== -1));
  }
  function planFor(index, list) {
    const v = list[index];
    if (!v || MERGE_TYPES.indexOf(v.CollectionType) === -1) return null;
    const group = list.filter((x) => x.CollectionType === v.CollectionType);
    if (group.length < 2) return null;
    return group[0] === v ? { role: "merge", type: v.CollectionType, views: group } : { role: "empty" };
  }
  var titleEl = (sub) => sub.querySelector(".sectionTitle");
  function matches(subs, list) {
    if (subs.length !== list.length) return false;
    for (let i = 0; i < subs.length; i++) {
      const st = subs[i].querySelector(".itemsContainer");
      const mark = st && st[MARK];
      const h = titleEl(subs[i]);
      const text = mark && mark.title != null ? mark.title : h ? h.textContent || "" : "";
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
      if (el.classList.contains("verticalSection")) out.push(el);
    }
    return out;
  }
  function tagged(items, st) {
    st.last = items;
    return items;
  }
  function create2() {
    let alive = true;
    let ctx = null;
    const patched = [];
    let mo = null;
    function loadCtx() {
      const c = api2();
      const uid = uidNow2(c);
      if (!c || !uid || typeof c.getUrl !== "function") return Promise.resolve(null);
      if (ctx && ctx.uid === uid && Date.now() - ctx.at < TVL_TTL_MS) return ctx.promise;
      const p = Promise.all([
        getJson(c, "/UserViews", { userId: uid }),
        getJson(c, "/Users/" + uid)
      ]).then((r) => ({
        c,
        uid,
        views: asItems(r[0]),
        excludes: r[1] && r[1].Configuration && r[1].Configuration.LatestItemsExcludes || []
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
        new Promise((resolve) => {
          timer = setTimeout(() => resolve(null), ms);
        })
      ]).then((v) => {
        clearTimeout(timer);
        return v;
      });
    }
    function fetchMerged(x, views) {
      const jobs = views.map((v) => getJson(x.c, "/Items/Latest", {
        userId: x.uid,
        ParentId: v.Id,
        GroupItems: true,
        Limit: TVL_LIMIT,
        Fields: FIELDS,
        ImageTypeLimit: 1,
        EnableImageTypes: "Primary,Backdrop,Thumb",
        EnableUserData: true
      }).then(asItems, () => null));
      return Promise.all(jobs).then((lists) => {
        const ok = lists.filter((l) => l);
        if (!ok.length) throw new Error("Neueste Medien nicht ladbar");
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
        if (plan.role === "empty") return tagged([], st);
        return fetchMerged(x, plan.views).then((items) => {
          if (ic[MARK] === st) setTitle(sub, st, TVL_TITLES[plan.type]);
          return tagged(items, st);
        }, () => native());
      }, () => native());
    }
    function patch(sub, late) {
      const ic = sub.querySelector(".itemsContainer");
      if (!ic || ic[MARK] || typeof ic.fetchData !== "function") return;
      const st = { orig: ic.fetchData, after: ic.afterRefresh, last: null, retried: false, called: false, origTitle: null, title: null, timer: 0 };
      ic[MARK] = st;
      ic.fetchData = function() {
        return wrapped(ic, sub, st);
      };
      ic.afterRefresh = function(result) {
        if (typeof st.after === "function") st.after.call(this, result);
        if (alive && ic[MARK] === st && result !== st.last && !st.retried && typeof ic.refreshItems === "function") {
          st.retried = true;
          ic.refreshItems();
        }
      };
      patched.push({ ic, sub, st });
      const kick = () => {
        if (alive && ic[MARK] === st && !st.called && document.contains(ic) && typeof ic.refreshItems === "function") ic.refreshItems();
      };
      if (late) kick();
      else st.timer = setTimeout(kick, TVL_LATE_MS);
    }
    function scan(late) {
      if (!alive || !isTvLayout()) return;
      const subs = document.querySelectorAll(SUB);
      for (let i = 0; i < subs.length; i++) patch(subs[i], late);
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
          if (n.nodeType === 1 && n.classList.contains("verticalSection")) {
            scan(false);
            return;
          }
        }
      }
    }
    if (typeof MutationObserver === "function" && document.body) {
      mo = new MutationObserver(onMutations);
      mo.observe(document.body, { childList: true, subtree: true });
    }
    if (isTvLayout()) loadCtx().catch(() => null);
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
        } catch (e) {
          p.ic[MARK] = void 0;
        }
        const h = titleEl(p.sub);
        if (h && p.st.origTitle != null) h.textContent = p.st.origTitle;
        if (document.contains(p.ic) && typeof p.ic.refreshItems === "function") p.ic.refreshItems();
      }
      patched.length = 0;
      if (inst2 === destroy) inst2 = null;
      if (window.__lfxTvLatest && window.__lfxTvLatest.destroy === destroy) {
        try {
          delete window.__lfxTvLatest;
        } catch (e) {
          window.__lfxTvLatest = void 0;
        }
      }
    };
  }
  var inst2 = null;
  function startTvLatest() {
    if (window.__lfxTvLatest || inst2) return false;
    const destroy = create2();
    inst2 = destroy;
    window.__lfxTvLatest = { version: TVLATEST_VERSION, destroy };
    return true;
  }

  // src/js/autonext/standalone.js
  function start() {
    startAutoNext();
    startTvLatest();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();

/* LENZFLIX · Downloads (reine Leseseite). Klassisches Script (ES2016, kein async/await, kein ?. / ??) für Chromium 53.
   Braucht common.js (window.LfxPage). Vertrag der Daten: docs/queue-api.md.
   Daten nur per textContent, Token nur im Header, kein console-Logging, keine style-Attribute (CSP). */
(function () {
  'use strict';

  var P = window.LfxPage;
  var el = P.el;

  var API_QUEUE = '/lenzflix-queue/api/queue';
  var API_POSTER = '/lenzflix-queue/api/poster/';
  var REFRESH_MS = 10000;
  var TIMEOUT_MS = 15000;
  var POSTER_TIMEOUT_MS = 20000;
  var POSTER_RETRY_MS = 5 * 60000;
  var POSTER_PARALLEL = 4;
  var SAY_MS = 60000;
  var PAGE_ROWS = 20;
  var NBSP = '\u00a0';
  var WEEKDAYS = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
  var STATUS = {
    downloading: 'Lädt',
    waiting: 'Wartet',
    unpacking: 'Wird entpackt',
    importing: 'Wird einsortiert',
    paused: 'Pausiert',
    failed: 'Quelle defekt, es wird neu gesucht',
    review: 'Geladen, muss manuell überprüft werden',
  };
  var REVIEW_PACK = 'Teilweise verfügbar, fehlende Folgen erkannt, muss manuell überprüft werden';

  /* ---------- Formatierer (rein, Zeiten manuell: alte Browser kennen keine Zeitzonen-Optionen) ---------- */

  /** Restzeit → „weniger als 1 Minute“, „etwa 25 Minuten“, „etwa 1,5 Stunden“, „etwa 2 Tage“; unbekannt → ''. */
  function fmtLeft(sec) {
    if (sec == null || !isFinite(sec) || sec < 0) return '';
    if (sec < 60) return 'weniger als 1 Minute';
    var m = Math.round(sec / 60);
    if (m >= 10) m = Math.round(m / 5) * 5;
    if (m < 60) return 'etwa ' + m + (m === 1 ? ' Minute' : ' Minuten');
    var h = sec / 3600;
    h = h < 2.75 ? Math.round(h * 2) / 2 : Math.round(h);
    if (h < 36) return 'etwa ' + String(h).replace('.', ',') + (h === 1 ? ' Stunde' : ' Stunden');
    return 'etwa ' + Math.max(2, Math.round(sec / 86400)) + ' Tage';
  }

  /**
   * Zeitpunkt, passend zur Entfernung gerundet (5 Min, 15 Min, volle Stunde, danach nur das Datum).
   * → null | { soon } | { day, clock } | { date, short }. Vergangenes gilt als „gleich“ (Schätzung knapp verfehlt).
   */
  function moment(iso, now) {
    if (!iso) return null;
    var t = new Date(iso).getTime();
    if (isNaN(t)) return null;
    var diff = t - now;
    if (diff < 5 * 60000) return { soon: true };
    var d;
    if (diff < 12 * 3600000) {
      var step = (diff < 3 * 3600000 ? 5 : 15) * 60000;
      d = new Date(Math.round(t / step) * step);
    } else {
      d = new Date(t + 30 * 60000);
      d.setMinutes(0, 0, 0);
    }
    var today = new Date(now);
    var days = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - new Date(today.getFullYear(), today.getMonth(), today.getDate())) / 86400000);
    if (days > 6) {
      return { date: d.getDate() + '.' + NBSP + P.MONTHS[d.getMonth()], short: d.getDate() + '.' + NBSP + P.MONTHS_SHORT[d.getMonth()] };
    }
    return {
      day: days <= 0 ? 'heute' : days === 1 ? 'morgen' : WEEKDAYS[d.getDay()],
      clock: d.getMinutes() ? d.getHours() + ':' + P.pad2(d.getMinutes()) : d.getHours() + NBSP + 'Uhr',
    };
  }

  /** „gleich“, „heute gegen 21:30“, „Donnerstag gegen 18 Uhr“, „etwa am 4. Januar“; unbekannt → ''. */
  function fmtWhen(iso, now) {
    var m = moment(iso, now);
    if (!m) return '';
    if (m.soon) return 'gleich';
    return m.date ? 'etwa am ' + m.date : m.day + ' gegen ' + m.clock;
  }

  /** Zeitpunkt eines Stands: heute nur die Uhrzeit, sonst mit Datum. */
  function fmtStand(iso, now) {
    var d = new Date(iso);
    if (!iso || isNaN(d.getTime())) return '';
    if (d.toDateString() === new Date(now).toDateString()) return 'heute, ' + d.getHours() + ':' + P.pad2(d.getMinutes()) + ' Uhr';
    return P.fmtDateTime(iso);
  }

  function fmtSpeed(bps) {
    var v = (Number(bps) || 0) / 1e6;
    if (v <= 0) return '0 MB/s';
    if (v < 0.1) return '< 0,1 MB/s';
    return P.fmtDec(v, v < 10 ? 1 : 0) + ' MB/s';
  }

  /** Ganze Prozent, abgerundet: „100“ erst, wenn wirklich alles da ist. */
  function percent(p) {
    return Math.max(0, Math.min(100, Math.floor(Number(p) || 0)));
  }

  function fmtSize(bytes) {
    return bytes > 0 ? P.fmtBytes(bytes) : 'Größe unklar';
  }

  /** [3,4,5,8] → „3–5, 8“; sehr löchrige Listen werden gekürzt. */
  function fmtRanges(list) {
    var nums = list.slice().sort(function (a, b) {
      return a - b;
    }).filter(function (n, i, all) {
      return !i || n !== all[i - 1];
    });
    var runs = [];
    nums.forEach(function (n) {
      var last = runs[runs.length - 1];
      if (last && n === last[1] + 1) last[1] = n;
      else runs.push([n, n]);
    });
    var shown = runs.length > 5 ? runs.slice(0, 4) : runs;
    var text = shown.map(function (r) {
      return r[0] === r[1] ? String(r[0]) : r[0] + '–' + r[1];
    }).join(', ');
    if (shown.length === runs.length) return text;
    var rest = runs.slice(shown.length).reduce(function (n, r) {
      return n + r[1] - r[0] + 1;
    }, 0);
    return text + ' und ' + rest + ' weitere';
  }

  /** Zeile unter dem Titel: „Film, 2024“, „Staffel 2, Folgen 3–12“, „Extras, Folge 1“. */
  function subText(it) {
    if (it.kind === 'movie') return it.year ? 'Film, ' + it.year : 'Film';
    if (it.kind !== 'series') return '';
    var parts = [];
    if (it.season != null) parts.push(it.season === 0 ? 'Extras' : 'Staffel ' + it.season);
    var eps = it.episodes || [];
    if (eps.length) parts.push((eps.length === 1 ? 'Folge ' : 'Folgen ') + fmtRanges(eps));
    return parts.join(', ') || 'Serie';
  }

  function posText(g) {
    if (g.first == null) return '–';
    return g.last > g.first ? g.first + '–' + g.last : String(g.first);
  }

  /* ---------- Modell der Ansicht (rein) ---------- */

  /** Noch nicht begonnen → „Als Nächstes“; alles andere (auch angehalten mit Fortschritt) → „Lädt gerade“. */
  function isQueued(it) {
    return it.status === 'waiting' || (it.status === 'paused' && it.position != null && !(it.progress > 0));
  }

  function canMerge(a, b) {
    return a.kind === 'series' && b.kind === 'series' && a.season != null && a.season === b.season && a.title === b.title &&
      a.year === b.year && a.mine === b.mine && a.status === b.status && a.episodes.length > 0 && b.episodes.length > 0;
  }

  function single(it) {
    return {
      ids: [it.id], kind: it.kind, title: it.title, year: it.year, season: it.season, episodes: (it.episodes || []).slice(), status: it.status,
      progress: it.progress, bytes: Number(it.bytes) || 0, secondsLeft: it.secondsLeft, startsAt: it.startsAt, first: it.position, last: it.position,
      poster: it.poster, mine: !!it.mine,
    };
  }

  /**
   * Fasst direkt aufeinanderfolgende wartende Folgen derselben Staffel zusammen und vergibt Schlüssel.
   * prev: { [Auftrags-ID]: Schlüssel } des letzten Laufs; eine Gruppe behält ihren Schlüssel, solange eine ihrer Folgen bleibt.
   */
  function groupItems(items, prev) {
    var groups = [];
    items.forEach(function (raw) {
      var it = single(raw);
      var g = groups[groups.length - 1];
      if (!g || !isQueued(raw) || !canMerge(g, it)) {
        it.queued = isQueued(raw);
        groups.push(it);
        return;
      }
      g.ids.push(raw.id);
      g.episodes = g.episodes.concat(it.episodes);
      g.bytes += it.bytes;
      if (it.last != null) g.last = it.last;
      if (!g.startsAt) g.startsAt = it.startsAt;
      if (!g.poster) g.poster = it.poster;
    });
    var used = {};
    var old = prev || {};
    groups.forEach(function (g) {
      for (var i = 0; i < g.ids.length && !g.key; i++) {
        var k = old[g.ids[i]];
        if (k && !used[k]) g.key = k;
      }
      if (g.key) used[g.key] = true;
    });
    groups.forEach(function (g) {
      if (g.key) return;
      var key = g.ids[0];
      while (used[key]) key += '+';
      g.key = key;
      used[key] = true;
    });
    return groups;
  }

  function keyMap(groups) {
    var map = {};
    groups.forEach(function (g) {
      g.ids.forEach(function (id) {
        map[id] = g.key;
      });
    });
    return map;
  }

  function hasNote(data, note) {
    return (data.notes || []).indexOf(note) >= 0;
  }

  /** Beginn einer wartenden Zeile. st: { now, paused, stale }. */
  function startText(g, st) {
    if (g.status === 'paused') return STATUS.paused;
    if (st.paused) return 'Beginnt nach der Pause';
    var past = g.startsAt && new Date(g.startsAt).getTime() < st.now;
    var when = st.stale && past ? '' : fmtWhen(g.startsAt, st.now);
    return when ? 'Beginn ' + when : 'Beginn noch unklar';
  }

  function leftText(g) {
    if (g.status !== 'downloading') return '';
    var left = fmtLeft(g.secondsLeft);
    return left ? 'noch ' + left : 'Restzeit noch unklar';
  }

  /** Hängender Import: Fehlende Folgen kann es nur bei mehreren Folgen geben (leere Liste = mehrere Staffeln). */
  function statusText(g) {
    if (g.status === 'review' && g.kind === 'series' && g.episodes.length !== 1) return REVIEW_PACK;
    return STATUS[g.status] || STATUS.waiting;
  }

  function wishText(g, st) {
    if (g.queued) return [g.first == null ? '' : 'Platz ' + posText(g), startText(g, st)].filter(Boolean).join(' · ');
    var parts = [statusText(g)];
    if (g.status === 'downloading' || g.status === 'paused') parts.push(percent(g.progress) + NBSP + '%');
    if (g.status === 'downloading') parts.push(leftText(g));
    return parts.join(' · ');
  }

  /** Kachel „Fertig um“ → { label, value, sub }. */
  function finishTile(totals, st) {
    if (totals.paused) return { label: 'Fertig um', value: '–', sub: 'erst nach der Pause' };
    var past = totals.finishAt && new Date(totals.finishAt).getTime() < st.now;
    var m = st.stale && past ? null : moment(totals.finishAt, st.now);
    if (!m) return { label: 'Fertig um', value: '–', sub: 'Zeit noch unklar' };
    if (m.soon) return { label: 'Fertig', value: 'gleich', sub: 'geschätzt' };
    if (m.date) return { label: 'Fertig am', value: m.short, sub: 'geschätzt' };
    return { label: 'Fertig um', value: m.clock, sub: m.day + ', geschätzt' };
  }

  function speedTile(totals, st) {
    if (totals.paused) return { value: 'Pausiert', sub: 'geht später weiter' };
    if (st.stale) return { value: '–', sub: 'gerade unbekannt' };
    return { value: fmtSpeed(totals.bytesPerSecond), sub: 'im Moment' };
  }

  /** Kachel „Lädt gerade“: nur, was wirklich lädt; der Rest dieses Abschnitts steht darunter. → { value, sub } */
  function activeTile(groups) {
    var n = 0;
    var held = 0;
    var busy = 0;
    groups.forEach(function (g) {
      if (g.queued) return;
      if (g.status === 'downloading') n++;
      else if (g.status === 'paused') held++;
      else busy++;
    });
    var sub = [];
    if (held) sub.push(held + ' angehalten');
    if (busy) sub.push(busy + ' in Bearbeitung');
    return { value: P.fmtInt(n), sub: sub.join(', ') };
  }

  /** Längste schon richtig geordnete Teilfolge; `keep` (Index in seq oder -1) gehört immer dazu. → { [Index]: true } */
  function stayPut(seq, keep) {
    var best = [];
    var from = [];
    var end = -1;
    seq.forEach(function (v, i) {
      if (keep >= 0 && i !== keep && (i < keep) !== (v < seq[keep])) return;
      best[i] = 1;
      from[i] = -1;
      for (var j = 0; j < i; j++) {
        if (best[j] && seq[j] < v && best[j] + 1 > best[i]) {
          best[i] = best[j] + 1;
          from[i] = j;
        }
      }
      if (end < 0 || best[i] > best[end]) end = i;
    });
    /* Der festgehaltene Eintrag liegt durch den Filter oben auf jeder längsten Folge. */
    var out = {};
    for (var k = end; k >= 0; k = from[k]) out[k] = true;
    return out;
  }

  /** Kurze Ansage für Vorleseprogramme oder ''. prev/next: Einträge (items) zweier Stände. */
  function changeText(prev, next) {
    var before = {};
    var now = {};
    prev.forEach(function (it) {
      before[it.id] = it;
    });
    next.forEach(function (it) {
      now[it.id] = it;
    });
    /* Gar keine bekannte ID mehr: der Dienst wurde neu gestartet, nicht die ganze Liste ausgetauscht. */
    if (prev.length && next.length && !prev.some(function (it) { return now[it.id]; })) return '';
    var titles = function (list) {
      return list.map(function (it) {
        return it.title;
      }).filter(function (t, i, all) {
        return all.indexOf(t) === i;
      });
    };
    var done = titles(prev.filter(function (it) {
      return !now[it.id] && it.kind !== 'other' && (it.status === 'importing' || it.status === 'unpacking' || (it.status === 'downloading' && it.progress >= 90));
    }));
    var added = titles(next.filter(function (it) {
      return !before[it.id] && it.kind !== 'other';
    }));
    var say = function (list) {
      return list[0] + (list.length > 1 ? ' und ' + (list.length - 1) + (list.length === 2 ? ' weiterer Titel' : ' weitere Titel') : '');
    };
    var out = [];
    if (done.length) out.push('Fertig: ' + say(done) + '.');
    if (added.length) out.push('Neu in der Liste: ' + say(added) + '.');
    return out.join(' ');
  }

  /* ---------- Requests ---------- */

  /** fetch mit Zeitgrenze (Abbruch nur, wo der Browser ihn kennt). read(res) → Promise. */
  function timedFetch(url, ms, read) {
    var ctl = window.AbortController ? new window.AbortController() : null;
    var init = P.jfInit(P.state.token);
    if (ctl) init.signal = ctl.signal;
    return new Promise(function (resolve, reject) {
      var timer = window.setTimeout(function () {
        reject(P.fail('unreachable'));
        if (ctl) ctl.abort();
      }, ms);
      read(url, init).then(
        function (r) {
          window.clearTimeout(timer);
          resolve(r);
        },
        function () {
          window.clearTimeout(timer);
          reject(P.fail('unreachable'));
        }
      );
    });
  }

  /** → Promise<Antwort>; Fehler mit .code 'unauthorized' | 'unreachable'. */
  function loadQueue() {
    return timedFetch(API_QUEUE, TIMEOUT_MS, P.requestJson).then(function (res) {
      if (res.status === 401) throw P.fail('unauthorized');
      if (res.ok && res.json && res.json.totals && Array.isArray(res.json.items)) return res.json;
      throw P.fail('unreachable');
    });
  }

  /* ---------- Poster: fetch mit Auth-Header → Blob-URL, je ID ein Request ---------- */

  var posters = {};
  var posterRun = 0;
  var posterBusy = 0;

  function revoke(e) {
    if (!e.url) return;
    try {
      URL.revokeObjectURL(e.url);
    } catch (err) {
      /* ignorieren */
    }
    e.url = null;
  }

  function dropPosters() {
    Object.keys(posters).forEach(function (id) {
      revoke(posters[id]);
    });
    posters = {};
    posterBusy = 0;
    posterRun++;
  }

  function pumpPosters() {
    Object.keys(posters).forEach(function (id) {
      var e = posters[id];
      if (e.failedAt && Date.now() - e.failedAt >= POSTER_RETRY_MS) e.failedAt = 0;
      if (posterBusy >= POSTER_PARALLEL || e.url || e.loading || e.failedAt) return;
      var run = posterRun;
      e.loading = true;
      posterBusy++;
      timedFetch(API_POSTER + encodeURIComponent(id), POSTER_TIMEOUT_MS, function (url, init) {
        return window.fetch(url, init).then(function (res) {
          return res.ok ? res.blob() : null;
        });
      }).then(null, function () {
        return null;
      }).then(function (blob) {
        if (run !== posterRun) return;
        posterBusy--;
        e.loading = false;
        if (posters[id] === e) {
          if (blob) e.url = URL.createObjectURL(blob);
          else e.failedAt = Date.now();
          paintPosters();
        }
        pumpPosters();
      });
    });
  }

  function showLetter(b) {
    b.url = null;
    P.clear(b.box);
    b.box.textContent = (b.title || '?').charAt(0).toUpperCase();
  }

  function paintPosters() {
    if (!V) return;
    V.boxes.forEach(function (b) {
      var e = b.id && posters[b.id];
      if (!e || !e.url || b.url === e.url) return;
      var img = document.createElement('img');
      img.alt = '';
      img.onerror = function () {
        revoke(e);
        e.failedAt = Date.now();
        showLetter(b);
      };
      img.src = e.url;
      P.clear(b.box);
      b.box.appendChild(img);
      b.url = e.url;
    });
  }

  /** Nicht mehr gezeigte Poster freigeben, neue anfordern. */
  function syncPosters() {
    var want = {};
    V.boxes.forEach(function (b) {
      if (b.id) want[b.id] = true;
    });
    Object.keys(posters).forEach(function (id) {
      if (want[id]) return;
      revoke(posters[id]);
      delete posters[id];
    });
    Object.keys(want).forEach(function (id) {
      if (!posters[id]) posters[id] = { url: null, loading: false, failedAt: 0 };
    });
    paintPosters();
    pumpPosters();
  }

  /* ---------- DOM: nur Geändertes anfassen ---------- */

  function setText(n, text) {
    if (n.textContent !== text) n.textContent = text;
  }

  function setAttr(n, name, value) {
    if (n.getAttribute(name) !== value) n.setAttribute(name, value);
  }

  function setClass(n, cls) {
    if (n.className !== cls) n.className = cls;
  }

  function setHidden(n, on) {
    if (n.hidden !== on) n.hidden = on;
  }

  function softFocus(n) {
    if (!n) return;
    if (!n.hasAttribute('tabindex') && n.tagName !== 'BUTTON') n.setAttribute('tabindex', '-1');
    n.focus({ preventScroll: true });
  }

  /**
   * Liste mit wiederverwendeten Zeilen. make() → { li, update(g, st) }.
   * o: { cls, limit, make, heading }
   */
  function makeList(o) {
    var ul = el('ul', o.cls);
    var more = el('button', 'btn ghost q-more');
    var list = { ul: ul, more: more, rows: {}, limit: o.limit, groups: [], st: null };
    more.type = 'button';
    more.hidden = true;

    list.update = function (groups, st) {
      list.groups = groups;
      list.st = st;
      var shown = groups.slice(0, list.limit);
      var wanted = {};
      shown.forEach(function (g, i) {
        wanted[g.key] = i;
      });
      var focus = document.activeElement;
      var lostAt = -1;
      Object.keys(list.rows).forEach(function (key) {
        if (key in wanted) return;
        var li = list.rows[key].li;
        if (li.contains(focus)) lostAt = Array.prototype.indexOf.call(ul.children, li);
        ul.removeChild(li);
        delete list.rows[key];
      });
      /* Reihenfolge: möglichst wenige Zeilen bewegen, die mit dem Fokus nie. */
      var current = Array.prototype.slice.call(ul.children);
      var keep = -1;
      var seq = current.map(function (li, i) {
        if (li.contains(focus)) keep = i;
        return wanted[li.lfxKey];
      });
      var stay = stayPut(seq, keep);
      var fixed = {};
      current.forEach(function (li, i) {
        if (stay[i]) fixed[li.lfxKey] = true;
      });
      var next = null;
      for (var i = shown.length - 1; i >= 0; i--) {
        var g = shown[i];
        var row = list.rows[g.key];
        if (!row) {
          row = list.rows[g.key] = o.make();
          row.li.lfxKey = g.key;
        }
        row.update(g, st);
        if (!fixed[g.key]) ul.insertBefore(row.li, next);
        next = row.li;
      }
      var rest = groups.length - shown.length;
      if (rest > 0) setText(more, 'Mehr anzeigen (' + rest + (rest === 1 ? ' weiterer)' : ' weitere)'));
      var lostMore = rest <= 0 && focus === more;
      setHidden(more, rest <= 0);
      if (lostAt >= 0 || lostMore) softFocus(ul.children[lostMore ? ul.children.length - 1 : Math.min(lostAt, ul.children.length - 1)] || o.heading);
    };

    more.addEventListener('click', function () {
      var from = list.limit;
      list.limit += Math.max(PAGE_ROWS, from);
      list.update(list.groups, list.st);
      if (V) V.collectBoxes();
      softFocus(ul.children[from]);
    });
    return list;
  }

  function badge() {
    return el('span', 'q-badge', 'Von dir');
  }

  function posterBox(g, b) {
    if (b.title !== g.title) {
      b.title = g.title;
      showLetter(b);
    }
    b.id = g.poster;
  }

  /** Titelzeile mit Abzeichen; das Abzeichen bleibt im DOM und wird nur ein-/ausgeblendet. */
  function nameLine() {
    var line = el('div', 'q-line');
    var name = el('span', 'q-name');
    var mark = badge();
    line.appendChild(name);
    line.appendChild(document.createTextNode(' '));
    line.appendChild(mark);
    return {
      node: line,
      set: function (g) {
        setText(name, g.title);
        setHidden(mark, !g.mine);
      },
    };
  }

  function makeActive() {
    var li = el('li', 'q-card');
    var b = { box: el('div', 'poster q-poster'), id: null, url: null, title: null };
    b.box.setAttribute('aria-hidden', 'true');
    var body = el('div', 'q-body');
    var line = nameLine();
    var sub = el('div', 'q-sub');
    var status = el('span', 'q-status');
    var statusRow = el('div', 'q-statusrow');
    statusRow.appendChild(status);
    var bar = el('div', 'q-bar');
    var track = el('div', 'track');
    var fill = el('div', 'fill');
    track.setAttribute('role', 'progressbar');
    track.setAttribute('aria-valuemin', '0');
    track.setAttribute('aria-valuemax', '100');
    track.appendChild(fill);
    var pct = el('span', 'q-pct');
    pct.setAttribute('aria-hidden', 'true');
    bar.appendChild(track);
    bar.appendChild(pct);
    var facts = el('div', 'q-facts');
    var left = el('span', 'q-left');
    var size = el('span', 'q-size');
    facts.appendChild(left);
    facts.appendChild(size);
    [line.node, sub, statusRow, bar, facts].forEach(function (n) {
      body.appendChild(n);
    });
    li.appendChild(b.box);
    li.appendChild(body);
    var width = '';
    return {
      li: li,
      poster: b,
      update: function (g) {
        setClass(li, 'q-card is-' + g.status);
        posterBox(g, b);
        line.set(g);
        setText(sub, subText(g));
        setHidden(sub, !sub.textContent);
        setText(status, statusText(g));
        var p = percent(g.progress);
        setAttr(track, 'aria-label', 'Fortschritt: ' + g.title);
        setAttr(track, 'aria-valuenow', String(p));
        setAttr(track, 'aria-valuetext', p + ' Prozent');
        if (width !== p + '%') {
          width = p + '%';
          fill.style.width = width;
        }
        setText(pct, p + NBSP + '%');
        setHidden(bar, g.status === 'failed');
        setText(left, leftText(g));
        setHidden(left, !left.textContent);
        setText(size, fmtSize(g.bytes));
      },
    };
  }

  function makeNext() {
    var li = el('li', 'q-row');
    var pos = el('div', 'q-pos');
    var posWord = el('span', 'q-sr', 'Platz ');
    var posNum = el('span');
    pos.appendChild(posWord);
    pos.appendChild(posNum);
    var body = el('div', 'q-rowbody');
    var main = el('div', 'q-rowmain');
    var line = nameLine();
    var sub = el('div', 'q-sub');
    main.appendChild(line.node);
    main.appendChild(sub);
    var side = el('div', 'q-side');
    var size = el('span', 'q-size');
    var start = el('span', 'q-start');
    side.appendChild(size);
    side.appendChild(start);
    body.appendChild(main);
    body.appendChild(side);
    li.appendChild(pos);
    li.appendChild(body);
    return {
      li: li,
      update: function (g, st) {
        setText(posNum, posText(g));
        setClass(pos, g.last > g.first ? 'q-pos is-span' : 'q-pos');
        line.set(g);
        setText(sub, subText(g));
        setHidden(sub, !sub.textContent);
        setText(size, fmtSize(g.bytes));
        setText(start, startText(g, st));
      },
    };
  }

  function makeWish() {
    var li = el('li', 'q-wish');
    var b = { box: el('div', 'poster q-poster'), id: null, url: null, title: null };
    b.box.setAttribute('aria-hidden', 'true');
    var body = el('div', 'q-body');
    var name = el('div', 'q-name');
    var sub = el('div', 'q-sub');
    var state = el('div', 'q-state');
    body.appendChild(name);
    body.appendChild(sub);
    body.appendChild(state);
    li.appendChild(b.box);
    li.appendChild(body);
    return {
      li: li,
      poster: b,
      update: function (g, st) {
        setClass(li, 'q-wish is-' + g.status);
        posterBox(g, b);
        setText(name, g.title);
        setText(sub, subText(g));
        setHidden(sub, !sub.textContent);
        setText(state, wishText(g, st));
      },
    };
  }

  /* ---------- Ansicht ---------- */

  var V = null;

  function tile(label) {
    var node = el('div', 'kpi');
    var v = el('div', 'kpi-v', '–');
    var l = el('div', 'kpi-l', label);
    var s = el('div', 'kpi-s', NBSP);
    node.appendChild(v);
    node.appendChild(l);
    node.appendChild(s);
    return {
      node: node,
      set: function (value, sub, lab) {
        setText(v, value);
        setText(s, sub || NBSP);
        if (lab) setText(l, lab);
      },
    };
  }

  function section(cls, title, o) {
    var node = el('section', 'q-sec ' + cls);
    var h = el('h2', null, title);
    h.id = 'lfx-' + cls;
    node.setAttribute('aria-labelledby', h.id);
    o.heading = h;
    var list = makeList(o);
    var wrap = el('div', o.wrap || 'q-wrap');
    wrap.appendChild(list.ul);
    node.appendChild(h);
    node.appendChild(wrap);
    node.appendChild(list.more);
    list.node = node;
    return list;
  }

  function emptyBox() {
    var box = el('div', 'q-empty');
    var svg = P.svgEl('svg', { viewBox: '0 0 48 48', width: 48, height: 48, 'aria-hidden': 'true', focusable: 'false' });
    svg.appendChild(P.svgEl('path', { d: 'M24 8v22M14 21l10 10 10-10M9 40h30' }));
    var h = el('h2');
    var p = el('p');
    box.appendChild(svg);
    box.appendChild(h);
    box.appendChild(p);
    return { node: box, head: h, text: p };
  }

  function buildView() {
    var root = el('div', 'q-page');
    root.appendChild(el('h1', null, 'Downloads'));
    var notice = el('p', 'notice q-notice');
    notice.hidden = true;
    root.appendChild(notice);
    var live = el('p', 'q-sr');
    live.setAttribute('aria-live', 'polite');
    root.appendChild(live);

    var tiles = el('div', 'row q-tiles');
    var t = { active: tile('Lädt gerade'), waiting: tile('In der Schlange'), speed: tile('Geschwindigkeit'), finish: tile('Fertig um') };
    ['active', 'waiting', 'speed', 'finish'].forEach(function (k) {
      tiles.appendChild(t[k].node);
    });
    root.appendChild(tiles);

    var narrow = window.innerWidth < 700;
    var wishes = section('q-wishes', 'Deine Wünsche', { cls: 'q-list q-grid', limit: narrow ? 3 : 6, make: makeWish });
    var active = section('q-active', 'Lädt gerade', { cls: 'q-list q-grid', limit: PAGE_ROWS, make: makeActive });
    var next = section('q-next', 'Als Nächstes', { cls: 'q-list', wrap: 'panel q-panel', limit: PAGE_ROWS, make: makeNext });
    [wishes, active, next].forEach(function (s) {
      root.appendChild(s.node);
    });
    var empty = emptyBox();
    root.appendChild(empty.node);

    var actions = el('div', 'actions');
    var out = el('button', 'btn ghost', 'Abmelden');
    out.type = 'button';
    out.addEventListener('click', P.logout);
    actions.appendChild(out);
    root.appendChild(actions);
    var foot = el('p', 'foot');
    root.appendChild(foot);

    return {
      root: root, notice: notice, live: live, tiles: tiles, t: t, wishes: wishes, active: active, next: next, empty: empty, foot: foot,
      boxes: [], keys: {}, items: null, sayAt: 0, sayText: '',
      collectBoxes: function () {
        var self = this;
        self.boxes = [];
        [wishes, active].forEach(function (s) {
          Object.keys(s.rows).forEach(function (k) {
            self.boxes.push(s.rows[k].poster);
          });
        });
        syncPosters();
      },
    };
  }

  function noticeText(data, st) {
    if (!st.stale) return '';
    var stand = fmtStand(data.updatedAt, st.now);
    if (!stand) return 'Der aktuelle Stand ist gerade nicht abrufbar. Er erscheint hier, sobald er wieder da ist.';
    return 'Die Liste lässt sich gerade nicht aktualisieren und kann veraltet sein. Stand: ' + stand;
  }

  function footText(data) {
    var out = ['Alle Zeiten sind Schätzungen und können sich ändern.'];
    if (hasNote(data, 'titles-stale')) out.push('Neue Titel erscheinen im Moment etwas später.');
    if (hasNote(data, 'mine-unavailable')) out.push('Welche Titel von dir sind, lässt sich gerade nicht anzeigen.');
    out.push('Die Seite aktualisiert sich von selbst.');
    return out.join(' ');
  }

  function gridClass(n) {
    return 'q-list q-grid ' + (n === 1 ? 'n1' : n === 2 || n === 4 ? 'n2' : 'n3');
  }

  function announce(items, stale) {
    if (V.items && !stale) {
      var text = changeText(V.items, items);
      if (text) V.sayText = text;
    }
    if (!stale) V.items = items;
    if (!V.sayText || Date.now() - V.sayAt < SAY_MS) return;
    V.live.textContent = V.sayText;
    V.sayText = '';
    V.sayAt = Date.now();
  }

  /** Erste sichtbare Zeile als Anker: Ändert sich darüber die Höhe, bleibt das Gelesene an seinem Platz. */
  function scrollAnchor() {
    if (!(window.pageYOffset > 0)) return null;
    var focus = document.activeElement;
    var rows = V.root.querySelectorAll('.q-list > li, .q-sec > h2, .q-more');
    var first = null;
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i].getBoundingClientRect();
      if (r.height > 0 && r.top >= 0 && r.top < window.innerHeight) {
        if (rows[i].contains(focus)) return { node: rows[i], top: r.top };
        if (!first) first = { node: rows[i], top: r.top };
      }
    }
    return first;
  }

  /** Neuen Stand zeigen. offline: der Stand ist der letzte, die Seite erreicht den Dienst gerade nicht. */
  function update(data, offline) {
    var stale = !!offline || hasNote(data, 'downloads-stale');
    var st = { now: Date.now(), paused: !!data.totals.paused, stale: stale };
    var groups = groupItems(data.items, V.keys);
    V.keys = keyMap(groups);
    var queued = groups.filter(function (g) {
      return g.queued;
    });
    var active = groups.filter(function (g) {
      return !g.queued;
    });
    var mine = groups.filter(function (g) {
      return g.mine;
    });
    var none = !groups.length;
    var anchor = scrollAnchor();
    var hadFocus = V.root.contains(document.activeElement);

    setText(V.notice, noticeText(data, st));
    setHidden(V.notice, !stale);

    var tot = data.totals;
    var speed = speedTile(tot, st);
    var fin = finishTile(tot, st);
    var act = activeTile(groups);
    V.t.active.set(act.value, act.sub);
    V.t.waiting.set(P.fmtInt(tot.waiting), tot.bytesLeft > 0 ? 'insgesamt noch ' + P.fmtBytes(tot.bytesLeft) : '');
    V.t.speed.set(speed.value, speed.sub);
    V.t.finish.set(fin.value, fin.sub, fin.label);
    setHidden(V.tiles, none);

    setHidden(V.wishes.node, !mine.length);
    setHidden(V.active.node, !active.length);
    setHidden(V.next.node, !queued.length);
    setClass(V.wishes.ul, gridClass(Math.min(mine.length, V.wishes.limit)));
    setClass(V.active.ul, gridClass(active.length === 1 ? 1 : 2));
    V.wishes.update(mine, st);
    V.active.update(active, st);
    V.next.update(queued, st);

    setHidden(V.empty.node, !none);
    var never = stale && !data.updatedAt;
    setText(V.empty.head, never ? 'Noch keine Liste da' : stale ? 'Zuletzt wurde nichts geladen' : 'Gerade wird nichts geladen');
    setText(V.empty.text, never ? 'Schau in ein paar Minuten noch einmal vorbei.' : 'Sobald ein neuer Film oder eine neue Folge dazukommt, siehst du es hier.');
    setText(V.foot, footText(data));
    /* Der Abschnitt mit dem Fokus ist ganz weg: zur Seitenüberschrift statt ins Leere. */
    var focus = document.activeElement;
    if (hadFocus && (!V.root.contains(focus) || focus.closest('[hidden]'))) softFocus(V.root.querySelector('h1'));
    V.collectBoxes();
    announce(data.items, stale);

    if (anchor && document.body.contains(anchor.node)) {
      var d = anchor.node.getBoundingClientRect().top - anchor.top;
      if (Math.abs(d) >= 1) window.scrollBy(0, d);
    }
  }

  /* ---------- Ablauf: eine Abfrage zurzeit, die nächste 10 s nach der letzten Antwort, nur im sichtbaren Tab ---------- */

  var R = { run: 0, on: false, busy: false, timer: 0, slow: null, data: null };

  function stop() {
    R.run++;
    R.on = false;
    R.busy = false;
    window.clearTimeout(R.timer);
    window.clearTimeout(R.slow);
    dropPosters();
    V = null;
    R.data = null;
  }

  function schedule() {
    window.clearTimeout(R.timer);
    if (!document.hidden) R.timer = window.setTimeout(poll, REFRESH_MS);
  }

  function relogin() {
    if (P.renewAuth()) {
      poll();
      return;
    }
    P.showLogin('Bitte melde dich erneut an.');
  }

  function firstDone(data) {
    var view = buildView();
    P.setView(view.root); // ruft beforeView → stop()
    V = view;
    R.on = true;
    R.data = data;
    update(data, false);
    schedule();
  }

  function poll() {
    if (!R.on || R.busy || document.hidden) return;
    window.clearTimeout(R.timer);
    var run = R.run;
    R.busy = true;
    loadQueue().then(
      function (data) {
        if (run !== R.run) return;
        R.busy = false;
        if (!V) {
          firstDone(data);
          return;
        }
        R.data = data;
        update(data, false);
        schedule();
      },
      function (err) {
        if (run !== R.run) return;
        R.busy = false;
        if (err.code === 'unauthorized') relogin();
        else if (!V) P.showMessage('Die Downloads lassen sich gerade nicht laden. Versuch es gleich noch einmal.', load);
        else {
          update(R.data, true);
          schedule();
        }
      }
    );
  }

  function load() {
    P.applyTheme(P.resolveTheme());
    var ui = P.showLoading('Downloads werden geladen …');
    R.on = true;
    R.slow = window.setTimeout(function () {
      ui.hint('Es dauert gerade etwas länger. Bitte kurz warten.');
    }, 3500);
    poll();
  }

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) window.clearTimeout(R.timer);
    else poll();
  });

  P.setup({
    title: 'Downloads',
    client: 'LenzFlix Downloads',
    loginText: 'Melde dich mit deinem Jellyfin-Konto an. Danach siehst du, was gerade geladen wird und was als Nächstes kommt.',
    onReady: load,
    beforeView: stop,
  });

  window.LfxQueue = {
    fmtLeft: fmtLeft,
    fmtWhen: fmtWhen,
    fmtStand: fmtStand,
    fmtSpeed: fmtSpeed,
    fmtRanges: fmtRanges,
    percent: percent,
    subText: subText,
    startText: startText,
    wishText: wishText,
    finishTile: finishTile,
    activeTile: activeTile,
    groupItems: groupItems,
    keyMap: keyMap,
    stayPut: stayPut,
    changeText: changeText,
    load: load,
    stop: stop,
  };

  if (!window.__LFX_QUEUE_TEST__ && document.getElementById('lfx-app')) P.start();
})();

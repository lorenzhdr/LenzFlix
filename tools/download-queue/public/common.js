/* LENZFLIX · gemeinsames Seitenmodul (window.LfxPage) für „Meine Statistik“ und „Downloads“. Vor app.js laden.
   Einzige Quelle: charts-worker/public/lenzflix-stats/; npm run build kopiert die Datei nach tools/download-queue/public/ (dort nicht ändern).
   Klassisches Script (ES2016, kein async/await, kein ?. / ??) für Chromium 53 (webOS 4).
   Sicherheit: Daten nur per textContent; Passwort wird nie gespeichert/geloggt; Token nur in localStorage und Headern; kein console-Logging. */
(function () {
  'use strict';

  /* Eine Anmeldung für beide Seiten: die Schlüsselnamen sind historisch und bleiben. */
  var KEY_AUTH = 'lfx-stats-auth';
  var KEY_DEVICE = 'lfx-stats-device';
  var KEY_IGNORE = 'lfx-stats-ignore-web';
  var SVGNS = 'http://www.w3.org/2000/svg';
  var MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
  var MONTHS_SHORT = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];

  /* Seitenspezifisches, siehe setup(). Vor setup() gelten diese neutralen Werte. */
  var cfg = { title: '', client: 'LenzFlix', loginText: '', onReady: null, beforeView: null };

  /* Anmeldung; die Seite darf eigene Felder ergänzen (die Statistik: range, items, stats). */
  var S = { token: null, userId: null, own: false };

  /**
   * Seite einrichten (einmal, vor start()). o: { title, client, loginText, onReady, beforeView }.
   * onReady(): nach erfolgreicher Anmeldung. beforeView(node): vor jedem Ansichtswechsel, node = neue Ansicht.
   */
  function setup(o) {
    Object.keys(o || {}).forEach(function (k) {
      cfg[k] = o[k];
    });
  }

  function ready() {
    if (cfg.onReady) cfg.onReady();
  }

  /* ---------- reine Helfer ---------- */

  function pad2(n) {
    return (n < 10 ? '0' : '') + n;
  }

  function fmtInt(n) {
    var v = Number(n) || 0;
    try {
      return v.toLocaleString('de-DE');
    } catch (e) {
      return String(v);
    }
  }

  /** Dezimalzahl mit deutschem Komma, höchstens `digits` Nachkommastellen. */
  function fmtDec(n, digits) {
    var v = Number(n) || 0;
    try {
      return v.toLocaleString('de-DE', { minimumFractionDigits: 0, maximumFractionDigits: digits });
    } catch (e) {
      var p = Math.pow(10, digits);
      return String(Math.round(v * p) / p).replace('.', ',');
    }
  }

  /** Datenmenge dezimal: unter 1 GB in MB, ab 1000 GB in TB, sonst GB (unter 10 GB mit einer Nachkommastelle). */
  function fmtBytes(b) {
    var v = Number(b) || 0;
    if (v <= 0) return '0 MB';
    var mb = Math.round(v / 1e6);
    if (mb < 1) return '< 1 MB';
    if (mb < 1000) return fmtInt(mb) + ' MB';
    if (v >= 1e12) return fmtDec(v / 1e12, 1) + ' TB';
    var g = v / 1e9;
    return fmtDec(g, g < 10 ? 1 : 0) + ' GB';
  }

  /** ISO-Zeitstempel → lokales "10. November 2026, 18:00". */
  function fmtDateTime(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return d.getDate() + '. ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear() + ', ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function normId(id) {
    return String(id || '').replace(/-/g, '').toLowerCase();
  }

  /** Gleicher Auswahlalgorithmus wie src/js/core/api.js (readStoredServer). */
  function pickServer(raw) {
    try {
      var data = typeof raw === 'string' ? JSON.parse(raw || 'null') : raw;
      var servers = (data && data.Servers) || [];
      var found = null;
      for (var i = 0; i < servers.length; i++) {
        if (servers[i] && servers[i].AccessToken && servers[i].UserId) {
          found = servers[i];
          break;
        }
      }
      return found || servers[0] || null;
    } catch (e) {
      return null;
    }
  }

  /** → { token, userId } oder null, wenn kein Token vorhanden ist. */
  function pickCredentials(raw) {
    var s = pickServer(raw);
    if (!s || !s.AccessToken) return null;
    return { token: String(s.AccessToken), userId: s.UserId ? String(s.UserId) : null };
  }

  function stripQuotes(v) {
    return String(v == null ? '' : v).replace(/["\\\r\n]/g, '');
  }

  /** Mit token: `MediaBrowser Token="…"`; sonst Login-Header mit eigener Client-/Geräte-ID. */
  function buildAuthHeader(o) {
    var opt = o || {};
    if (opt.token) return 'MediaBrowser Token="' + stripQuotes(opt.token) + '"';
    return (
      'MediaBrowser Client="' + stripQuotes(cfg.client) + '", Device="' + encodeURIComponent(opt.device || 'Browser') +
      '", DeviceId="' + stripQuotes(opt.deviceId) + '", Version="' + stripQuotes(opt.version || '1.0.0') + '"'
    );
  }

  /** Nicht umkehrbarer Kurzwert, damit der Token nicht ein zweites Mal gespeichert wird. */
  function hashToken(t) {
    var h = 5381;
    var s = String(t || '');
    for (var i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
    return 'h' + h.toString(36);
  }

  /* ---------- Design (flix | plus | prime | retro) ---------- */

  var THEME_IDS = ['flix', 'plus', 'prime', 'retro'];
  var KEY_THEME_USER = 'lfx.theme.';
  var KEY_THEME_LAST = 'lfx.theme.last';
  /* logo/shareLogo: Dateien neben app.js; ratio = Breite/Höhe der Share-Wortmarke; hdr = Größe im Seitenkopf */
  var THEME_INFO = {
    flix: { name: 'LENZFLIX', logo: 'lenzflix.svg', shareLogo: '', ratio: 0, hdrW: 98, hdrH: 28, color: '#141414', filePrefix: 'lenzflix' },
    plus: { name: 'LENZ+', logo: 'lenzplus.svg', shareLogo: 'lenzplus-large.svg', ratio: 372.16 / 130.62, hdrW: 90, hdrH: 28, color: '#10131f', filePrefix: 'lenzplus' },
    prime: { name: 'LENZPRIME', logo: 'lenzprime.svg', shareLogo: 'lenzprime.svg', ratio: 475.3 / 155.6, hdrW: 85, hdrH: 28, color: '#00050d', filePrefix: 'lenzprime' },
    retro: { name: 'LENZ//84', logo: 'lenz84.svg', shareLogo: 'lenz84.svg', ratio: 258 / 69, hdrW: 105, hdrH: 28, color: '#ffb000', filePrefix: 'lenz84' },
  };
  var currentTheme = 'flix';

  function themeId() {
    return currentTheme;
  }

  function validTheme(x) {
    return THEME_IDS.indexOf(x) >= 0 ? x : null;
  }

  /** ?theme= aus einem Query-String (nur Whitelist), sonst null. */
  function queryTheme(search) {
    var m = /[?&]theme=([^&#]*)/.exec(String(search || ''));
    return m ? validTheme(m[1]) : null;
  }

  /** Benutzer-ID für die Design-Wahl: eigene Anmeldung der Seite, sonst die der Jellyfin-Web-Sitzung. */
  function knownUserId() {
    if (S.userId) return S.userId;
    var own = readOwnAuth();
    if (own && own.userId) return own.userId;
    try {
      var cred = pickCredentials(window.localStorage.getItem('jellyfin_credentials'));
      return cred && cred.userId ? cred.userId : null;
    } catch (e) {
      return null;
    }
  }

  /** Vorrang: ?theme= → lfx.theme.<userId> → lfx.theme.last → 'flix'. o: { search, storage, userId } (für Tests). */
  function resolveTheme(o) {
    var opt = o || {};
    var search = opt.search != null ? opt.search : (window.location && window.location.search) || '';
    var q = queryTheme(search);
    if (q) return q;
    try {
      var store = opt.storage || window.localStorage;
      var uid = opt.userId !== undefined ? opt.userId : knownUserId();
      if (uid) {
        var u = validTheme(store.getItem(KEY_THEME_USER + uid));
        if (u) return u;
      }
      var l = validTheme(store.getItem(KEY_THEME_LAST));
      if (l) return l;
    } catch (e) {
      /* ohne Speicher: Standarddesign */
    }
    return 'flix';
  }

  /** Setzt body-Klasse, Titel, Zurück-Link, theme-color und Wortmarke. Inline-Skripte verbietet die CSP, daher hier. */
  function applyTheme(id) {
    var t = validTheme(id) || 'flix';
    var info = THEME_INFO[t];
    currentTheme = t;
    document.body.className = 'theme-' + t;
    document.title = (cfg.title ? cfg.title + ' · ' : '') + info.name;
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', info.color);
    var brand = document.querySelector('.brand');
    if (brand) brand.setAttribute('aria-label', info.name);
    var img = document.querySelector('.brand img');
    if (img) {
      img.setAttribute('src', info.logo);
      img.setAttribute('alt', info.name);
      img.setAttribute('width', String(info.hdrW));
      img.setAttribute('height', String(info.hdrH));
    }
    var back = document.querySelector('.back');
    if (back) {
      back.textContent = 'Zurück zu ' + info.name;
      back.setAttribute('href', '/web/');
    }
    return t;
  }

  /* ---------- Requests (Token nur im Header) ---------- */

  function buildLoginRequest(username, password, device, deviceId) {
    return {
      url: '/Users/AuthenticateByName',
      init: {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: buildAuthHeader({ device: device, deviceId: deviceId, version: '1.0.0' }),
        },
        body: JSON.stringify({ Username: username, Pw: password }),
        credentials: 'omit',
      },
    };
  }

  function safeParse(text) {
    try {
      return JSON.parse(text);
    } catch (e) {
      return null;
    }
  }

  function requestJson(url, init) {
    return window.fetch(url, init).then(function (res) {
      return res.text().then(function (text) {
        return { status: res.status, ok: res.ok, json: safeParse(text) };
      });
    });
  }

  function jfInit(token) {
    return { method: 'GET', headers: { Authorization: buildAuthHeader({ token: token }) }, credentials: 'omit' };
  }

  function fail(code) {
    var e = new Error(code);
    e.code = code;
    return e;
  }

  /* ---------- DOM-Helfer (nur textContent) ---------- */

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function svgEl(tag, attrs, text) {
    var n = document.createElementNS(SVGNS, tag);
    Object.keys(attrs || {}).forEach(function (k) {
      n.setAttribute(k, String(attrs[k]));
    });
    if (text != null) n.textContent = text;
    return n;
  }

  function clear(n) {
    while (n.firstChild) n.removeChild(n.firstChild);
  }

  /* ---------- Ansichten ---------- */

  var root = null;

  /** Ersetzt die Ansicht in #lfx-app; cfg.beforeView(node) räumt vorher die alte auf. */
  function setView(node) {
    if (!root || !document.body.contains(root)) root = document.getElementById('lfx-app') || root;
    if (cfg.beforeView) cfg.beforeView(node);
    clear(root);
    root.appendChild(node);
  }

  /**
   * Ladeanzeige: laufender Balken (unbestimmt, ehrlich: der Server meldet keinen Fortschritt),
   * Titel, „Schritt n von m“ und ein optionaler Hinweis, wenn es länger dauert.
   */
  function showLoading(label, step, total) {
    var wrap = el('div', 'loading');
    wrap.setAttribute('role', 'status');
    var title = el('p', 'loading-title', label);
    var bar = el('div', 'progress');
    bar.appendChild(el('div', 'progress-run'));
    var meta = el('p', 'loading-sub', total ? 'Schritt ' + step + ' von ' + total : '');
    var hint = el('p', 'loading-sub');
    wrap.appendChild(title);
    wrap.appendChild(bar);
    wrap.appendChild(meta);
    wrap.appendChild(hint);
    setView(wrap);
    return {
      step: function (text, n) {
        title.textContent = text;
        meta.textContent = total ? 'Schritt ' + n + ' von ' + total : '';
      },
      hint: function (text) {
        hint.textContent = text;
      },
    };
  }

  function showMessage(text, retry) {
    var wrap = el('div');
    wrap.appendChild(el('p', 'notice', text));
    if (retry) {
      var b = el('button', 'btn', 'Erneut versuchen');
      b.type = 'button';
      b.addEventListener('click', retry);
      wrap.appendChild(b);
    }
    setView(wrap);
  }

  function showWrongOrigin() {
    showMessage('Diese Seite muss über deinen Jellyfin-Server geöffnet werden.');
  }

  function showLogin(message) {
    var wrap = el('div', 'login');
    wrap.appendChild(el('h1', null, cfg.title));
    wrap.appendChild(el('p', 'sub', cfg.loginText));
    var form = el('form');
    form.setAttribute('autocomplete', 'on');
    var l1 = el('label', null, 'Benutzername');
    l1.setAttribute('for', 'lfx-user');
    var user = el('input');
    user.type = 'text';
    user.id = 'lfx-user';
    user.name = 'username';
    user.setAttribute('autocomplete', 'username');
    user.setAttribute('autocapitalize', 'none');
    user.setAttribute('autocorrect', 'off');
    var l2 = el('label', null, 'Passwort');
    l2.setAttribute('for', 'lfx-pw');
    var pw = el('input');
    pw.type = 'password';
    pw.id = 'lfx-pw';
    pw.name = 'password';
    pw.setAttribute('autocomplete', 'current-password');
    var err = el('p', 'err', message || '');
    var btn = el('button', 'btn', 'Anmelden');
    btn.type = 'submit';
    form.appendChild(l1);
    form.appendChild(user);
    form.appendChild(l2);
    form.appendChild(pw);
    form.appendChild(err);
    form.appendChild(btn);
    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var name = user.value;
      var pass = pw.value;
      if (!name) {
        err.textContent = 'Bitte Benutzernamen eingeben.';
        return;
      }
      btn.disabled = true;
      err.textContent = '';
      var r = buildLoginRequest(name, pass, deviceName(), deviceId());
      requestJson(r.url, r.init).then(
        function (res) {
          pw.value = '';
          if (res.status === 401 || res.status === 400) {
            btn.disabled = false;
            err.textContent = 'Benutzername oder Passwort falsch';
            return;
          }
          if (!res.ok || !res.json || !res.json.AccessToken || !res.json.User) {
            btn.disabled = false;
            err.textContent = 'Server gerade nicht erreichbar';
            return;
          }
          S.token = String(res.json.AccessToken);
          S.userId = String(res.json.User.Id || '');
          S.own = true;
          storeAuth(S);
          ready();
        },
        function () {
          pw.value = '';
          btn.disabled = false;
          err.textContent = 'Server gerade nicht erreichbar';
        }
      );
    });
    wrap.appendChild(form);
    setView(wrap);
  }

  /* ---------- Anmeldung und Ablauf ---------- */

  function randomId() {
    var out = '';
    var arr = null;
    try {
      if (window.crypto && window.crypto.getRandomValues) {
        arr = new Uint8Array(16);
        window.crypto.getRandomValues(arr);
      }
    } catch (e) {
      arr = null;
    }
    for (var i = 0; i < 16; i++) {
      var b = arr ? arr[i] : Math.floor(Math.random() * 256);
      out += (b < 16 ? '0' : '') + b.toString(16);
    }
    return out;
  }

  function deviceId() {
    var id = null;
    try {
      id = window.localStorage.getItem(KEY_DEVICE);
      if (!id) {
        id = randomId();
        window.localStorage.setItem(KEY_DEVICE, id);
      }
    } catch (e) {
      id = id || randomId();
    }
    return id;
  }

  function deviceName() {
    var ua = (window.navigator && window.navigator.userAgent) || '';
    if (/iPhone|iPad|iPod/.test(ua)) return 'iPhone/iPad Browser';
    if (/Android/.test(ua)) return 'Android Browser';
    if (/Web0S|webOS|SmartTV|Tizen/i.test(ua)) return 'Smart-TV Browser';
    return 'Browser';
  }

  function storeAuth(a) {
    try {
      window.localStorage.setItem(KEY_AUTH, JSON.stringify({ token: a.token, userId: a.userId, own: true }));
    } catch (e) {
      /* ohne Speicher: nur für diese Sitzung */
    }
  }

  function dropAuth() {
    S.token = null;
    S.userId = null;
    S.own = false;
    try {
      window.localStorage.removeItem(KEY_AUTH);
    } catch (e) {
      /* ignorieren */
    }
  }

  function logout() {
    var wasOwn = S.own;
    var token = S.token;
    if (wasOwn && token) {
      window.fetch('/Sessions/Logout', { method: 'POST', headers: { Authorization: buildAuthHeader({ token: token }) }, credentials: 'omit' }).catch(function () {
        /* lokal wird trotzdem abgemeldet */
      });
    } else {
      try {
        window.localStorage.setItem(KEY_IGNORE, hashToken(token));
      } catch (e) {
        /* ignorieren */
      }
    }
    dropAuth();
    showLogin('');
  }

  function readOwnAuth() {
    try {
      var a = JSON.parse(window.localStorage.getItem(KEY_AUTH) || 'null');
      if (a && a.token && a.own) return { token: String(a.token), userId: a.userId ? String(a.userId) : null };
    } catch (e) {
      /* kaputter Eintrag */
    }
    return null;
  }

  /**
   * Der Server lehnt das Token ab. In einem anderen Tab neu angemeldet: dessen Token übernehmen (true).
   * Sonst die Anmeldung verwerfen (false). Ohne diese Prüfung löscht ein alter Tab die neue Anmeldung.
   */
  function renewAuth() {
    var own = readOwnAuth();
    if (own && own.token !== S.token) {
      S.token = own.token;
      S.userId = own.userId;
      S.own = true;
      return true;
    }
    dropAuth();
    return false;
  }

  function resolveAuth() {
    var own = readOwnAuth();
    if (own) {
      S.token = own.token;
      S.userId = own.userId;
      S.own = true;
      return Promise.resolve(true);
    }
    var cred = pickCredentials(window.localStorage.getItem('jellyfin_credentials'));
    try {
      var ign = window.localStorage.getItem(KEY_IGNORE);
      if (ign && cred) {
        /* Nur genau die abgemeldete Web-Sitzung übergehen; nach neuer Anmeldung (anderer Token) wieder nutzen. */
        if (ign === '1') {
          /* Altwert aus 1.13.1: bewusste Abmeldung auf den aktuellen Token übertragen. */
          window.localStorage.setItem(KEY_IGNORE, hashToken(cred.token));
          cred = null;
        } else if (ign === hashToken(cred.token)) cred = null;
        else window.localStorage.removeItem(KEY_IGNORE);
      }
    } catch (e) {
      /* ohne Speicher: nicht ignorieren */
    }
    if (!cred) return Promise.resolve(false);
    return requestJson('/Users/Me', jfInit(cred.token)).then(
      function (res) {
        if (res.status === 200 && res.json && res.json.Id) {
          S.token = cred.token;
          S.userId = String(res.json.Id);
          S.own = false;
          return true;
        }
        return false;
      },
      function () {
        return false;
      }
    );
  }

  /** Startablauf: Design, Server prüfen, Anmeldung suchen → onReady() oder Anmeldeformular. Kein Autostart, das macht app.js. */
  function start() {
    root = document.getElementById('lfx-app');
    applyTheme(resolveTheme());
    requestJson('/System/Info/Public', { method: 'GET', credentials: 'omit' }).then(
      function (res) {
        if (!(res.ok && res.json && (res.json.ServerName || res.json.Version))) {
          showWrongOrigin();
          return;
        }
        resolveAuth().then(function (ok) {
          if (ok) ready();
          else showLogin('');
        });
      },
      function () {
        showMessage('Server gerade nicht erreichbar', start);
      }
    );
  }

  window.LfxPage = {
    MONTHS: MONTHS,
    MONTHS_SHORT: MONTHS_SHORT,
    THEME_IDS: THEME_IDS,
    THEME_INFO: THEME_INFO,
    pad2: pad2,
    fmtInt: fmtInt,
    fmtDec: fmtDec,
    fmtBytes: fmtBytes,
    fmtDateTime: fmtDateTime,
    normId: normId,
    pickServer: pickServer,
    pickCredentials: pickCredentials,
    stripQuotes: stripQuotes,
    buildAuthHeader: buildAuthHeader,
    buildLoginRequest: buildLoginRequest,
    safeParse: safeParse,
    requestJson: requestJson,
    jfInit: jfInit,
    fail: fail,
    hashToken: hashToken,
    el: el,
    svgEl: svgEl,
    clear: clear,
    deviceId: deviceId,
    deviceName: deviceName,
    themeId: themeId,
    resolveTheme: resolveTheme,
    applyTheme: applyTheme,
    setup: setup,
    setView: setView,
    showLoading: showLoading,
    showMessage: showMessage,
    showLogin: showLogin,
    logout: logout,
    dropAuth: dropAuth,
    renewAuth: renewAuth,
    storeAuth: storeAuth,
    readOwnAuth: readOwnAuth,
    resolveAuth: resolveAuth,
    start: start,
    state: S,
  };
})();

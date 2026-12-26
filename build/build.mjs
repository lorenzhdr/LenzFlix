// LenzFlix build: CSS via lightningcss, JS via esbuild -> dist/
import { bundleAsync } from 'lightningcss';
import { build, context } from 'esbuild';
import { mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = resolve(root, 'dist');
const watch = process.argv.includes('--watch');
// Explizite Targets (browserslistToTargets erwartet aufgelöste Browserslist-Ergebnisse, keine Query-Strings)
// chrome/android 53 = LG webOS 4.x (Jellyfin-App): sonst minifiziert lightningcss Farben zu #rrggbbaa/#rgba
// (erst ab Chrome 62), und alte TV-Engines verwerfen ganze Deklarationen (z. B. Fokusring, Tab-Pillen).
// Für moderne Browser ist die Ausgabe gleichwertig (rgba() statt Hex-Alpha, top/right/bottom/left statt inset).
const targets = { chrome: 53 << 16, safari: 15 << 16, firefox: 100 << 16, android: 53 << 16, ios_saf: 15 << 16 };

// Font/asset URLs in src/css/*.css are written relative to dist/ (../assets/fonts/x.woff2),
// so that they stay valid in the bundled output without rewriting.
// Kern-CSS + Design-CSS (LENZ+ / LENZPRIME werden per JS nachgeladen, siehe core/themecss.js).
const cssEntries = [
  ['src/css/index.css', 'lenzflix'],
  ['src/css/themes/plus/index.css', 'lenzplus'],
  ['src/css/themes/prime/index.css', 'lenzprime'],
  ['src/css/themes/retro/index.css', 'lenzretro'],
  ['src/css/themes/store/index.css', 'lenzstore'],
  ['src/css/tvmode/index.css', 'lenztvmode'], // TV-Modus (flix/plus/prime/retro, lazy über core/addoncss.js, docs/tvmode.md)
  ['src/css/serverstats/index.css', 'lenzserverstats'], // Server-Statistik im Geheimmenü (lazy über core/addoncss.js)
];

// Zeilenenden normalisieren: lightningcss übernimmt unaufgelöste Werte (z. B. mehrzeilige var()-Listen) roh.
// Bei CRLF-Arbeitskopien (Windows, core.autocrlf) landete sonst ein CR in dist/ (Build nicht reproduzierbar).
const resolver = { read: (file) => readFileSync(file, 'utf8').replace(/\r\n?/g, '\n') };

async function buildCss() {
  for (const [file, name] of cssEntries) {
    const entry = resolve(root, file);
    for (const minify of [false, true]) {
      const { code } = await bundleAsync({ filename: entry, minify, targets, resolver });
      writeFileSync(resolve(dist, minify ? `${name}.min.css` : `${name}.css`), code);
    }
  }
}

// Server-Statistik: Nachlade-Bundle; nur dieser Eintrag liefert ein esbuild-metafile für den Wächter der Importgrenze.
const SRV_ENTRY = 'src/js/serverstats/entry.js';
const SRV_MARK = '__LFX_SRVSTATS_UI__';
let srvMetafile = null;

// JS-Bundles: Hauptbundle (immer geladen) + 3D-Bundle der VIDEOTHEK LENZ und TV-Modus-Engine (lazy, siehe core/themejs.js, docs/store3d.md, docs/tvmode.md).
const jsEntries = [
  ['src/js/main.js', 'lenzflix'],
  ['src/js/store3d/entry.js', 'lenzstore'],
  ['src/js/tv/tvmode/entry.js', 'lenztvmode'], // TV-Modus: Engine (lazy, docs/tvmode.md)
  [SRV_ENTRY, 'lenzserverstats'], // Server-Statistik im Geheimmenü (lazy über core/themejs.js, Hülle features/secretmenu/serverstats.js)
];

// Auto-Weiter als Extra-Skript für Fernseher (Chromium 53): eigener Entry, Ziel chrome53 (esbuild senkt nur Syntax, keine APIs → Wächter unten).
const UPNEXT_ENTRY = 'src/js/autonext/standalone.js';
const upnextOpts = { bundle: true, format: 'iife', target: 'chrome53', logLevel: 'info' };

async function buildJs() {
  const common = { bundle: true, format: 'iife', target: 'es2020', logLevel: 'info' };
  if (watch) {
    for (const [file, name] of jsEntries) {
      const c = await context({ ...common, entryPoints: [resolve(root, file)], outfile: resolve(dist, `${name}.js`) });
      await c.watch();
    }
    const u = await context({ ...upnextOpts, entryPoints: [resolve(root, UPNEXT_ENTRY)], outfile: resolve(dist, 'lenzupnext.js') });
    await u.watch();
    return;
  }
  for (const [file, name] of jsEntries) {
    const res = await build({ ...common, ...(file === SRV_ENTRY ? { metafile: true } : {}), entryPoints: [resolve(root, file)], outfile: resolve(dist, `${name}.js`) });
    if (file === SRV_ENTRY) srvMetafile = res.metafile;
    await build({ ...common, entryPoints: [resolve(root, file)], minify: true, outfile: resolve(dist, `${name}.min.js`) });
  }
  await build({ ...upnextOpts, entryPoints: [resolve(root, UPNEXT_ENTRY)], outfile: resolve(dist, 'lenzupnext.js') });
  await build({ ...upnextOpts, entryPoints: [resolve(root, UPNEXT_ENTRY)], minify: true, outfile: resolve(dist, 'lenzupnext.min.js') });
}

// Wächter: das Hauptbundle darf three.js nie enthalten (3D nur im lazy Bundle).
// 1.11.0: 420 → 440 KiB (Ladebild, Player-Hintergrund, Startseiten-Umbau; die Startseite spart dafür Netzwerk-Sekunden).
// 1.13.0: 440 → 496 KiB (Serien-/Filme-Seite, Meine Liste, Geheimmenü).
// 1.16.2: 496 → 500 KiB (Tab-Text, Tab-Icons und Browserleiste je Design).
// 1.17.0: 500 → 520 KiB (Konto-Profil der eigenen Figur; Nutzer-OK).
// 1.21.0: 520 → 540 KiB (Chart-Info-Knopf; Nutzer-OK).
const MAIN_MIN_BUDGET = 540 * 1024;
function checkMainBundle() {
  const code = readFileSync(resolve(dist, 'lenzflix.min.js'), 'utf8');
  if (/WebGLRenderer|THREE\.REVISION|three\.module/.test(code)) {
    throw new Error('dist/lenzflix.min.js enthält three.js – das 3D-Bundle darf nur lazy geladen werden');
  }
  if (code.includes('__LFX_TVMODE_ENGINE__')) {
    throw new Error('dist/lenzflix.min.js enthält die TV-Modus-Engine – sie darf nur lazy (lenztvmode.min.js) geladen werden');
  }
  if (code.includes(SRV_MARK)) {
    throw new Error('dist/lenzflix.min.js enthält das Nachlade-Bundle der Server-Statistik – es darf nur lazy (lenzserverstats.min.js) geladen werden');
  }
  // Mehrspieler (docs/mp-api.md 11.1): WebSocket-Code gehört ausschließlich ins 3D-Bundle.
  if (/new WebSocket|lfx-mp\.|\bthree\b/.test(code)) {
    throw new Error('dist/lenzflix.min.js enthält WebSocket-/Mehrspieler-Netzcode oder three – beides gehört nur ins lazy 3D-Bundle');
  }
  if (code.length > MAIN_MIN_BUDGET) console.warn(`WARNUNG: lenzflix.min.js ist ${code.length} B (Budget ${MAIN_MIN_BUDGET} B)`);
}

// Wächter: die TV-Modus-Engine enthält keine Klassen des entfernten LENZ-LIVE-Designs (lfx-live-) und bleibt unter 128 KiB.
const TVMODE_MIN_BUDGET = 128 * 1024; // 1.11.5: +Vorwärmen (lazy Engine); 1.11.6: +fMP4 pro Titel, Gründe, Formatprüfung (Nutzer-OK bis 128 KiB)
function checkTvModeBundle() {
  const code = readFileSync(resolve(dist, 'lenztvmode.min.js'), 'utf8');
  if (code.includes('lfx-live-')) {
    throw new Error('dist/lenztvmode.min.js enthält lfx-live-Klassen des entfernten LENZ-LIVE-Designs – der TV-Modus darf diese nie ausliefern');
  }
  if (code.length > TVMODE_MIN_BUDGET) console.warn(`WARNUNG: lenztvmode.min.js ist ${code.length} B (Budget ${TVMODE_MIN_BUDGET} B)`);
}

// Soft-Budget des 3D-Bundles (VIDEOTHEK LENZ, lazy): nur eine Warnung, kein Abbruch.
// 1.15.0: Open World (Stadt, LENZ PALAST, Richard, Physik, Figuren, Autos, Entdeckungen) → 1,16 MB (vorher ca. 0,90 MB); Richtwert 1,25 MB.
// 1.16.0: Mehrspieler (Netz, Fremdfiguren, Chat) → Richtwert 1,35 MB (vom Nutzer freigegeben).
// 1.17.0: eigene Figur (Editor, Ausweis, Außenansicht, Friseursalon) → Richtwert 1,45 MB (Nutzer-OK).
const STORE_MIN_BUDGET = 1700 * 1000; // 1.19.0: Ultra-Stufe, echtes Wetter, Niederschlag (Nutzer-OK bis 1,70 MB)
function checkStoreBundle() {
  const code = readFileSync(resolve(dist, 'lenzstore.min.js'), 'utf8');
  // Das Jellyfin-Token erreicht das 3D-Bundle nie; nur das Ticket (docs/mp-api.md 11.1).
  if (/X-Emby-Token|accessToken|api_key|MediaBrowser Token/.test(code)) {
    throw new Error('dist/lenzstore.min.js enthält Token-Zugriffe (X-Emby-Token/accessToken/api_key) – das Jellyfin-Token darf nie ins 3D-Bundle');
  }
  if (code.length > STORE_MIN_BUDGET) console.warn(`WARNUNG: lenzstore.min.js ist ${code.length} B (Budget ${STORE_MIN_BUDGET} B)`);
}

// Wächter: Nachlade-Bundle der Server-Statistik (Marker da, kein Token-Zugriff, Warnung ab 48 KiB, Importgrenze src/js/serverstats/).
const SRV_MIN_BUDGET = 48 * 1024;
function checkServerStatsBundle() {
  const code = readFileSync(resolve(dist, 'lenzserverstats.min.js'), 'utf8');
  if (!code.includes(SRV_MARK)) {
    throw new Error('dist/lenzserverstats.min.js trägt die Kennung des Bundles nicht – entry.js muss sie als mark setzen');
  }
  // Das Token setzt nur die Hülle im Hauptbundle (deps.get); das Nachlade-Bundle sieht es nie.
  if (/X-Emby-Token|accessToken|api_key|MediaBrowser Token/.test(code)) {
    throw new Error('dist/lenzserverstats.min.js enthält Token-Zugriffe (X-Emby-Token/accessToken/api_key) – das Token darf nie in dieses Bundle');
  }
  if (code.length > SRV_MIN_BUDGET) console.warn(`WARNUNG: lenzserverstats.min.js ist ${code.length} B (Budget ${SRV_MIN_BUDGET} B)`);
  if (!srvMetafile) throw new Error('Importgrenze der Server-Statistik nicht prüfbar: kein metafile vom Build');
  const srvDir = resolve(root, 'src/js/serverstats');
  const outside = Object.keys(srvMetafile.inputs).filter((f) => {
    const rel = relative(srvDir, resolve(process.cwd(), f));
    return rel.startsWith('..') || isAbsolute(rel);
  });
  if (outside.length) {
    throw new Error(`Server-Statistik importiert außerhalb von src/js/serverstats/: ${outside.join(', ')}`);
  }
}

// Wächter: lenzupnext.min.js läuft auf Chromium 53 → muss als ES2016-Skript parsen und darf keine neueren APIs enthalten.
const UPNEXT_FORBIDDEN = ['.append(', '.prepend(', '.replaceWith(', 'Object.entries', 'Object.values', 'Object.fromEntries', '.finally(', 'padStart', 'padEnd', '.flat(', '.flatMap(', 'globalThis', 'allSettled'];
async function checkUpnextBundle() {
  const code = readFileSync(resolve(dist, 'lenzupnext.min.js'), 'utf8');
  const { parse } = await import('espree');
  try {
    parse(code, { ecmaVersion: 2016, sourceType: 'script' });
  } catch (e) {
    throw new Error(`dist/lenzupnext.min.js ist kein ES2016-Skript (Chromium 53): ${e.message}`, { cause: e });
  }
  for (const pat of UPNEXT_FORBIDDEN) {
    if (code.includes(pat)) throw new Error(`dist/lenzupnext.min.js enthält "${pat}" – für Chromium 53 (LG webOS 4) nicht verfügbar`);
  }
}

// Gemeinsame Seitenteile der Statistikseite für die Downloads-Seite: Byte-Kopien, damit tools/download-queue/ allein kopierbar bleibt
// (Quelle ist immer die Statistikseite; geprüft in tests/queue-shared-copy.test.js). Schreibt nur Geändertes, löscht nichts.
const SHARED_SRC = resolve(root, 'charts-worker/public/lenzflix-stats');
const SHARED_DEST = resolve(root, 'tools/download-queue/public');
const SHARED_FILES = /^(common\.(js|css)|LICENSE-.*|.*\.(woff2|svg))$/;
function copySharedPageFiles() {
  mkdirSync(SHARED_DEST, { recursive: true });
  for (const name of readdirSync(SHARED_SRC).filter((n) => SHARED_FILES.test(n))) {
    const data = readFileSync(resolve(SHARED_SRC, name));
    const target = resolve(SHARED_DEST, name);
    if (!existsSync(target) || !readFileSync(target).equals(data)) writeFileSync(target, data);
  }
}

mkdirSync(dist, { recursive: true });
copySharedPageFiles();
await buildCss();
await buildJs();
if (watch) {
  const { watch: fsWatch } = await import('node:fs');
  // Entprellt und serialisiert: ein laufender Build wird nie ueberlappt, Ereignisse waehrenddessen merken genau einen Folgelauf vor.
  let timer = null;
  let running = false;
  let again = false;
  const run = async () => {
    if (running) { again = true; return; }
    running = true;
    try {
      await buildCss();
      console.log('css rebuilt');
    } catch (e) {
      console.error(e.message);
    }
    running = false;
    if (again) { again = false; run(); }
  };
  fsWatch(resolve(root, 'src/css'), { recursive: true }, () => {
    clearTimeout(timer);
    timer = setTimeout(run, 100);
  });
  console.log('watching…');
} else {
  checkMainBundle();
  checkTvModeBundle();
  checkStoreBundle();
  checkServerStatsBundle();
  await checkUpnextBundle();
  console.log(`built dist/ (${readFileSync(resolve(dist, 'lenzflix.min.css')).length} B css min)`);
}

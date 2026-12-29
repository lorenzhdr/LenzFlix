// Abfragen der Quellen: nur ausgelöst durch einen Zuschauer, je Quelle ein gemeinsamer Lauf und ein Mindestabstand.
// Jede Quelle behält ihren letzten guten Stand beliebig lange.
import { codeOf } from './errors.mjs';
import { loadHelper } from './helper.mjs';
import { loadArr, loadSab, loadSeerr } from './upstream.mjs';

export const INTERVALS = { sab: 5000, arr: 15000, seerr: 60000, helper: 15000 };
const WAIT_MS = 3000;

function createSource({ name, enabled, interval, load, now, log, onData }) {
  const src = { enabled, data: null, at: null, failed: false, running: null };
  let nextAt = -Infinity;
  /** Startet bei Bedarf einen Lauf. Das Versprechen scheitert nie. */
  src.refresh = () => {
    if (!enabled || src.running || now() < nextAt) return;
    src.running = load().then((data) => {
      src.data = data;
      src.at = now();
      if (src.failed) log(`${name}: ok`);
      src.failed = false;
      if (onData) onData(data, src.at);
    }).catch((err) => {
      if (!src.failed) log(`${name}: ${codeOf(err)}`);
      src.failed = true;
    }).finally(() => {
      nextAt = now() + interval; // gilt auch nach einem Ausfall, eine tote Quelle wird nicht öfter gefragt
      src.running = null;
    });
  };
  /** Ausfall oder noch nie ein Stand. */
  src.stale = () => enabled && (src.failed || src.data === null);
  return src;
}

/** Geglättete Geschwindigkeit für die Schätzungen. */
function createSpeed() {
  let value = null;
  let at = 0;
  return {
    get value() { return value; },
    update({ paused, bytesPerSecond }, time) {
      if (paused) value = null;
      else if (value === null || time - at > 120000) value = bytesPerSecond || null;
      else value += 0.35 * (bytesPerSecond - value);
      at = time;
    },
  };
}

export function createPoller({ config, upstream, now, log, waitMs = WAIT_MS, readHelper = loadHelper }) {
  const speed = createSpeed();
  const make = (name, enabled, interval, load, onData) => createSource({ name, enabled, interval, load, now, log, onData });
  const sources = {
    sab: make('sab', true, INTERVALS.sab, () => loadSab(upstream), (data, at) => speed.update(data, at)),
    radarr: make('radarr', !!config.radarr.key, INTERVALS.arr, () => loadArr(upstream.radarrQueue)),
    sonarr: make('sonarr', !!config.sonarr.key, INTERVALS.arr, () => loadArr(upstream.sonarrQueue)),
    seerr: make('seerr', !!config.seerr.key, INTERVALS.seerr, () => loadSeerr(upstream)),
    helper: make('helper', !!config.helper.file, INTERVALS.helper, () => readHelper(config.helper.file)),
  };

  return {
    sources,
    speed,
    /** Stößt fällige Quellen an und wartet höchstens waitMs auf sie. */
    async refresh() {
      const all = Object.values(sources);
      all.forEach((s) => s.refresh());
      // Seerr ist langsam: Gibt es schon einen Stand, läuft die Auffrischung nebenher.
      const pending = all.filter((s) => s.running && !(s === sources.seerr && s.data)).map((s) => s.running);
      if (!pending.length) return;
      let timer;
      await Promise.race([Promise.all(pending), new Promise((done) => { timer = setTimeout(done, waitMs); })]);
      clearTimeout(timer);
    },
  };
}

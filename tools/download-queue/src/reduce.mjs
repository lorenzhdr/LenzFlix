// Eindampfen der Upstream-Antworten auf die wenigen benötigten Felder. Release-Namen, Pfade, Indexer, Fehlertexte
// und Nutzernamen werden hier gar nicht erst gelesen und können deshalb später nirgends auftauchen.
import { UpstreamError } from './errors.mjs';

const MIB = 1024 * 1024;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const num = (v) => { const n = typeof v === 'string' ? parseFloat(v) : v; return Number.isFinite(n) && n > 0 ? n : 0; };
const posInt = (v) => (Number.isSafeInteger(v) && v > 0 ? v : null);
const natInt = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : null);
const word = (v) => (typeof v === 'string' ? v.toLowerCase() : '');

/** Jellyfin schreibt IDs mal mit, mal ohne Bindestriche. Ungültiges wird zu '' (und trifft nie). */
export function normUserId(v) {
  const id = typeof v === 'string' ? v.replace(/-/g, '').toLowerCase() : '';
  return /^[0-9a-f]{32}$/.test(id) ? id : '';
}

const jobId = (v) => (typeof v === 'string' && v.length > 0 && v.length <= 200 ? v.toLowerCase() : null);

function listOf(json, key) {
  if (!isObj(json) || !Array.isArray(json[key])) throw new UpstreamError('format');
  return json[key].filter(isObj);
}

function sabPart(json, key) {
  // SABnzbd meldet Fehler auch mit Status 200 als {status:false, error}. Der Text bleibt hier liegen.
  if (isObj(json) && json.status === false) throw new UpstreamError('rejected');
  if (!isObj(json) || !isObj(json[key]) || !Array.isArray(json[key].slots)) throw new UpstreamError('format');
  return json[key];
}

export function reduceSabQueue(json) {
  const queue = sabPart(json, 'queue');
  const slots = queue.slots.filter(isObj);
  return {
    paused: queue.paused === true || word(queue.status) === 'paused',
    bytesPerSecond: Math.round(num(queue.kbpersec) * 1024),
    total: natInt(Number(queue.noofslots_total ?? queue.noofslots)),
    received: queue.slots.length,
    slots: slots.map((s) => {
      const bytes = Math.round(num(s.mb) * MIB);
      return { id: jobId(s.nzo_id), status: word(s.status), force: word(s.priority) === 'force', bytes, left: Math.min(bytes, Math.round(num(s.mbleft) * MIB)) };
    }).filter((s) => s.id),
  };
}

export function reduceSabHistory(json) {
  return sabPart(json, 'history').slots.filter(isObj)
    .map((s) => ({ id: jobId(s.nzo_id), status: word(s.status), bytes: Math.round(num(s.bytes)), endedAt: num(s.completed) * 1000 }))
    .filter((s) => s.id);
}

// Nur der offizielle Titel aus movie/series, nie record.title (das ist der Release-Name).
function cleanTitle(v) {
  if (typeof v !== 'string') return '';
  return v.replace(/\p{Cc}+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
}

/** Stand des Imports. „stuck“ ist ein Hänger: Was die Seite dazu sagt, entscheidet model.mjs. */
function stageOf(r) {
  const state = word(r.trackedDownloadState);
  if (state === 'failed' || state === 'failedpending') return 'failed';
  if (state === 'importing') return 'importing'; // läuft gerade, eine alte Warnung zählt nicht mehr
  if (state === 'importblocked' || word(r.trackedDownloadStatus) === 'warning') return 'stuck';
  return state === 'importpending' ? 'importing' : null;
}

/** Fertig geladen? Eine Warnung allein sagt das nicht, die gibt es auch während des Ladens. */
const isFinished = (r) => word(r.status) === 'completed' || word(r.trackedDownloadState).startsWith('import');

function reduceArr(json, kind) {
  const records = listOf(json, 'records');
  return {
    total: natInt(json.totalRecords) ?? 0,
    received: json.records.length,
    records: records.map((r) => {
      const entry = isObj(r[kind]) ? r[kind] : null;
      const titleId = entry && posInt(entry.id);
      const title = entry && cleanTitle(entry.title);
      if (!titleId || !title) return null;
      const episode = isObj(r.episode) ? r.episode : {};
      const year = posInt(entry.year);
      return {
        recordId: Number.isSafeInteger(r.id) ? r.id : null,
        jobId: jobId(r.downloadId),
        status: word(r.status),
        stage: stageOf(r),
        finished: isFinished(r),
        size: num(r.size),
        left: num(r.sizeleft),
        season: kind === 'series' ? natInt(episode.seasonNumber) ?? natInt(r.seasonNumber) : null,
        episode: kind === 'series' ? natInt(episode.episodeNumber) : null,
        entry: {
          kind, titleId, title,
          year: year && year >= 1870 && year <= 2200 ? year : null,
          tmdbId: posInt(entry.tmdbId),
          tvdbId: posInt(entry.tvdbId),
          // Fehlt die Bildliste ganz, bleibt das Poster ein Versuch (404 stört nicht).
          hasPoster: !Array.isArray(entry.images) || entry.images.some((i) => isObj(i) && word(i.coverType) === 'poster'),
        },
      };
    }).filter(Boolean),
  };
}

export const reduceRadarrQueue = (json) => reduceArr(json, 'movie');
export const reduceSonarrQueue = (json) => reduceArr(json, 'series');

export function reduceSeerrRequests(json) {
  const results = listOf(json, 'results');
  return {
    total: isObj(json.pageInfo) ? natInt(json.pageInfo.results) : null,
    received: json.results.length,
    requests: results.filter((r) => r.status !== 3 && isObj(r.media)).map((r) => ({ // 3 = abgelehnt
      kind: r.type === 'movie' ? 'movie' : 'series',
      tmdbId: posInt(r.media.tmdbId),
      tvdbId: posInt(r.media.tvdbId),
      seasons: Array.isArray(r.seasons) ? r.seasons.filter(isObj).map((s) => natInt(s.seasonNumber)).filter((n) => n !== null) : [],
      user: normUserId(isObj(r.requestedBy) ? r.requestedBy.jellyfinUserId : ''),
    })),
  };
}

const HELPER_STATES = ['auto', 'later', 'title', 'manual'];

/** Statusdatei des Hilfsskripts. Unbekannte Werte gelten als „auto“. */
export function reduceHelper(json) {
  const at = isObj(json) && typeof json.at === 'string' ? Date.parse(json.at) : NaN;
  if (Number.isNaN(at) || json.version !== 1 || !Array.isArray(json.busy) || !isObj(json.jobs)) throw new UpstreamError('format');
  const jobs = new Map();
  for (const [key, state] of Object.entries(json.jobs)) {
    const id = jobId(key);
    if (id) jobs.set(id, HELPER_STATES.includes(state) ? state : 'auto');
  }
  return { at, busy: new Set(json.busy.filter((k) => k === 'series' || k === 'movie')), jobs };
}

export function reduceMe(json) {
  const id = isObj(json) ? normUserId(json.Id) : '';
  if (!id) throw new UpstreamError('format');
  return id;
}

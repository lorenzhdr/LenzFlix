// Einzige Stelle, die Upstream-Adressen baut und Upstream-Aufrufe macht. Nur die hier benannten Aufrufe, nur GET,
// keine Weiterleitungen, mit Zeit- und Größengrenze. Parameter sind geprüfte Ganzzahlen, Eingaben aus Anfragen
// gelangen (außer dem geprüften Token im Kopf an Jellyfin) nirgends hinein.
import { UpstreamError } from './errors.mjs';
import { reduceMe, reduceRadarrQueue, reduceSabHistory, reduceSabQueue, reduceSeerrRequests, reduceSonarrQueue } from './reduce.mjs';

const MB = 1024 * 1024;
const PAGE = { sab: 100, history: 60, arr: 200, seerr: 100 };
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

export const TIMEOUTS = { sab: 6000, arr: 12000, seerr: 20000, jellyfin: 5000, poster: 8000 };

function int(value, max = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < 0 || value > max) throw new UpstreamError('param');
  return String(value);
}

async function readLimited(res, maxBytes) {
  if (Number(res.headers.get('content-length')) > maxBytes) throw new UpstreamError('too-large');
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks);
    size += value.byteLength;
    if (size > maxBytes) throw new UpstreamError('too-large'); // request() bricht die Übertragung ab
    chunks.push(value);
  }
}

export function createUpstream({ config, fetchImpl, timeouts = {} }) {
  const limitMs = { ...TIMEOUTS, ...timeouts };
  const { sab, radarr, sonarr, seerr, jellyfin } = config;

  async function request(url, { headers = {}, timeout, maxBytes, accept }) {
    const ctrl = new AbortController();
    let timer;
    const expired = new Promise((_, reject) => { timer = setTimeout(() => reject(new UpstreamError('timeout')), timeout); });
    const run = async () => {
      const res = await fetchImpl(url, { method: 'GET', headers, redirect: 'error', signal: ctrl.signal });
      if (res.status === 401 || res.status === 403) throw new UpstreamError('denied', res.status);
      if (res.status !== 200) throw new UpstreamError(`http-${Number(res.status) || 0}`, res.status);
      const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (accept && !accept.includes(type)) throw new UpstreamError('format');
      return { type, body: await readLimited(res, maxBytes) };
    };
    const work = run();
    work.catch(() => {}); // nach einem Timeout darf der verwaiste Rest still scheitern
    try {
      return await Promise.race([work, expired]);
    } catch (err) {
      if (err instanceof UpstreamError) throw err;
      throw new UpstreamError(err?.name === 'TimeoutError' || err?.name === 'AbortError' ? 'timeout' : 'network');
    } finally {
      clearTimeout(timer);
      ctrl.abort(); // offene Übertragungen beenden (nach vollständigem Lesen wirkungslos)
    }
  }

  async function json(url, opts, reduce) {
    const { body } = await request(url, opts);
    let data;
    try { data = JSON.parse(body.toString('utf8')); } catch { throw new UpstreamError('format'); }
    return reduce(data);
  }

  const sabCall = (query, reduce) => json(`${sab.url}/api?${query}&apikey=${encodeURIComponent(sab.key)}`,
    { timeout: limitMs.sab, maxBytes: 8 * MB }, reduce);
  const keyed = (src, path, timeout, maxBytes, reduce) => json(src.url + path,
    { headers: { 'X-Api-Key': src.key, Accept: 'application/json' }, timeout, maxBytes }, reduce);
  const poster = (src, id) => request(`${src.url}/api/v3/mediacover/${int(id)}/poster-500.jpg`,
    { headers: { 'X-Api-Key': src.key }, timeout: limitMs.poster, maxBytes: 2 * MB, accept: IMAGE_TYPES });

  return {
    sabQueue: (start) => sabCall(`mode=queue&output=json&start=${int(start, 1e5)}&limit=${PAGE.sab}`, reduceSabQueue),
    sabHistory: () => sabCall(`mode=history&output=json&start=0&limit=${PAGE.history}`, reduceSabHistory),
    radarrQueue: (page) => keyed(radarr, `/api/v3/queue?page=${int(page, 1000)}&pageSize=${PAGE.arr}&includeMovie=true&includeUnknownMovieItems=false`,
      limitMs.arr, 24 * MB, reduceRadarrQueue),
    sonarrQueue: (page) => keyed(sonarr, `/api/v3/queue?page=${int(page, 1000)}&pageSize=${PAGE.arr}&includeSeries=true&includeEpisode=true&includeUnknownSeriesItems=false`,
      limitMs.arr, 24 * MB, reduceSonarrQueue),
    radarrPoster: (id) => poster(radarr, id),
    sonarrPoster: (id) => poster(sonarr, id),
    seerrRequests: (skip) => keyed(seerr, `/api/v1/request?take=${PAGE.seerr}&skip=${int(skip, 1e5)}&sort=added&filter=all`,
      limitMs.seerr, 8 * MB, reduceSeerrRequests),
    // token ist in auth.mjs gegen ein strenges Muster geprüft
    jellyfinMe: (token) => json(`${jellyfin.url}/Users/Me`,
      { headers: { Authorization: `MediaBrowser Token="${token}"`, Accept: 'application/json' }, timeout: limitMs.jellyfin, maxBytes: MB }, reduceMe),
  };
}

// ---- Seitenweise Abrufe -------------------------------------------------------------------------------------------

function unique(list, keyOf) {
  const seen = new Set();
  return list.filter((entry) => {
    const key = keyOf(entry);
    if (key === null) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Ganze SABnzbd-Schlange, danach erst der Verlauf: So geht ein Auftrag, der gerade wechselt, nicht verloren. */
export async function loadSab(up) {
  const slots = [];
  let first = null;
  for (let page = 0, start = 0; page < 20; page++) {
    const part = await up.sabQueue(start);
    first = first || part;
    slots.push(...part.slots);
    start += part.received;
    if (!part.received || start >= (part.total ?? (part.received < PAGE.sab ? 0 : Infinity))) break;
  }
  return {
    paused: first.paused,
    bytesPerSecond: first.paused ? 0 : first.bytesPerSecond,
    queue: unique(slots, (s) => s.id),
    history: unique(await up.sabHistory(), (s) => s.id),
  };
}

export async function loadArr(call) {
  const records = [];
  for (let page = 1, count = 0; page <= 25; page++) {
    const part = await call(page);
    records.push(...part.records);
    count += part.received;
    if (!part.received || count >= part.total) break;
  }
  return unique(records, (r) => r.recordId);
}

export async function loadSeerr(up) {
  const requests = [];
  for (let page = 0, skip = 0; page < 20; page++) {
    const part = await up.seerrRequests(skip);
    requests.push(...part.requests);
    skip += part.received;
    if (!part.received || skip >= (part.total ?? (part.received < PAGE.seerr ? 0 : Infinity))) break;
  }
  return requests;
}

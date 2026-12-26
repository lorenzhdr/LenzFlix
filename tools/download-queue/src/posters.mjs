// Poster der aktuellen Liste, kleiner Speicher-Cache. Die Seite kennt nur undurchsichtige IDs.

const MAX_BYTES = 12 * 1024 * 1024;
const TTL_MS = 6 * 3600 * 1000;
const RETRY_MS = 60 * 1000;

export function createPosters({ upstream, now }) {
  let current = new Map(); // opake ID → { kind, titleId }
  const cache = new Map(); // opake ID → { type, body, until }, body null = zuletzt gescheitert
  const running = new Map();
  let bytes = 0;

  function drop(id) {
    const hit = cache.get(id);
    if (!hit) return;
    bytes -= hit.body ? hit.body.length : 0;
    cache.delete(id);
  }

  function store(id, entry) {
    drop(id);
    cache.set(id, entry);
    bytes += entry.body ? entry.body.length : 0;
    while (bytes > MAX_BYTES || cache.size > 1000) drop(cache.keys().next().value);
  }

  async function load(id, { kind, titleId }) {
    let entry;
    try {
      const { type, body } = await (kind === 'movie' ? upstream.radarrPoster(titleId) : upstream.sonarrPoster(titleId));
      entry = { type, body: body.length ? body : null, until: now() + (body.length ? TTL_MS : RETRY_MS) };
    } catch {
      entry = { type: '', body: null, until: now() + RETRY_MS };
    }
    store(id, entry);
    return entry;
  }

  return {
    setCurrent(map) { current = map; },
    /** @returns {Promise<{type: string, body: Buffer}|null>} */
    async get(id) {
      const title = current.get(id);
      if (!title) return null;
      let entry = cache.get(id);
      if (entry && entry.until > now()) {
        cache.delete(id); // ans Ende rücken, verdrängt wird das am längsten ungenutzte Bild
        cache.set(id, entry);
      } else {
        if (!running.has(id)) running.set(id, load(id, title).finally(() => running.delete(id)));
        entry = await running.get(id);
      }
      return entry.body ? entry : null;
    },
  };
}

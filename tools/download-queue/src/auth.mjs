// Anmeldung: Jellyfin entscheidet, ob ein Token gilt. Gemerkt wird nur der SHA-256 des Tokens, nie das Token selbst.
import { createHash } from 'node:crypto';
import { codeOf } from './errors.mjs';

const FRESH_MS = 60 * 1000;
const BRIDGE_MS = 10 * 60 * 1000;
const DENIED_MS = 30 * 1000;
const MAX_ENTRIES = 500;
const MAX_PARALLEL = 8; // gilt nur für unbekannte Token

/** Token aus `MediaBrowser Key="Wert", …, Token="…"`. Alles andere (auch Query, X-Emby-Token, Bearer) gilt nicht. */
export function tokenFrom(header) {
  if (typeof header !== 'string' || header.length > 2048 || !/^MediaBrowser /i.test(header)) return null;
  const pair = /[ ,]*([A-Za-z]+)="([^"]*)"/y;
  pair.lastIndex = 'MediaBrowser '.length;
  let token = null;
  while (pair.lastIndex < header.length) {
    const m = pair.exec(header);
    if (!m) return null;
    if (m[1].toLowerCase() !== 'token') continue;
    if (token !== null || !/^[A-Za-z0-9_-]{8,256}$/.test(m[2])) return null;
    token = m[2];
  }
  return token;
}

function put(map, key, value) {
  map.delete(key);
  map.set(key, value);
  if (map.size > MAX_ENTRIES) map.delete(map.keys().next().value);
}

/** Antwort von check(): { userId } oder { error: 'unauthorized' | 'auth-unavailable' | 'busy' } */
export function createAuth({ upstream, now, log }) {
  // Getrennte Speicher, damit massenhaft falsche Token keine gültigen Anmeldungen verdrängen.
  const good = new Map();   // Hash → { userId, at }
  const denied = new Map(); // Hash → gesperrt bis
  const running = new Map();
  let strangers = 0;
  let down = false;

  async function verify(token, key) {
    try {
      const userId = await upstream.jellyfinMe(token);
      put(good, key, { userId, at: now() });
      if (down) log('jellyfin: ok');
      down = false;
      return { userId };
    } catch (err) {
      const status = err.status || 0;
      // 400: Token gehört zu keinem Benutzer (z. B. ein API-Schlüssel)
      if (status === 400 || status === 401 || status === 403) {
        good.delete(key);
        put(denied, key, now() + DENIED_MS);
        return { error: 'unauthorized' };
      }
      if (!down) log(`jellyfin: ${codeOf(err)}`);
      down = true;
      // Überbrückt wird nur, wenn Jellyfin selbst nicht richtig antwortet (Netz, 5xx, kein brauchbares JSON).
      const entry = good.get(key);
      if (entry && (status === 0 || status >= 500) && now() - entry.at < BRIDGE_MS) return { userId: entry.userId };
      return { error: 'auth-unavailable' };
    }
  }

  return {
    async check(header) {
      const token = tokenFrom(header);
      if (!token) return { error: 'unauthorized' };
      const key = createHash('sha256').update(token).digest('hex');
      if (denied.get(key) > now()) return { error: 'unauthorized' };
      const entry = good.get(key);
      if (entry && now() - entry.at < FRESH_MS) return { userId: entry.userId };
      if (!running.has(key)) {
        // Bekannte Zuschauer brauchen keinen freien Platz, sonst könnten fremde Token sie aussperren.
        const stranger = entry ? 0 : 1;
        if (stranger && strangers >= MAX_PARALLEL) return { error: 'busy' };
        strangers += stranger;
        running.set(key, verify(token, key).finally(() => { running.delete(key); strangers -= stranger; }));
      }
      return running.get(key);
    },
  };
}

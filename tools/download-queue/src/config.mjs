// Konfiguration aus Umgebungsvariablen. Fehlermeldungen nennen nur den Namen der Variablen, nie ihren Wert.
import { isAbsolute } from 'node:path';

export class ConfigError extends Error {}

const text = (env, name) => String(env[name] ?? '').trim();

export function readPort(env) {
  const raw = text(env, 'PORT') || '8095';
  const port = Number(raw);
  if (!/^\d{1,5}$/.test(raw) || port < 1 || port > 65535) throw new ConfigError('PORT muss eine Zahl von 1 bis 65535 sein.');
  return port;
}

export function readHost(env) {
  const host = text(env, 'HOST') || '0.0.0.0';
  if (!/^[A-Za-z0-9.:_-]{1,253}$/.test(host)) throw new ConfigError('HOST ist ungültig.');
  return host;
}

function readUrl(env, name, fallback) {
  let url;
  try { url = new URL(text(env, name) || fallback); } catch { throw new ConfigError(`${name} ist keine gültige Adresse.`); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new ConfigError(`${name} muss mit http:// oder https:// beginnen.`);
  if (url.username || url.password || url.search || url.hash) throw new ConfigError(`${name} darf weder Anmeldedaten noch ? oder # enthalten.`);
  return (url.origin + url.pathname).replace(/\/+$/, '');
}

function readKey(env, name, required) {
  const key = text(env, name);
  if (!key) {
    if (required) throw new ConfigError(`${name} fehlt.`);
    return null;
  }
  // Seerr-Schlüssel sind Base64, deshalb auch + / =
  if (!/^[A-Za-z0-9_+/=.-]{8,256}$/.test(key)) throw new ConfigError(`${name} enthält unerlaubte Zeichen oder hat eine falsche Länge.`);
  return key;
}

function readFilePath(env, name) {
  const file = text(env, name);
  if (!file) return null;
  if (!isAbsolute(file) || /\p{Cc}/u.test(file)) throw new ConfigError(`${name} muss ein absoluter Pfad sein.`);
  return file;
}

/**
 * Pflicht ist nur der Schlüssel von SABnzbd. Radarr, Sonarr und Seerr sind ohne Schlüssel einfach aus (key: null),
 * die Statusdatei des Hilfsskripts ohne Pfad (file: null).
 * @param {Record<string, string|undefined>} env
 */
export function loadConfig(env) {
  return {
    port: readPort(env),
    host: readHost(env),
    sab: { url: readUrl(env, 'SABNZBD_URL', 'http://gluetun:8080'), key: readKey(env, 'SABNZBD_API_KEY', true) },
    radarr: { url: readUrl(env, 'RADARR_URL', 'http://radarr:7878'), key: readKey(env, 'RADARR_API_KEY', false) },
    sonarr: { url: readUrl(env, 'SONARR_URL', 'http://sonarr:8989'), key: readKey(env, 'SONARR_API_KEY', false) },
    seerr: { url: readUrl(env, 'SEERR_URL', 'http://seerr:5055'), key: readKey(env, 'SEERR_API_KEY', false) },
    jellyfin: { url: readUrl(env, 'JELLYFIN_URL', 'http://jellyfin:8096') },
    helper: { file: readFilePath(env, 'HELPER_STATUS_FILE') },
  };
}

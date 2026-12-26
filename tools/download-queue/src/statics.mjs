// Statische Dateien: einmal beim Start eingelesen, danach nur noch Nachschlagen in einer festen Liste.
// Der Pfad einer Anfrage erreicht das Dateisystem nie.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const FRESH = 'no-cache';
const LONG = 'public, max-age=604800';
const TYPES = {
  html: ['text/html; charset=utf-8', FRESH],
  js: ['text/javascript; charset=utf-8', FRESH],
  css: ['text/css; charset=utf-8', FRESH],
  txt: ['text/plain; charset=utf-8', LONG],
  svg: ['image/svg+xml', LONG],
  woff2: ['font/woff2', LONG],
};

/** @returns {Map<string, {body: Buffer, type: string, cache: string, etag: string}>} Dateiname → Inhalt */
export function loadStatics(dir) {
  const files = new Map();
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const match = /^[A-Za-z0-9][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)*\.([a-z0-9]+)$/.exec(entry.name);
    if (!entry.isFile() || !match || !Object.hasOwn(TYPES, match[1])) continue;
    const body = readFileSync(join(dir, entry.name));
    const [type, cache] = TYPES[match[1]];
    files.set(entry.name, { body, type, cache, etag: `"${createHash('sha256').update(body).digest('hex').slice(0, 32)}"` });
  }
  return files;
}

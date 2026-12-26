import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const SRC = resolve(ROOT, 'charts-worker/public/lenzflix-stats');
const DEST = resolve(ROOT, 'tools/download-queue/public');
const SHARED = /^(common\.(js|css)|LICENSE-.*|.*\.(woff2|svg))$/;
const files = readdirSync(SRC).filter((n) => SHARED.test(n));

/** Bytes als latin1; bei Textdateien ohne CR: Git (core.autocrlf) darf Quelle und Kopie verschieden auschecken. */
function bytes(dir, name) {
  const s = readFileSync(resolve(dir, name)).toString('latin1');
  return name.endsWith('.woff2') ? s : s.replace(/\r\n/g, '\n');
}

describe('Gemeinsame Dateien der Downloads-Seite (Kopien aus „Meine Statistik“)', () => {
  it('die Quelle enthält Modul, Stylesheet, Schriften, Lizenzen und Logos', () => {
    expect(files).toEqual(expect.arrayContaining(['common.js', 'common.css', 'lenzflix.svg', 'LICENSE-Inter.txt', 'inter-latin-wght-normal.woff2']));
  });

  it.each(files)('%s ist gleich (sonst npm run build)', (name) => {
    expect(existsSync(resolve(DEST, name))).toBe(true);
    expect(bytes(DEST, name) === bytes(SRC, name)).toBe(true);
  });

  it('keine veralteten Kopien, die es in der Quelle nicht mehr gibt', () => {
    expect(readdirSync(DEST).filter((n) => SHARED.test(n) && !files.includes(n))).toEqual([]);
  });

  it.each([['Statistik', SRC], ['Downloads', DEST]])('index.html (%s) lädt common vor app', (_, dir) => {
    const html = readFileSync(resolve(dir, 'index.html'), 'utf8');
    const at = (re) => html.search(re);
    const css = at(/<link[^>]*href="common\.css"/);
    const js = at(/<script[^>]*src="common\.js"/);
    expect(css).toBeGreaterThan(-1);
    expect(at(/<link[^>]*href="app\.css"/)).toBeGreaterThan(css);
    expect(js).toBeGreaterThan(-1);
    expect(at(/<script[^>]*src="app\.js"/)).toBeGreaterThan(js);
  });
});

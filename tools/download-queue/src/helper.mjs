// Statusdatei eines optionalen Hilfsskripts, das hängende Importe selbst abarbeitet. Der Dienst liest sie nur.
import { open } from 'node:fs/promises';
import { UpstreamError } from './errors.mjs';
import { reduceHelper } from './reduce.mjs';

const MAX_BYTES = 256 * 1024;

/** Fehler tragen nur einen Kurzcode, nie den Pfad oder den Inhalt. */
export async function loadHelper(file) {
  let handle;
  try {
    handle = await open(file, 'r');
    const info = await handle.stat();
    if (!info.isFile()) throw new UpstreamError('format');
    if (info.size > MAX_BYTES) throw new UpstreamError('too-large');
    const text = await handle.readFile('utf8');
    let data;
    try { data = JSON.parse(text); } catch { throw new UpstreamError('format'); }
    return reduceHelper(data);
  } catch (err) {
    if (err instanceof UpstreamError) throw err;
    throw new UpstreamError(err?.code === 'ENOENT' ? 'missing' : 'unreadable');
  } finally {
    await handle?.close().catch(() => {});
  }
}

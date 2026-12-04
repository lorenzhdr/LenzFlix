// LenzFlix: „Neu hinzugefügt“-Listen mehrerer Bibliotheken zusammenführen. Ohne Importe und Chromium-53-tauglich:
// genutzt von den Startseiten-Zeilen (rows/sources.js) und vom TV-Zusatzskript (tvlatest/tvlatest.js).

const validTime = (s) => {
  const t = Date.parse(s);
  return Number.isFinite(t) && t > 0 ? t : null;
};

/**
 * Führt die „Neu hinzugefügt“-Listen mehrerer Bibliotheken zusammen. Jellyfin liefert pro Bibliothek (mit ParentId)
 * bereits sinnvoll gruppiert; ohne ParentId würde es vor dem Gruppieren begrenzen. Datumsschlüssel: Series
 * `DateLastMediaAdded`, Season unbekannt, sonst `DateCreated`. Unbekannte Werte erben den Vorgänger, der effektive
 * Schlüssel steigt je Liste nie, so bleibt Jellyfins Reihenfolge je Bibliothek erhalten. Dedupe nach Id.
 */
export function mergeLatest(lists, limit) {
  if (lists.length === 1) return lists[0].slice(0, limit);
  const all = [];
  lists.forEach((list, li) => {
    let prev = Infinity;
    list.forEach((item, pos) => {
      let t = null;
      if (item.Type === 'Series') t = validTime(item.DateLastMediaAdded);
      else if (item.Type !== 'Season') t = validTime(item.DateCreated);
      prev = Math.min(t ?? Infinity, prev);
      all.push({ item, eff: prev, pos, li });
    });
  });
  all.sort((a, b) => (b.eff === a.eff ? 0 : b.eff > a.eff ? 1 : -1) || a.pos - b.pos || a.li - b.li);
  const seen = new Set();
  const out = [];
  for (const { item } of all) {
    if (item.Id != null) {
      if (seen.has(item.Id)) continue;
      seen.add(item.Id);
    }
    out.push(item);
    if (out.length >= limit) break;
  }
  return out;
}

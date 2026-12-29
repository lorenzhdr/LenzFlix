// Aus den eingedampften Ständen aller Quellen wird die Antwort der Seite. Die Ausgabe entsteht Feld für Feld neu.
// SABnzbd bestimmt Reihenfolge und Fortschritt, Radarr/Sonarr liefern Titel und Importstand (nzo_id = downloadId).

const MIN = 60 * 1000;
const FAILED_VISIBLE = 30 * MIN; // so lange bleibt ein defekter Download sichtbar
const SPEED_MAX_AGE = MIN;       // ältere SABnzbd-Stände geben keine Zeiten und keine Geschwindigkeit mehr her
const IMPORT_MAX_AGE = 30 * MIN; // länger gilt „wird einsortiert“ nicht, wenn die Quelle dazu schweigt
const HELPER_MAX_AGE = 120 * MIN; // ist die Statusdatei älter, arbeitet das Hilfsskript nicht
const MINE_MAX_AGE = 24 * 60 * MIN; // ältere Anfragenlisten gelten als fehlend
const MEMORY_AGE = 60 * MIN;
const MEMORY_MAX = 5000;
const MAX_SECONDS = 365 * 86400;
const ORDER = ['downloading', 'unpacking', 'importing', 'fixing', 'fixing-later', 'awaiting-title', 'review', 'failed', 'paused', 'waiting'];
const PP_STATES = ['queued', 'quickcheck', 'verifying', 'repairing', 'fetching', 'extracting', 'running', 'moving'];
const LOADING = ['downloading', 'fetching', 'checking'];

const percent = (bytes, left) => (bytes > 0 ? Math.max(0, Math.min(100, Math.round((1 - left / bytes) * 1000) / 10)) : 0);
const iso = (ms) => new Date(ms).toISOString();

/** Fasst alle Datensätze eines Auftrags zusammen: Ein Staffelpaket steht bei Sonarr einmal je Folge in der Liste. */
function groupRecords(records) {
  const groups = new Map();
  for (const r of records) {
    const key = r.jobId || (r.recordId !== null ? `${r.entry.kind}#${r.recordId}` : null);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  return [...groups].map(([key, list]) => {
    const { entry } = list[0];
    const own = list.filter((r) => r.entry.titleId === entry.titleId && r.entry.kind === entry.kind);
    const seasons = [...new Set(own.map((r) => r.season).filter((n) => n !== null))];
    const episodes = [...new Set(own.map((r) => r.episode).filter((n) => n !== null))].sort((a, b) => a - b);
    // Ältere Sonarr-Versionen nennen je Folge die Größe des ganzen Pakets, neuere teilen sie auf die Folgen auf:
    // lauter gleiche Werte → einer davon, sonst die Summe. Nur ein Rückfall, normal zählt SABnzbds Größe.
    const total = (field) => (own.every((r) => r.size === own[0].size && r.left === own[0].left)
      ? own[0][field] : own.reduce((sum, r) => sum + r[field], 0));
    const bytes = Math.round(total('size'));
    return {
      id: key,
      status: list[0].status,
      stage: ['failed', 'stuck', 'importing'].find((s) => list.some((r) => r.stage === s)) || null,
      finished: list.some((r) => r.finished),
      bytes,
      left: Math.min(bytes, Math.round(total('left'))),
      meta: {
        ...entry,
        seasons,
        // Über mehrere Staffeln hinweg wären bloße Folgennummern mehrdeutig.
        season: seasons.length === 1 ? seasons[0] : null,
        episodes: seasons.length === 1 ? episodes : [],
        episodeKeys: own.map((r) => `${r.season}x${r.episode}`),
      },
    };
  });
}

/** Stand des Hilfsskripts oder null, wenn es fehlt, unlesbar oder veraltet ist: Dann arbeitet niemand die Hänger ab. */
function helperState(source, time) {
  return source.data && !source.failed && Math.abs(time - source.data.at) <= HELPER_MAX_AGE ? source.data : null;
}

/** Status eines fertig geladenen Auftrags, den Radarr/Sonarr noch führen. */
function importStatus(group, helper) {
  const state = helper?.jobs.get(group.id);
  if (state === 'manual') return 'review'; // auch wenn Radarr/Sonarr selbst nichts melden
  if (group.stage !== 'stuck') return 'importing';
  if (!helper) return 'review';
  if (state === 'title') return 'awaiting-title';
  return state === 'later' || helper.busy.has(group.meta.kind) ? 'fixing-later' : 'fixing';
}

function sameContent(a, b) {
  return a.kind === b.kind && a.titleId === b.titleId
    && (a.kind === 'movie' || a.episodeKeys.some((k) => b.episodeKeys.includes(k)));
}

/** Alle Anfragen zu einem Titel. Serie: gleiche Staffel; hat die niemand angefragt, gelten alle Anfragen der Serie. */
function requestsFor(meta, requests) {
  const hits = requests.filter((r) => {
    if (r.kind !== meta.kind) return false;
    if (meta.kind === 'series' && r.tvdbId && meta.tvdbId) return r.tvdbId === meta.tvdbId;
    return !!r.tmdbId && r.tmdbId === meta.tmdbId;
  });
  if (meta.kind === 'movie') return hits;
  const bySeason = hits.filter((r) => r.seasons.some((s) => meta.seasons.includes(s)));
  return bySeason.length ? bySeason : hits;
}

/** @param {{ opaque: (scope: string, value: string) => string }} deps opaque: HMAC mit Prozess-Schlüssel */
export function createModel({ opaque }) {
  // Zuordnung Auftrag → Titel. Überlebt Ausfälle von Radarr/Sonarr und deren Aufräumen nach einem defekten Download.
  const memory = new Map();
  let held = []; // Radarr/Sonarr-Aufträge vom letzten Mal, als SABnzbd noch antwortete

  function remember(groups, sab, time) {
    for (const g of groups) {
      const known = memory.get(g.id) || { failedAt: null, superseded: false, bytes: 0 };
      memory.set(g.id, Object.assign(known, { meta: g.meta, seenAt: time }));
    }
    if (sab) for (const s of [...sab.queue, ...sab.history]) { const m = memory.get(s.id); if (m) m.seenAt = time; }
    for (const [id, m] of memory) if (time - m.seenAt > MEMORY_AGE) memory.delete(id);
    for (const id of memory.keys()) { if (memory.size <= MEMORY_MAX) break; memory.delete(id); }
  }

  const metaOf = (id) => memory.get(id)?.meta || null;

  /** Merkt sich den Zeitpunkt des Scheiterns; true, solange der Defekt noch gezeigt werden soll. */
  function failedRecently(id, endedAt, time) {
    const m = memory.get(id);
    if (!m) return false;
    if (m.failedAt === null) m.failedAt = endedAt || time;
    return !m.superseded && time - m.failedAt < FAILED_VISIBLE;
  }

  /** Aufträge aus der SABnzbd-Schlange, in deren Reihenfolge. */
  function queueJobs(sab, stages, time) {
    const done = new Set(sab.history.map((h) => h.id)); // der Verlauf wird später gelesen und gilt deshalb vor der Schlange
    const slots = sab.queue.filter((s) => !done.has(s.id));
    // Manche Fassungen melden bei globaler Pause jeden Auftrag als pausiert: Dann ist keiner einzeln angehalten.
    const allPaused = sab.paused && slots.every((s) => s.force || s.status === 'paused');
    const jobs = slots.map((s) => {
      const failed = stages.get(s.id) === 'failed' && failedRecently(s.id, 0, time);
      const paused = s.status === 'paused' && !allPaused;
      return { id: s.id, slot: s, bytes: s.bytes, left: s.left, progress: percent(s.bytes, s.left), status: failed ? 'failed' : paused ? 'paused' : 'waiting' };
    });
    // SABnzbd lädt praktisch immer nur einen Auftrag. Der Status „Downloading“ bleibt aber auch an angefangenen
    // Aufträgen hängen, die jemand nach hinten geschoben hat – deshalb zählt nur der vorderste.
    const loads = (j) => j.status === 'waiting' && LOADING.includes(j.slot.status);
    // Aufträge mit der Priorität „Force“ laden auch bei globaler Pause weiter.
    const running = jobs.find((j) => loads(j) && (!sab.paused || j.slot.force));
    if (running) running.status = 'downloading';
    const halted = sab.paused && !running && jobs.find((j) => j.status === 'waiting' && j.progress > 0);
    if (halted) halted.status = 'paused';
    return jobs;
  }

  function historyJobs(sab, byId, helper, time) {
    const jobs = [];
    for (const h of sab.history) {
      const group = byId.get(h.id);
      const job = { id: h.id, bytes: h.bytes, left: 0, progress: 100 };
      if (h.status === 'failed' || group?.stage === 'failed') {
        if (failedRecently(h.id, h.status === 'failed' ? h.endedAt : 0, time)) jobs.push({ ...job, progress: 0, status: 'failed' });
      } else if (h.status === 'completed') {
        // Nur solange Radarr/Sonarr den Auftrag noch führt, danach ist er in der Bibliothek.
        if (group) jobs.push({ ...job, status: importStatus(group, helper) });
      } else if (PP_STATES.includes(h.status)) {
        jobs.push({ ...job, status: h.status === 'moving' ? 'importing' : 'unpacking' });
      }
    }
    return jobs;
  }

  /** Radarr/Sonarr-Einträge, die SABnzbd nicht (mehr) kennt: nur, wenn sie gerade importiert werden oder hängen. */
  function importJobs(sab, groups, helper) {
    const known = new Set([...sab.queue, ...sab.history].map((s) => s.id));
    const isOpen = (g) => g.finished && g.stage !== 'failed' && (g.stage || importStatus(g, helper) === 'review');
    return groups.filter((g) => !known.has(g.id) && isOpen(g))
      .map((g) => ({ id: g.id, bytes: g.bytes, left: 0, progress: 100, status: importStatus(g, helper) }));
  }

  /** Rückfall ohne jeden SABnzbd-Stand: Größe und Fortschritt aus Radarr/Sonarr. */
  function fallbackJobs(groups, helper, time) {
    const jobs = [];
    for (const g of groups) {
      const job = { id: g.id, bytes: g.bytes, left: g.left, progress: percent(g.bytes, g.left) };
      if (g.stage === 'failed' || g.status === 'failed') {
        if (failedRecently(g.id, 0, time)) jobs.push({ ...job, left: 0, status: 'failed' });
      } else if (g.finished) jobs.push({ ...job, left: 0, progress: 100, status: importStatus(g, helper) });
      else jobs.push({ ...job, status: g.status === 'paused' ? 'paused' : 'waiting', loads: g.status === 'downloading' && g.left < g.bytes });
    }
    // „downloading“ steht hier an jedem Auftrag der Schlange, geladen wird aber nur einer: der erste angefangene.
    const front = jobs.find((j) => j.loads);
    if (front) front.status = 'downloading';
    return jobs;
  }

  /** Defekte bleiben auch dann sichtbar, wenn Radarr/Sonarr sie schon aus dem Verlauf geräumt haben. */
  function lingeringFailures(jobs, sab, stages, time) {
    const seen = new Set(jobs.map((j) => j.id));
    const forget = (id) => { const m = memory.get(id); if (m && stages.get(id) !== 'failed') Object.assign(m, { failedAt: null, superseded: false }); };
    for (const j of jobs) {
      const m = memory.get(j.id);
      if (j.status !== 'failed') forget(j.id); // derselbe Auftrag läuft wieder
      else if (m) m.bytes = j.bytes;
    }
    // Fertig nach dem Defekt: ein neuer Versuch. Früher fertig: Radarr/Sonarr haben den Inhalt nachträglich verworfen.
    if (sab) for (const h of sab.history) if (h.status === 'completed' && h.endedAt > (memory.get(h.id)?.failedAt ?? Infinity)) forget(h.id);
    const out = [];
    for (const [id, m] of memory) {
      if (m.failedAt !== null && !seen.has(id) && failedRecently(id, 0, time)) out.push({ id, bytes: m.bytes, left: 0, progress: 0, status: 'failed' });
    }
    return out;
  }

  /** „Wird einsortiert“ verschwindet nach einer Weile, wenn die Quelle, die das Ende melden würde, nicht antwortet. */
  function dropOldImports(jobs, silentFor) {
    return jobs.filter((j) => j.status !== 'importing' || !metaOf(j.id) || silentFor(metaOf(j.id).kind) < IMPORT_MAX_AGE);
  }

  /** Blendet Defekte aus, für die es inzwischen einen neuen Auftrag gibt; von mehreren Defekten bleibt der jüngste. */
  function dropSuperseded(jobs, sab) {
    const alive = jobs.filter((j) => j.status !== 'failed').map((j) => ({ meta: metaOf(j.id), at: Infinity }));
    if (sab) for (const h of sab.history) if (h.status === 'completed') alive.push({ meta: metaOf(h.id), at: h.endedAt });
    const failed = jobs.filter((j) => j.status === 'failed').sort((a, b) => memory.get(b.id).failedAt - memory.get(a.id).failedAt);
    for (const job of failed) {
      const m = memory.get(job.id);
      if (alive.some((o) => o.meta && o.at > m.failedAt && sameContent(o.meta, m.meta))) m.superseded = true;
      else alive.push({ meta: m.meta, at: Infinity });
    }
    return jobs.filter((j) => j.status !== 'failed' || !memory.get(j.id).superseded);
  }

  /**
   * @param {object} sources Quellen aus poll.mjs
   * @param {number|null} speed geglättete Geschwindigkeit in Bytes/s
   * @param {string} userId normalisierte Jellyfin-ID des Zuschauers
   * @returns {{ body: object, posters: Map<string, {kind: string, titleId: number}> }}
   */
  function build({ sources, speed, userId, time }) {
    const { radarr, sonarr, seerr } = sources;
    const sab = sources.sab.data;
    let groups = groupRecords([...(radarr.data || []), ...(sonarr.data || [])]);
    const sabLive = !!sab && !sources.sab.failed && time - sources.sab.at <= SPEED_MAX_AGE;
    if (sabLive || !sab) held = groups;
    else {
      // Ohne SABnzbd leeren Radarr/Sonarr ihre Liste, obwohl sich nichts geändert hat: Der letzte Stand gilt weiter.
      const ids = new Set(groups.map((g) => g.id));
      groups = [...groups, ...held.filter((g) => !ids.has(g.id))];
    }
    const byId = new Map(groups.map((g) => [g.id, g]));
    const stages = new Map(groups.map((g) => [g.id, g.stage]));
    const helper = helperState(sources.helper, time);
    remember(groups, sab, time);

    const found = sab
      ? [...queueJobs(sab, stages, time), ...historyJobs(sab, byId, helper, time), ...importJobs(sab, groups, helper)]
      : fallbackJobs(groups, helper, time);
    const silentFor = (kind) => {
      const arr = kind === 'movie' ? radarr : sonarr;
      return Math.max(arr.failed ? time - arr.at : 0, sab && !sabLive ? time - sources.sab.at : 0);
    };
    const jobs = dropOldImports(dropSuperseded([...found, ...lingeringFailures(found, sab, stages, time)], sab), silentFor);
    const requests = seerr.data && !(seerr.failed && time - seerr.at > MINE_MAX_AGE) ? seerr.data : null;

    // Zeiten: kumulativ über alle nicht angehaltenen Aufträge, gerechnet ab dem Stand von SABnzbd.
    const fresh = !!sab && !sab.paused && time - sources.sab.at <= SPEED_MAX_AGE;
    const rate = fresh && speed >= 1024 ? speed : null;
    const running = [...jobs.filter((j) => j.status === 'downloading'), ...jobs.filter((j) => j.status === 'waiting')];
    let ahead = 0;
    for (const job of running) {
      const start = ahead / rate;
      ahead += job.left;
      const end = ahead / rate;
      if (rate === null || end > MAX_SECONDS) continue;
      job.secondsLeft = Math.ceil(end);
      if (job.status === 'waiting') job.startsAt = iso(sources.sab.at + start * 1000);
    }

    // Einzeln angehaltene Aufträge ohne Fortschritt stehen bei den Wartenden, angefangene bei den aktiven.
    const isWaiting = (j) => j.status === 'waiting' || (j.status === 'paused' && j.progress === 0);
    const waiting = jobs.filter(isWaiting);
    const active = jobs.filter((j) => !isWaiting(j)).sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status));

    const posters = new Map();
    const items = [...active, ...waiting].map((job, i) => {
      const meta = metaOf(job.id);
      let poster = null;
      if (meta && meta.hasPoster) {
        poster = opaque('poster', `${meta.kind}:${meta.titleId}`);
        posters.set(poster, { kind: meta.kind, titleId: meta.titleId });
      }
      return {
        id: opaque('item', job.id),
        kind: meta ? meta.kind : 'other',
        title: meta ? meta.title : 'Weiterer Download',
        year: meta ? meta.year : null,
        season: meta ? meta.season : null,
        episodes: meta ? meta.episodes : [],
        status: job.status,
        progress: job.progress,
        bytes: job.bytes,
        secondsLeft: job.secondsLeft ?? null,
        startsAt: job.startsAt ?? null,
        position: i >= active.length ? i - active.length + 1 : null,
        poster,
        mine: !!(meta && userId && requests && requestsFor(meta, requests).some((r) => r.user === userId)),
      };
    });

    const notes = [];
    if (sources.sab.stale()) notes.push('downloads-stale');
    if (radarr.stale() || sonarr.stale()) notes.push('titles-stale');
    if (seerr.enabled && !requests) notes.push('mine-unavailable');

    // Ohne SABnzbd-Stand zählt der jüngste Stand der Quelle, aus der die Liste stammt.
    const updated = sab ? sources.sab.at : items.length ? Math.max(radarr.at || 0, sonarr.at || 0) : null;
    const open = jobs.filter((j) => j.status !== 'failed');
    return {
      posters,
      body: {
        version: 1,
        updatedAt: updated === null ? null : iso(updated),
        notes,
        totals: {
          count: items.length,
          active: active.length,
          waiting: waiting.length,
          bytesLeft: open.reduce((sum, j) => sum + j.left, 0),
          bytesPerSecond: fresh ? sab.bytesPerSecond : 0,
          paused: !!sab && sab.paused,
          finishAt: rate !== null && running.length && ahead / rate <= MAX_SECONDS ? iso(sources.sab.at + (ahead / rate) * 1000) : null,
        },
        items,
      },
    };
  }

  return { build };
}

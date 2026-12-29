# LenzFlix „Downloads“ – Vertrag Dienst ⇄ Warteschlangen-Seite

Nur-Lese-Ansicht der laufenden und wartenden Downloads für angemeldete Jellyfin-Nutzer. Ein kleiner Dienst
(`tools/download-queue/`) läuft als Container neben den Download-Programmen und liefert Seite und API unter
`https://<jellyfin-domain>/lenzflix-queue/` aus. Kein Worker, kein KV: Die Daten sind live, die Schlüssel bleiben auf dem
eigenen Gerät. Einrichtung: `tools/download-queue/README.md`. Verwandt: `docs/stats-api.md`.

## Routen
| Pfad | Anmeldung | Inhalt |
|---|---|---|
| `/lenzflix-queue/` und Dateien daneben | nein | statische Seite (feste Dateiliste) |
| `/lenzflix-queue/api/queue` | ja | Warteschlange als JSON |
| `/lenzflix-queue/api/poster/<id>` | ja | Poster eines Titels der aktuellen Liste |
| `/healthz` | nein | Zustand des Dienstes, keine Daten |

- Nur `GET` und `HEAD`. Jede andere Methode ergibt auf jedem Pfad `405` und löst keinen Aufruf an ein anderes Programm aus.
- Anmeldung: Header `Authorization: MediaBrowser Token="<Jellyfin-AccessToken>"`. Kein Token in der URL, kein `X-Emby-Token`.
- Es gibt keine Parameter. Query und Body werden ignoriert, keine Eingabe gelangt in eine Upstream-URL.

## Antwort `200 application/json` von `api/queue`
```json
{
  "version": 1,
  "updatedAt": "2026-01-01T18:00:00.000Z",
  "notes": [],
  "totals": { "count": 2, "active": 1, "waiting": 1, "bytesLeft": 30000000000,
              "bytesPerSecond": 25000000, "paused": false, "finishAt": "2026-01-01T18:20:00.000Z" },
  "items": [
    { "id": "<opak>", "kind": "movie", "title": "Beispielfilm", "year": 2024, "season": null, "episodes": [],
      "status": "downloading", "progress": 41.5, "bytes": 12000000000, "secondsLeft": 280,
      "startsAt": null, "position": null, "poster": "<opak>", "mine": true },
    { "id": "<opak>", "kind": "series", "title": "Beispielserie", "year": 2021, "season": 2, "episodes": [1, 2, 3],
      "status": "waiting", "progress": 0, "bytes": 23000000000, "secondsLeft": 1200,
      "startsAt": "2026-01-01T18:04:40.000Z", "position": 1, "poster": "<opak>", "mine": false }
  ]
}
```
- `kind`: `movie`, `series` oder `other`. `other` ist ein Auftrag ohne Zuordnung, immer mit dem Titel „Weiterer Download“, ohne Jahr, Folgen und Poster.
- `status`: `downloading` (lädt), `waiting` (wartet), `unpacking` (wird geprüft/entpackt), `importing` (wird einsortiert), `fixing` (Import hängt, wird automatisch nachbearbeitet), `fixing-later` (ebenso, dauert länger), `awaiting-title` (wartet auf den offiziellen Folgentitel), `review` (Import hängt und muss manuell überprüft werden), `paused`, `failed` (Quelle defekt). Wann welcher Hänger-Status gilt: „Hängende Importe“. Nur `review` zeigt die Seite in der Warnfarbe.
- Reihenfolge: zuerst alles, was gerade in Arbeit ist, dann die Wartenden nach `position`.
- Ein Staffelpaket ist **ein** Eintrag mit allen Folgen in `episodes`. Einzeln geladene Folgen bleiben einzelne Einträge; nur die Seite fasst sie zusammen.
- `secondsLeft`, `startsAt` und `finishAt` sind Schätzungen aus der geglätteten Geschwindigkeit. Sie sind `null`, wenn die Schlange pausiert oder noch keine Geschwindigkeit bekannt ist.
- `failed` bleibt 30 Minuten sichtbar oder bis ein neuer Versuch auftaucht.
- Bei `paused` kann ein einzelner Auftrag trotzdem `downloading` sein (Priorität „Force“ in SABnzbd).
- `updatedAt`: Zeitpunkt des Standes der Schlange, `null`, wenn es noch keinen gibt.
- `id` und `poster` sind Zufallswerte pro Start des Dienstes und lassen sich nicht zurückrechnen.

### Hängende Importe
Ein **Hänger** ist ein fertig geladener Auftrag, für den Radarr/Sonarr `importBlocked` oder `trackedDownloadStatus: warning` melden (nicht bei
`importing`, `failed`, `failedPending`). Ein optionales Hilfsskript kann solche Hänger selbst abarbeiten und nach jedem Lauf eine Statusdatei
schreiben (`HELPER_STATUS_FILE`). Der Dienst liest sie höchstens alle 15 s, nur bei Zuschauern und nur bis 256 KB:
```json
{ "version": 1, "at": "2026-01-01T18:00:00.000Z", "busy": ["series"], "jobs": { "<downloadId, klein>": "auto" } }
```
- `at`: letzter Lauf. `busy`: `series` und/oder `movie`, wenn die zuständige App in diesem Lauf nicht geprüft werden konnte.
- `jobs`: `auto`, `later`, `title` oder `manual`; andere Werte gelten als `auto`. Titel, Release-Namen und Gründe gehören nicht hinein.

Für fertig geladene Aufträge, die Radarr/Sonarr noch führen, gilt der erste Treffer:

| Bedingung | `status` |
|---|---|
| Datei sagt `manual` (auch ohne Hänger) | `review` |
| kein Hänger | `importing` |
| Datei nicht eingerichtet, fehlt, ist unlesbar oder `at` weicht mehr als 2 h ab | `review` |
| Datei sagt `title` | `awaiting-title` |
| Datei sagt `later`, oder die Art steht in `busy` | `fixing-later` |
| sonst (`auto` oder nicht aufgeführt) | `fixing` |

Eine ungültige oder veraltete Datei zählt gar nicht, auch nicht mit `manual`. Probleme mit ihr stehen nur als Kurzcode im Log, nie in der Antwort.

### `notes`
| Wert | Bedeutung |
|---|---|
| `downloads-stale` | Das Download-Programm antwortet gerade nicht, gezeigt wird der letzte Stand von `updatedAt` |
| `titles-stale` | Radarr oder Sonarr antwortet nicht, neue Aufträge können als „Weiterer Download“ erscheinen |
| `mine-unavailable` | Seerr ist eingerichtet, liefert aber keine Anfragenliste (oder seit über 24 h keine neue), „Von dir“ fehlt. Ohne Seerr-Schlüssel gibt es diesen Hinweis nicht |

### „Von dir“ (`mine`)
Der Dienst vergleicht die Nutzer-ID aus `/Users/Me` mit `requestedBy.jellyfinUserId` der Seerr-Anfragen (ohne Bindestriche, klein).
Filme passen über die TMDB-ID, Serien über TVDB- oder TMDB-ID **und** die Staffel. Hat niemand diese Staffel angefragt, zählt sie für
alle, die die Serie angefragt haben. Abgelehnte Anfragen zählen nicht.

### Nie in einer Antwort
Namen oder IDs anderer Nutzer, Release-Namen, Indexer, Usenet-Anbieter, Dateipfade, interne Adressen, Schlüssel, Fehlertexte der
Programme. Die Antwort wird Feld für Feld neu aufgebaut, nie durchgereicht (Test mit Köder-Werten: `tests/queue-service*.test.js`).
Alle angemeldeten Konten sehen dieselben Titel, eine Filterung nach Bibliotheksrechten gibt es nicht.

## Fehler
| Status | Body | Bedeutung |
|---|---|---|
| 401 | `{"error":"unauthorized"}` | Token fehlt, ist ungültig oder widerrufen |
| 404 | `{"error":"not-found"}` | unbekannter Pfad oder Poster nicht in der aktuellen Liste |
| 405 | `{"error":"method-not-allowed"}` | andere Methode als `GET`/`HEAD` |
| 502 | `{"error":"auth-unavailable"}` | Jellyfin nicht erreichbar, Token noch unbekannt |
| 503 | `{"error":"busy"}` | zu viele gleichzeitige Prüfungen unbekannter Token (bekannte Zuschauer betrifft das nicht) |
| 500 | `{"error":"internal"}` | unerwarteter Fehler |

API-Antworten tragen `Cache-Control: no-store`, Poster `private, max-age=3600` mit `Vary: Authorization`.

## Upstreams (feste Liste, nur `GET`)
| Programm | Aufruf | frühestens alle |
|---|---|---|
| SABnzbd | `/api?mode=queue`, `/api?mode=history` | 5 s |
| Radarr, Sonarr | `/api/v3/queue`, `/api/v3/mediacover/<id>/poster-*.jpg` | 15 s, Poster nach Bedarf |
| Seerr | `/api/v1/request` | 60 s |
| Jellyfin | `/Users/Me` | je Token 60 s |

- Der SABnzbd-Schlüssel könnte auch schreiben. Deshalb baut nur `src/upstream.mjs` URLs, und ein Test vergleicht jeden Aufruf mit dieser Liste.
- Abgefragt wird nur, wenn jemand die Seite offen hat, und gemeinsam für alle Zuschauer.
- Fällt eine Quelle aus, bleibt ihr letzter Stand stehen.
- Token-Prüfung: Schlüssel im Speicher ist ein SHA-256 des Tokens. Ist Jellyfin nicht erreichbar, gilt ein bekanntes Token höchstens 10 min weiter. Bei 401/403 nie.

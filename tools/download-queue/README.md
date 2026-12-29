# Download-Warteschlange

Kleiner Nur-Lese-Dienst für die Seite „Downloads“ in LENZFLIX. Er fragt SABnzbd, Radarr, Sonarr und Seerr im Docker-Netz ab und
zeigt angemeldeten Jellyfin-Nutzern, was gerade geladen wird. Er kann nichts starten, anhalten oder löschen. Die Schlüssel bleiben auf dem Gerät.

```
Browser → Caddy (/lenzflix-queue/*) → frp-Tunnel → dieser Dienst → SABnzbd, Radarr, Sonarr, Seerr, Jellyfin
```

Vertrag der API: [`docs/queue-api.md`](../../docs/queue-api.md). Alle Werte in spitzen Klammern sind Platzhalter.

## 1. Dateien und Schlüssel

Diesen Ordner vollständig auf das NAS kopieren, z. B. nach `<docker-ordner>/lenzflix-queue/`. Dann dort:

```sh
cp .env.example .env
chmod 600 .env
```

Beim Eintragen helfen diese Fundorte: SABnzbd unter *Config → General → API Key*, Radarr und Sonarr unter *Settings → General → API Key*,
Seerr unter *Einstellungen → Allgemein*. Docker Compose liest die `.env` mit den Rechten des Nutzers, der `docker compose` aufruft.

### Umgebungsvariablen

| Variable | Standard | Pflicht | Bedeutung |
|---|---|---|---|
| `SABNZBD_API_KEY` | – | ja | API-Schlüssel (nicht der NZB-Schlüssel) |
| `RADARR_API_KEY` | – | nein | ohne ihn fehlen die Filmtitel |
| `SONARR_API_KEY` | – | nein | ohne ihn fehlen die Serientitel |
| `SEERR_API_KEY` | – | nein | ohne ihn fehlt nur „Von dir“ |
| `PORT` | `8095` | nein | Port im Container |
| `HOST` | `0.0.0.0` | nein | Adresse, auf der der Dienst lauscht |
| `SABNZBD_URL` | `http://gluetun:8080` | nein | SABnzbd hängt am Netz von Gluetun, deshalb dessen Name |
| `RADARR_URL` | `http://radarr:7878` | nein | |
| `SONARR_URL` | `http://sonarr:8989` | nein | |
| `SEERR_URL` | `http://seerr:5055` | nein | |
| `JELLYFIN_URL` | `http://jellyfin:8096` | nein | prüft die Anmeldung |
| `HELPER_STATUS_FILE` | – | nein | absoluter Pfad zur Statusdatei eines optionalen Hilfsskripts, siehe unten |

### Optionales Hilfsskript

Arbeitet bei dir ein eigenes Skript hängende Importe ab, kann es seinen Stand in eine Datei schreiben. Die Seite zeigt dann „Automatische
Nachbearbeitung nötig“ und warnt nur noch, wenn wirklich jemand ran muss. Ohne Datei gilt jeder Hänger als „muss manuell überprüft werden“,
ebenso, wenn der letzte Lauf über 2 Stunden her ist. Format: [`docs/queue-api.md`](../../docs/queue-api.md), „Hängende Importe“.

- Den **Ordner** einbinden, nicht die Datei: Das Skript ersetzt sie durch Umbenennen, eine einzeln eingebundene Datei bliebe auf dem alten Stand.
- Ordner und Datei müssen für den Nutzer `1000:10` lesbar sein. Der Dienst braucht keine Schreibrechte (`:ro`).

## 2. Docker-Netze

| Netz | Wofür |
|---|---|
| `tunnel` (extern, vorhanden) | Jellyfin und der frp-Client |
| `<arr-netz>` (extern, vorhanden) | Gluetun, Radarr, Sonarr, Seerr |

Namen anzeigen: `docker network ls`. Prüfen, in welchem Netz ein Container hängt:
`docker inspect -f '{{json .NetworkSettings.Networks}}' gluetun`. Liegen alle Programme in `tunnel`, reicht dieses eine Netz.

## 3. Compose-Dienst

`compose.example.yml` nach `compose.yml` kopieren und bei `name:` das `<arr-netz>` eintragen, oder den Dienst in eine vorhandene Datei übernehmen. Dann:

```sh
docker compose up -d --build
docker compose ps        # nach spätestens etwa einer Minute „healthy“
docker compose logs -f   # zeigt nur Kurzcodes, nie Schlüssel
```

Der Container läuft als Nutzer `1000:10`, ohne Schreibrechte, ohne Capabilities und mit Speicherlimit. Ein Port auf dem NAS ist nicht nötig,
weil der frp-Client den Dienst im Netz `tunnel` unter seinem Namen erreicht.

**SABnzbd lehnt ab (Hostname verification)?** Ohne SABnzbd-Benutzernamen akzeptiert es nur bekannte Hostnamen. Dann unter
*Config → Special → host_whitelist* den Namen `gluetun` ergänzen.

**Gluetun-Firewall:** Der Port der SABnzbd-Oberfläche (8080) muss für Container im selben Docker-Netz erreichbar sein. Erreichen Radarr und Sonarr
SABnzbd bereits über `gluetun:8080`, ist nichts zu tun.

## 4. frpc-Eintrag

In die vorhandene `frpc.toml` auf dem NAS (der frp-Client muss im Netz `tunnel` hängen):

```toml
[[proxies]]
name = "lenzflix-queue"
type = "tcp"
localIP = "lenzflix-queue"
localPort = 8095
remotePort = <freier-port>
```

Danach den frp-Client neu starten. Der `remotePort` darf auf dem Server nicht aus dem Internet erreichbar sein, nur Caddy braucht ihn:
in der `frps.toml` `proxyBindAddr = "127.0.0.1"` setzen (gilt für alle Tunnel dieses Servers) oder den Port in der Firewall sperren.

## 5. Caddy-Block

Im Block der Jellyfin-Domain, **vor** dem allgemeinen `reverse_proxy` zu Jellyfin:

```caddyfile
<jellyfin-domain> {
	@downloads path /lenzflix-queue /lenzflix-queue/*
	handle @downloads {
		encode gzip
		reverse_proxy <frps-adresse>:<freier-port>
	}

	handle {
		# vorhandener reverse_proxy zu Jellyfin
	}
}
```

Der Pfad bleibt erhalten (kein `handle_path`). Setzt der Proxy eine eigene Content-Security-Policy, muss sie `img-src blob:` und
`connect-src 'self'` erlauben. Der Dienst bringt sonst eine eigene strenge Policy mit. Anmelde-Header stehen nicht im Caddy-Protokoll, solange
`log_credentials` aus ist (Standard).

## 6. Menüpunkt im Theme

LENZFLIX ab 1.24.0, im Custom-CSS:

```css
:root { --lfx-queue-url: "/lenzflix-queue/"; }
```

Alternativ per JavaScript: `queueUrl: "/lenzflix-queue/"` in `window.LenzFlixConfig`.

## Prüfen

```sh
# Seite: 200
curl -sI https://<jellyfin-domain>/lenzflix-queue/ | head -1
# Daten ohne Anmeldung: 401
curl -s -o /dev/null -w '%{http_code}\n' https://<jellyfin-domain>/lenzflix-queue/api/queue
# Schreiben: 405
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://<jellyfin-domain>/lenzflix-queue/api/queue
```

## Aktualisieren

Ordner neu kopieren (die `.env` bleibt), dann `docker compose up -d --build`.

## Entwicklung

`node build/queue-dev.mjs` startet den echten Dienst mit erfundenen Daten auf `http://127.0.0.1:5181/lenzflix-queue/dev-login.html?theme=flix`.
`public/common.*`, Schriften und Logos sind Kopien aus `charts-worker/public/lenzflix-stats/` und werden von `npm run build` geschrieben.
Änderungen immer dort machen.

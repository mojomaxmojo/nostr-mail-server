# Deployment auf dem VPS (imap.li) — Centmin Mod Nginx + Podman

> **Inbetriebnahme Schritt für Schritt:** [RUNBOOK.md](RUNBOOK.md) (10 Schritte,
> mit Prüfung nach jedem Schritt, MX-Cutover ganz am Ende).

Diese Variante ersetzt die Upstream-Deployment-Dateien (`deploy/compose.yml` und
`deploy/Caddyfile`) für einen Server, auf dem **Nginx bereits läuft** und
**Podman** statt Docker installiert ist:

| Komponente | Wo | Was |
|------------|----|-----|
| Nginx (Centmin Mod) | Host, Ports 80/443 | liefert die statische Website aus `/home/nginx/domains/imap.li/public` und proxyt die API, den Relay und Blossom auf `127.0.0.1:3100` |
| `server` | Container (Podman) | API, SMTP-Eingang (Port 25→2525), Mailversand, Relay, Blossom |
| `postgres` | Container | Datenbank (Volume `postgres`) |
| `rspamd` + `redis` | Container | Spamfilter und dessen Speicher |
| `unbound` | Container | rekursiver DNS-Resolver für Rspamd und Server |

Es gibt **keinen `web`-Container (Caddy)** mehr: Caddy würde 80/443 belegen, die
dein Nginx schon für andere Projekte nutzt. Nginx übernimmt Caddys Aufgaben:

- statische Seiten (`web/dist`, gebaut als `<name>.html`)
- Reverse Proxy für `/account`, `/healthz`, `/.well-known/nostr.json`,
  `/nip05/*`, `/domains/*`, `/members/*`, `/admin/*` (API)
- `nostr.imap.li`: WebSocket-Relay `/`, Blossom `/upload`, `/<sha256>`,
  `/pin/<sha256>`, alles andere 404

**Wichtig:** Caddy holte im Upstream Zertifikate „on demand" für jede im
Admin-Panel verbundene Domain. Nginx kann das nicht. Deshalb gilt hier:
zusammengehörige Domains entweder mit eigenem Nginx-Vhost + Zertifikat auf
diesem Server betreiben (dann obige Blöcke je Hostname ergänzen) oder — empfohlen —
beim Verbinden im Admin-Panel `nip05: owner` wählen und in der Website der Domain
`/.well-known/nostr.json` auf `https://imap.li/nip05/<domain>` weiterleiten.

> Hinweis: Das Projekt ist ein SMTP↔Nostr-Mail-Gateway, kein IMAP-Server. Der
> Domainname `imap.li` ist nur der Hostname dieses Dienstes.

## 0. Ist-Zustand vorab prüfen (auf dem VPS)

```sh
# Zertifikate: echtes LE/ZeroSSL-Zertifikat mit Kette oder selbstsigniert?
openssl x509 -in /usr/local/nginx/conf/ssl/imap.li/imap.li.crt -noout \
  -subject -issuer -dates
openssl x509 -in /usr/local/nginx/conf/ssl/nostr.imap.li/nostr.imap.li.crt -noout \
  -subject -issuer -dates
grep -c 'BEGIN CERTIFICATE' /usr/local/nginx/conf/ssl/imap.li/imap.li.crt

# Freie Ports: 3000 belegt (next-server), 3100 und öffentliches 25 frei?
ss -lntp | grep -E ':(3000|3100|25) '

# Postfix nur auf loopback?
ss -lntp | grep ':25 '
```

Erwartung aus deiner Bestandsaufnahme: Postfix lauscht nur auf `127.0.0.1:25`
(das bleibt so), Port 3000 ist belegt → die API läuft deshalb auf `3100`, und
der Container bindet SMTP nur an `194.127.179.3:25`, damit es keinen Konflikt
mit Postfix gibt. SELinux ist disabled → keine `:Z`-Mount-Labels nötig.

Die vorhandenen Zertifikate sind mit 830 Bytes / 302-Byte-Key sehr klein und
sehr wahrscheinlich selbstsigniert (oder ohne Zwischenzertifikat). Das reicht
weder für die Website noch sauber für STARTTLS — siehe Schritt 3.

## 1. DNS bei Cloudflare anpassen („DNS only", graue Wolke)

Liegt die Zone stattdessen bei **Hurricane Electric (`dns.he.net`)**, dieselben
Records dort anlegen; HE hat keine API für TXT, also Zertifikate nur per
HTTP-01/Webroot ausstellen (kein `--dns dns_cf`), siehe [RUNBOOK.md](RUNBOOK.md)
Schritt 3/4.

Cloudflare darf **nicht** proxied sein (orange Wolke), sonst zeigen A-Records auf
Cloudflare-IPs und SMTP/WebSocket/Cert-Checks brechen.

Der MX von `imap.li` bleibt **zunächst** `10 mail.unbox.at.`, damit Mail
während der Einrichtung weiter dort ankommt. Erst im letzten Schritt des
[Runbooks](RUNBOOK.md) wird er auf `10 imap.li.` umgestellt.

| Name | Typ | Alter Wert | Neuer Wert |
|------|-----|-----------|------------|
| `imap.li` | A | `194.127.179.3` ✓ | bleibt |
| `imap.li` | AAAA | keins ✓ | keins (der Server lehnt AAAA ab) |
| `nostr.imap.li` | A | `194.127.179.3` ✓ | bleibt (kein AAAA) |
| `spf.imap.li` | TXT | – | **`"v=spf1 ip4:194.127.179.3 -all"`** (neu, `SPF_INCLUDE`; nur TXT, kein A/AAAA, kein MX, kein Vhost, kein Zertifikat — wird nur per DNS abgefragt) |
| `imap.li` | TXT | `"v=spf1 mx -all"` | **`"v=spf1 mx include:spf.imap.li -all"`** (genau eine SPF-Zeile; das `aa-verify=…` bleibt als eigene TXT-Zeile bestehen) |
| `imap.li` | MX | `10 mail.unbox.at.` | bleibt bis zum Cutover (Schritt 10 im Runbook), dann `10 imap.li.` |
| `_dmarc.imap.li` | TXT | – | optional `"v=DMARC1; p=none"` |
| PTR `194.127.179.3` | PTR | leer | **`imap.li`** — beim Hosting-Provider setzen (nicht Cloudflare!) |

`SPF_INCLUDE=spf.imap.li` ist bewusst nicht `imap.li` selbst: Der Server
erwartet für jede verbundene Domain eine SPF mit `include:<SPF_INCLUDE>`. Da
`imap.li` hier selbst verbundene Domain ist, wäre `include:imap.li` in der
eigenen SPF ein SPF-Loop. `spf.imap.li` autorisiert die IP, und alle Domains
inklusive `imap.li` inkludieren diese eine Zeile.

Der SPF-Check des Servers (Admin-Seite → Server) prüft, dass die SPF von
`SPF_INCLUDE` (= `spf.imap.li`) die IP `194.127.179.3` autorisiert — das
erfüllt `v=spf1 ip4:194.127.179.3 -all`. Das `mx` in der SPF von `imap.li`
hält während der Übergangszeit `mail.unbox.at` legitimated; nach dem Cutover
kann die Zeile auf `"v=spf1 include:spf.imap.li -all"` verschärft werden.

`nostrmail._domainkey.imap.li` (DKIM) erzeugt der Server beim Verbinden der
Domain; der Wert kommt aus dem Admin-Panel.

Die genaue Reihenfolge mit Prüfungen nach jedem Schritt steht im
[RUNBOOK.md](RUNBOOK.md) (10 Schritte).

## 2. Repo auf den VPS bringen und `.env` anlegen

```sh
# z. B. nach /opt/nostr-mail
cd /opt && git clone <dein-repo> nostr-mail     # oder per git pull aktualisieren
cd /opt/nostr-mail
# Das Repo speichert kein Exec-Bit: Git soll Modusänderungen von chmod ignorieren,
# sonst blockiert "git pull" später mit "local changes would be overwritten".
git config core.fileMode false
cd deploy/vps
cp .env.example .env
chmod +x *.sh
openssl rand -hex 32                            # für POSTGRES_PASSWORD
$EDITOR .env
```

Pflichtwerte in `.env`:

```
SITE_HOST=imap.li
PUBLIC_IPV4=194.127.179.3
POSTGRES_PASSWORD=<hex aus openssl rand>
ADMIN_PUBKEYS=npub1...            # dein Admin-npub (kommagetrennt für mehrere)
```

## 3. Zertifikate prüfen / mit acme.sh ausstellen

Nginx erwartet das **Fullchain** unter
`/usr/local/nginx/conf/ssl/imap.li/imap.li.crt` und den Key unter `…/imap.li.key`
(analog für `nostr.imap.li`). Der `sync-tls.sh`-Schritt kopiert genau diese
Dateien später für den Container.

Wenn die Prüfung aus Schritt 0 keinen echten Aussteller (Let's Encrypt /
ZeroSSL) oder nur ein Zertifikat ohne Kette zeigt, neu ausstellen (acme.sh
3.1.9 ist vorhanden, Cron läuft bereits; Webroot ist
`/home/nginx/domains/imap.li/public`):

```sh
# Cert für die Website/STARTTLS
/root/.acme.sh/acme.sh --issue -d imap.li \
  -w /home/nginx/domains/imap.li/public --keylength ec-256
/root/.acme.sh/acme.sh --install-cert -d imap.li \
  --fullchain-file /usr/local/nginx/conf/ssl/imap.li/imap.li.crt \
  --key-file       /usr/local/nginx/conf/ssl/imap.li/imap.li.key \
  --reloadcmd "bash /opt/nostr-mail/deploy/vps/sync-tls.sh && /usr/local/sbin/nginx -s reload"

# Cert für den Relay-/Blossom-Host
/root/.acme.sh/acme.sh --issue -d nostr.imap.li \
  -w /home/nginx/domains/nostr.imap.li/public --keylength ec-256
/root/.acme.sh/acme.sh --install-cert -d nostr.imap.li \
  --fullchain-file /usr/local/nginx/conf/ssl/nostr.imap.li/nostr.imap.li.crt \
  --key-file       /usr/local/nginx/conf/ssl/nostr.imap.li/nostr.imap.li.key \
  --reloadcmd "/usr/local/sbin/nginx -s reload"
```

(Die Webroot-Verzeichnisse existieren bereits. Pfad ggf. anpassen, falls dein
Repo nicht unter `/opt/nostr-mail` liegt. Die HTTP-01-Challenge unter
`/.well-known/acme-challenge/` servieren beide Vhosts aus dieser Konfiguration.)

`sync-tls.sh` kopiert Fullchain + Key nach `deploy/vps/tls/` (Eigentümer uid
10001, Modus 600), damit der Server-Container (läuft als uid 10001) sie für
STARTTLS lesen kann. Bei jeder acme.sh-Erneuerung läuft es über `--reloadcmd`
automatisch mit; der Server liest die Dateien zusätzlich stündlich neu.

## 4. Nginx-Vhosts installieren

Die bestehenden Dateien `imap.li.ssl.conf` und `nostr.imap.li.ssl.conf` werden
gesichert und ersetzt; bei `nginx -t`-Fehler wird automatisch zurückgerollt.

```sh
bash /opt/nostr-mail/deploy/vps/install-nginx.sh
```

Das Skript prüft `nginx -t`, lädt neu und nennt dir das Backup-Verzeichnis
(`/root/nostrmail-nginx-backup-…`). Manuell nachsehen:

```sh
/usr/local/sbin/nginx -t
```

## 5. Bauen und starten

```sh
bash /opt/nostr-mail/deploy/vps/deploy.sh
```

Das Skript:

1. prüft `.env` und synchronisiert notfalls das TLS-Zertifikat (`sync-tls.sh`)
2. baut die Website mit dem Host-Node (`web/`: `npm ci && npm run build`)
3. installiert `web/dist/` per `rsync` (mit `--delete`) nach
   `/home/nginx/domains/imap.li/public` (die Centmin-Default-Fehlerseiten
   bleiben erhalten)
4. startet die Container mit `podman-compose -f compose.yml up -d --build`

Voraussetzungen auf dem Host: `node`/`npm` (vorhanden: v24/npm 11),
`podman-compose` 1.5 (vorhanden), `rsync` (ggf. `dnf install -y rsync`).

Erster Start: Die Website ist sofort da; `server` wartet ggf. einen Moment auf
Postgres und den Cert-Mount. Der Container hat `restart: unless-stopped` und
startet notfalls neu, bis alles bereit ist.

## 6. Prüfen

```sh
curl -fsS https://imap.li/healthz            # -> ok
curl -fsS https://imap.li/ | head            # Startseite
curl -fsS -o /dev/null -w '%{http_code}\n' https://imap.li/admin   # 200 (statische Seite)
curl -fsS 'https://imap.li/.well-known/nostr.json?name=test'       # {"names":{}}
curl -fsS https://nostr.imap.li/ -H 'Upgrade: websocket' -H 'Connection: Upgrade' \
  -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' \
  --max-time 3 -i | head                       # 101 Switching Protocols

# SMTP-Banner + STARTTLS auf dem öffentlichen Port:
openssl s_client -connect imap.li:25 -starttls smtp -brief </dev/null

ss -lntp | grep -E '(:25 |:3100 )'             # 194.127.179.3:25 und 127.0.0.1:3100

podman logs --tail 80 nostrmail-server
podman ps
```

Troubleshooting:

- **Ports von außen nicht erreichbar, obwohl `ss -lntp` lauscht**: CSF/Podman-
  Firewall-Regeln prüfen (`csf -n`, `nft list ruleset | head`, `iptables -t nat -L`).
  Podman legt DNAT-Regeln für die veröffentlichten Ports selbst an; CSF verbietet
  diese normalerweise nicht.
- **Container kann `postgres`/`rspamd` nicht auflösen**: `podman network ls`
  prüfen; der DNS-Fallback ist das Gateway des Resolver-Netzes (`192.0.2.1`,
  nicht Dockers `127.0.0.11`). Falls `podman-compose` einen Pod statt einzelner
  Container anlegt und es damit Probleme gibt:
  `podman-compose --in-pod=false -f compose.yml up -d`.
- **`server` startet ständig neu**: meist fehlt `/tls/fullchain.pem` oder `/tls/key.pem`
  (Container läuft als uid 10001) → `deploy/vps/sync-tls.sh` ausführen und Logs
  ansehen.

## 7. Domain im Admin-Panel verbinden

1. `https://imap.li/admin` öffnen und mit einem Key aus `ADMIN_PUBKEYS` anmelden
   (NIP-07/NIP-46/nsec).
2. Tab **Server**: A `imap.li`, PTR `194.127.179.3 → imap.li`, SPF und
   A `nostr.imap.li` sollten `ok` sein.
3. Tab **Domains** → `imap.li` verbinden (`PUT /domains/imap.li`).
4. Tab **DNS** der Domain: `nostrmail._domainkey.imap.li` (DKIM) anlegen, MX
   `10 imap.li` (erst im Cutover, siehe Runbook) und SPF
   `v=spf1 include:spf.imap.li ~all` (oder die oben genannte Übergangsvariante;
   der Check akzeptiert jedes SPF mit `include:spf.imap.li`) setzen,
   optional `_dmarc.imap.li`. Dann **Check** drücken.
5. NIP-05 der Domain: `nip05: server` (Standard) — dann liefert `imap.li` selbst
   `/.well-known/nostr.json` aus.
6. Adressen/Mitglieder/Quotas nach Bedarf konfigurieren.

Für **weitere Domains** (nicht `imap.li`): `nip05: owner` und in der eigenen
Website der Domain `/.well-known/nostr.json` auf
`https://imap.li/nip05/<domain>` weiterleiten (die Domain behält dann ihre
eigene A auf ihren Webserver), oder einen eigenen Nginx-Vhost + acme.sh-Cert
auf diesem Server anlegen und dort `/.well-known/nostr.json` wie im
`imap.li`-Vhost proxien.

## Betrieb

- **Autostart nach Reboot**: `systemctl enable --now podman-restart.service`
  startet alle Container mit Restart-Policy nach einem Neustart (aktuell
  disabled). Alternativ Quadlet-Units generieren.
- **Logs**: `podman logs -f nostrmail-server` (bzw. `rspamd`, `postgres`, …).
- **Update**: `cd /opt/nostr-mail && git pull && bash deploy/vps/deploy.sh`.
  Webserver-Änderungen nach `deploy/vps/nginx/` einmalig mit
  `bash deploy/vps/install-nginx.sh` einspielen.
- **Nginx-Konfig geändert**: `nginx -t && nginx -s reload`.
- **Firewall (CSF)**: `TCP_IN` enthält bereits 25, 80, 443; `TCP_OUT` erlaubt
  ausgehend 25 (getestet). `csf -l` zur Kontrolle.
- **Podman-Netzwerk**: Redis hängt nur im internen Netz `…_redis`; Rspamd und
  Server nutzen `192.0.2.0/24` als Resolver-Netz; Unbound hat die feste IP
  `192.0.2.254`.
- **Backups** (optional): `age` installieren (`dnf install -y age`, ggf. EPEL),
  `BACKUP_RECIPIENT` in `.env` setzen und auf der Backup-Maschine
  `deploy/pull-backup.sh` wie in `deploy/README.md` beschrieben verwenden;
  serverseitiges Skript ist `deploy/vps/backup.sh` (nutzt
  `podman exec nostrmail-postgres`). Restore analog mit
  `podman exec -i nostrmail-postgres pg_restore …`.
- **Port 25 / Postfix**: Postfix bleibt für lokale Systemmails auf
  `127.0.0.1:25`; der Container bindet ausschließlich `194.127.179.3:25`.
  Es ist keine Änderung an Postfix nötig.
- **Website-Root**: `rsync --delete` überschreibt alles in
  `/home/nginx/domains/imap.li/public` außer den Centmin-Default-Fehlerseiten;
  eigene Dateien dort gehen bei Updates verloren.

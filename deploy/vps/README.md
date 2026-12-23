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

## Referenz: Pfade, Ports, Dateien (Ist-Stand auf dem VPS)

| Was | Pfad / Wert |
|-----|-------------|
| Repo | `/opt/nostr-mail` (`git config core.fileMode false`, Skripte mit `bash …` aufrufen — das Repo speichert kein Exec-Bit) |
| Projekt-Konfig | `/opt/nostr-mail/deploy/vps/.env` (Modus 600, nicht im Git) |
| Compose | `/opt/nostr-mail/deploy/vps/compose.yml` (Projekt `nostrmail`) |
| Container | `nostrmail-postgres`, `nostrmail-server`, `nostrmail-rspamd`, `nostrmail-redis`, `nostrmail-unbound` |
| Website-Webroot | `/home/nginx/domains/imap.li/public` (Centmin Mod; `rsync --delete` beim Deploy) |
| Nginx-Vhosts | `/usr/local/nginx/conf/conf.d/imap.li.ssl.conf` und `…/nostr.imap.li.ssl.conf`; Backups unter `/root/nostrmail-nginx-backup-*/` |
| Nginx-Binary | `/usr/local/sbin/nginx` (Centmin `--sbin-path`, **nicht** `/usr/local/nginx/sbin/nginx`); `nginx -t`, `nginx -s reload` |
| TLS-Zertifikate (Nginx) | Centmin-Mod-acmetool: `/usr/local/nginx/conf/ssl/imap.li/imap.li-acme-ecc.cer` + `.key`, analog `nostr.imap.li`; die `.crt`/`.key` daneben sind **selbstsigniert** und dürfen nicht im Vhost stehen |
| Container-TLS (STARTTLS) | `/opt/nostr-mail/deploy/vps/tls/{fullchain.pem,key.pem}` (uid/gid 10001, Modus 600, Verzeichnis 700), geschrieben von `sync-tls.sh`; Cron `17 * * * *` |
| CSF-Hook | `/etc/csf/csfpost.sh` (= `deploy/vps/csfpost.sh`) — stellt nach `csf -r` Podman-Regeln wieder her und erlaubt DNAT in FORWARD |
| Host-Ports | 80/443 Nginx; `194.127.179.3:25` → Container 2525 (SMTP); `127.0.0.1:3100` → Container 3000 (API/Relay/Blossom); `127.0.0.1:25` Postfix (unverändert) |
| Podman-Netze | `nostrmail_default` (10.89.2.0/24, einzige Default-Route), `nostrmail_resolver` (192.0.2.0/24, `internal`, Unbound `192.0.2.254`), `nostrmail_redis` (`internal`) |
| Cloudflare-Zugang | `/etc/centminmod/custom_config.inc` (bei neueren Ständen `acmetool-config.ini`): `CF_DNSAPI_GLOBAL='y'`, `CF_Token`, `CF_Account_ID`; acme.sh speichert in `/root/.acme.sh/account.conf` |
| Postgres-Daten | Podman-Volume `nostrmail_postgres` (bleibt bei `podman-compose down` erhalten; `down -v` löscht sie) |
| DNS bei Cloudflare | A `imap.li`/`nostr.imap.li` = `194.127.179.3`, kein AAAA; `spf.imap.li` TXT `v=spf1 ip4:194.127.179.3 -all`; `imap.li` TXT SPF; MX `10 imap.li`; DKIM `nostrmail._domainkey.imap.li`; optional `_dmarc.imap.li` |
| PTR | beim Hosting-Provider: `194.127.179.3` → `imap.li` (nicht Cloudflare) |

## 0. Ist-Zustand vorab prüfen (auf dem VPS)

```sh
# Zertifikate: echtes LE/ZeroSSL-Zertifikat mit Kette oder selbstsigniert?
openssl x509 -in /usr/local/nginx/conf/ssl/imap.li/imap.li-acme-ecc.cer -noout \
  -subject -issuer -dates
openssl x509 -in /usr/local/nginx/conf/ssl/nostr.imap.li/nostr.imap.li-acme-ecc.cer -noout \
  -subject -issuer -dates
grep -c 'BEGIN CERTIFICATE' /usr/local/nginx/conf/ssl/imap.li/imap.li-acme-ecc.cer

# Freie Ports: 3000 belegt (next-server), 3100 und öffentliches 25 frei?
ss -lntp | grep -E ':(3000|3100|25) '

# Postfix nur auf loopback?
ss -lntp | grep ':25 '
```

Erwartung aus deiner Bestandsaufnahme: Postfix lauscht nur auf `127.0.0.1:25`
(das bleibt so), Port 3000 ist belegt → die API läuft deshalb auf `3100`, und
der Container bindet SMTP nur an `194.127.179.3:25`, damit es keinen Konflikt
mit Postfix gibt. SELinux ist disabled → keine `:Z`-Mount-Labels nötig.

Wichtig für die Zertifikate: Centmin Mod legt die LE-Dateien als
`<domain>-acme-ecc.cer`/`.key` ab; die `<domain>.crt`/`.key` daneben sind die
selbstsignierten Defaults (830 Bytes). Vhosts müssen auf die `-acme-ecc`-Dateien
zeigen — siehe Schritt 3.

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

## 3. Zertifikate (werden von Centmin Mod verwaltet)

Centmin Mods acmetool legt die Let's-Encrypt-Dateien selbst ab:

```
/usr/local/nginx/conf/ssl/imap.li/imap.li-acme-ecc.cer            (Fullchain)
/usr/local/nginx/conf/ssl/imap.li/imap.li-acme-ecc.key
/usr/local/nginx/conf/ssl/nostr.imap.li/nostr.imap.li-acme-ecc.cer
/usr/local/nginx/conf/ssl/nostr.imap.li/nostr.imap.li-acme-ecc.key
```

Die Dateien `imap.li.crt`/`imap.li.key` daneben sind die **selbstsignierten**
Centmin-Defaults und dürfen nicht im Vhost stehen — unsere Vhosts in
`nginx/` zeigen auf die `-acme-ecc`-Dateien. Darum nicht mit `--install-cert`
auf die `.crt`/`.key`-Pfade schreiben; die Zertifikate werden von Centmin
angelegt und erneuert.

Prüfen:

```sh
for f in /usr/local/nginx/conf/ssl/imap.li/imap.li-acme-ecc.cer \
         /usr/local/nginx/conf/ssl/nostr.imap.li/nostr.imap.li-acme-ecc.cer; do
  echo "== $f"
  openssl x509 -in "$f" -noout -subject -issuer -dates
  echo "Kette: $(grep -c 'BEGIN CERTIFICATE' "$f") Zertifikate"
done
```

Erwartung: `issuer=Let's Encrypt` (ISRG), Kette ≥ 2 (Fullchain), aktuelle
Daten. Fehlen die Dateien oder sind sie selbstsigniert: in Centmin Mod per
`acmetool` ausstellen (siehe [RUNBOOK.md](RUNBOOK.md) Schritt 4).

`sync-tls.sh` kopiert Fullchain + Key nach `deploy/vps/tls/` (uid 10001, 600),
damit der Server-Container sie für STARTTLS lesen kann. Centmins acmetool ruft
es nicht von sich aus auf — dafür stündlich per Cron (der Server liest die
Dateien zusätzlich stündlich neu, spätestens dann greift ein Renewal):

```
17 * * * * /bin/bash /opt/nostr-mail/deploy/vps/sync-tls.sh >/dev/null 2>&1
```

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

Achtung: Erzeugt man den Vhost später in Centmin Mod neu (Menü), überschreibt
es unsere Datei und zeigt wieder auf die selbstsignierten `.crt`/`.key` —
dann einfach `bash deploy/vps/install-nginx.sh` erneut ausführen.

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

- **Nur Mitglieder erstellen Adressen** (`MEMBERS_ONLY_ADDRESSES=true` in
  `.env`, in der Vorlage gesetzt): Die Domain muss zusätzlich geteilt sein
  (Admin-Panel → Domain → `shared` einschalten). Dann dürfen auf ihr nur noch
  Admins und Mitglieder Adressen anlegen (benannt oder zufällig); jeder andere
  Key bekommt `403 members_only` und die Web-App zeigt
  „Nur Mitglieder dieses Servers können Adressen erstellen.“ Die implizite
  `npub…@imap.li`-Adresse bleibt für alle Keys bestehen (darüber können sie
  weiterhin einen Sendeversuch machen, der die Admins um Aufnahme bittet).
  `false`/leer stellt das Upstream-Verhalten wieder her (jeder Key legt auf
  einer geteilten Domain Adressen an). Wirksam nach `bash deploy/vps/deploy.sh`.
- **Autostart nach Reboot**: `systemctl enable --now podman-restart.service`
  startet alle Container mit Restart-Policy nach einem Neustart (aktuell
  disabled). Alternativ Quadlet-Units generieren.
- **Logs**: `podman logs -f nostrmail-server` (bzw. `rspamd`, `postgres`, …).
- **Update**: `cd /opt/nostr-mail && git pull && bash deploy/vps/deploy.sh`.
  Webserver-Änderungen nach `deploy/vps/nginx/` einmalig mit
  `bash deploy/vps/install-nginx.sh` einspielen.
- **Nginx-Konfig geändert**: `nginx -t && nginx -s reload`.
- **Firewall (CSF)**: `TCP_IN` enthält bereits 25, 80, 443; `csf -l` zur
  Kontrolle. **Wichtig:** `csf -r` flusht sämtliche iptables/nftables-Tabellen
  und löscht damit auch Podmans Netavark-Ketten (`NETAVARK_FORWARD`,
  `NETAVARK-HOSTPORT-DNAT`) — danach funktioniert kein veröffentlichter
  Container-Port mehr (SMTP 25, API 3100, andere Podman-Projekte), bis die
  Regeln wiederhergestellt sind. Außerdem steht `FORWARD` auf `DROP` und
  Netavark akzeptiert kein `NEW` von außen: die per DNAT auf Container
  umgeschriebenen Verbindungen brauchen eine
  `FORWARD -m conntrack --ctstate DNAT -j ACCEPT`-Regel. Beides erledigt der
  CSF-Post-Hook:

  ```sh
  install -m 700 deploy/vps/csfpost.sh /etc/csf/csfpost.sh
  csf -r
  iptables -S FORWARD | head -4
  # -A FORWARD -m conntrack --ctstate DNAT -j ACCEPT
  # -A FORWARD -m comment --comment "netavark firewall rules" -j NETAVARK_FORWARD
  ```

  Ausgehendes Port 25 muss zusätzlich beim Provider freigeschaltet sein — bei
  manchen VPS ist es upstream gesperrt (Test: SYN verlässt den Host, kein
  SYN-ACK; 443/465/587 gehen). Ohne 25 kein Versand (Empfang ist unabhängig).
- **Versand über einen Relay** (wenn der Provider ausgehend Port 25 sperrt,
  wie Clouvider: „No emails“ in den AGB): In `.env` setzen:

  ```
  SMTP_RELAY_HOST=smtp.resend.com     # oder mail.smtp2go.com, smtp.eu.mailgun.org,
  SMTP_RELAY_PORT=587                 # smtp.mx.cloudflare.net:465 …
  SMTP_RELAY_USER=resend
  SMTP_RELAY_PASS=<key>
  SMTP_RELAY_TLS=starttls             # oder implicit (465/2465)
  ```

  Der Server schickt dann alles über den authentifizierten Submission-Port
  (STARTTLS auf 587/2525/2587, implizites TLS auf 465/2465, Zertifikat wird
  geprüft) statt direkt an die MX-Hosts; Envelope und die eigene
  DKIM-Signatur (`nostrmail._domainkey.imap.li`) bleiben. Ohne `SMTP_RELAY_TLS`
  gelten 465/2465 als `implicit`, alle anderen Ports als `starttls`.
  Jede verbundene Domain muss beim Relay verifiziert werden (dessen
  DNS-Records bei Cloudflare ergänzen). Auswahl (Stand Dez 2026):
  Resend Free 3.000/Monat (100/Tag, Ports 587/2587/465/2465);
  SMTP2GO Free 1.000/Monat (2525/587/465/80/443); Mailgun EU 100/Tag
  (587/2525/465, 1 Tag Logs); Cloudflare Email Sending auf Workers Paid
  (5 $/Monat, 3.000 inklusive, Port 465 implicit, User `api_token`, Passwort =
  API-Token mit „Email Sending: Edit“; Free sendet nur an verifizierte
  Zieladressen). Nach dem Ändern `bash deploy/vps/deploy.sh`, dann versucht die
  Outbox wartende Mails automatisch erneut (`podman restart nostrmail-server`
  beschleunigt es).

  **SMTP2GO konkret:** Dashboard → *Sending → Verified Senders → Sender domains*
  → `imap.li` hinzufügen; die drei angezeigten **CNAME**-Records bei Cloudflare
  anlegen (Return-Path/SPF, DKIM, Tracking; Proxy aus) und *Validate* klicken,
  bis der Status **Verified** ist (erst dann fällt das 25-Mails/Stunde-Limit der
  Free-Version; 1.000/Monat, 200/Tag). Das bestehende SPF-TXT von `imap.li`
  bleibt unverändert — SMTP2GO nutzt VERP über die Return-Path-CNAME-Domain.
  Dann unter *Sending → SMTP Users* einen SMTP-User + Passwort anlegen (nicht
  der Dashboard-Login) und in `.env`:
  `SMTP_RELAY_HOST=mail.smtp2go.com`, `SMTP_RELAY_PORT=2525`,
  `SMTP_RELAY_USER=…`, `SMTP_RELAY_PASS=…`, `SMTP_RELAY_TLS=starttls`.
  Weitere verbundene Domains müssen dort ebenfalls als Sender-Domain verifiziert
  werden.
- **Podman-Netzwerk**: Redis und das Resolver-Netz sind `internal` (keine
  Default-Route); der Server hat dadurch nur die Default-Route über das
  `default`-Netz. Unbound hat die feste IP `192.0.2.254` und zusätzlich das
  `default`-Netz für die Rekursion. Container haben kein IPv6; die
  MX-Zustellung (`server/src/delivery.ts`) löst MX-Hosts deshalb auf ihre
  IPv4-Adressen auf (`createIpv4Lookup`) und verbindet dorthin — sonst wählt
  Node bei AAAA-Records IPv6 und scheitert mit `ENETUNREACH`.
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

## Stolpersteine aus der Inbetriebnahme (und ihre Lösung)

- **Nginx-Binary**: Centmin Mod baut mit `--sbin-path=/usr/local/sbin/nginx`, also
  liegt `nginx` nicht unter `/usr/local/nginx/sbin/nginx`. `install-nginx.sh`
  findet es über PATH / `/usr/local/sbin/nginx`; `NGINX_BIN=…` überschreibt.
- **Zertifikate**: Centmin Mods acmetool legt die Let's-Encrypt-Dateien als
  `<domain>-acme-ecc.cer`/`.key` ab; die `<domain>.crt`/`.key` daneben sind
  selbstsigniert. Unsere Vhosts und `sync-tls.sh` zeigen auf die
  `-acme-ecc`-Dateien. Wird der Vhost in Centmin neu erzeugt, zeigt er wieder
  auf die selbstsignierten — dann `bash deploy/vps/install-nginx.sh` erneut.
- **Cloudflare-Token (`cfut_…`)**: neues Token-Format, gültig. `check_cfapi`
  ruft nur `/user/tokens/verify` auf (Token aktiv/abgelaufen) und prüft **nicht**
  die DNS-Rechte. Entscheidend ist `permissions` der Zonen-Antwort
  (`GET /zones/<id>`): `#dns_records:write` muss enthalten sein. Token in
  Cloudflare bearbeiten (… → Edit): `Zone → Zone → Read` + `Zone → DNS → Edit`,
  Zone Resources „All zones“ oder `imap.li`. Der Token-Wert bleibt beim
  Bearbeiten gleich (kein neues `CF_Token` in `custom_config.inc` nötig).
- **SPF**: `SPF_INCLUDE=spf.imap.li` (nicht `imap.li`) — sonst zeigt die SPF von
  `imap.li` mit `include:imap.li` auf sich selbst (Loop) und der SPF-Check
  bleibt rot. `spf.imap.li` ist nur ein TXT-Record: kein A/AAAA, kein MX, kein
  Zertifikat, kein Vhost.
- **`podman-compose`**: braucht `default: {}` im `networks`-Block (sonst
  „missing networks: default“); `!reset`/`!override`-Tags werden nicht
  unterstützt; Images voll qualifiziert (`docker.io/...` wegen
  `short-name-mode = enforcing`).
- **Doppelte Default-Route**: Mit Server in `default` **und** `resolver` hatte
  der Container zwei Default-Routen (`10.89.2.1` und `192.0.2.1`); Egress, der
  die Resolver-Route wählte, wurde von der Firewall verworfen. `resolver` ist
  jetzt `internal` (keine Default-Route); Unbound hängt zusätzlich am
  `default`-Netz für die Rekursion.
- **CSF `csf -r`**: flusht alle iptables/nftables-Tabellen — inklusive Podmans
  Netavark-Ketten (`NETAVARK_FORWARD`, `NETAVARK-HOSTPORT-DNAT`). Danach geht
  kein veröffentlichter Container-Port mehr (SMTP 25, API 3100, andere
  Podman-Projekte). Außerdem steht `FORWARD` auf `DROP`, und Netavark
  akzeptiert kein `NEW` von außen: per DNAT auf Container umgeschriebene
  Verbindungen brauchen `FORWARD -m conntrack --ctstate DNAT -j ACCEPT`.
  `/etc/csf/csfpost.sh` (= `deploy/vps/csfpost.sh`) macht beides nach jedem
  CSF-Start/Reload: `podman network reload --all` + die FORWARD-Regel. Prüfen:
  `iptables -S FORWARD | head -4`.
- **Eingehend Port 25**: Symptom „Mail kommt nicht an, kein Log“. Ursache war
  der FORWARD-Drop durch CSF — Tests **von der VPS selbst** (curl/openssl)
  laufen als lokale Pakete über OUTPUT und täuschen Funktion vor. Immer von
  extern testen (`nc -v imap.li 25` oder echte Mail).
- **Ausgehend Port 25**: War beim Provider gesperrt (SYN verlässt den Host,
  kein SYN-ACK; 443/465/587 funktionieren). Der Provider muss ausgehend TCP 25
  für `194.127.179.3` freischalten; ohne 25 kein Versand (Empfang unabhängig).
  Prüfen: `timeout 5 bash -c 'cat </dev/null >/dev/tcp/159.69.72.33/25' && echo ok`.
- **IPv6-Falle beim Versand**: Container haben kein IPv6; MX-Hosts mit
  AAAA-Record führten zu `connect ENETUNREACH 2a01:…:25`. `server/src/delivery.ts`
  löst MX-Hosts jetzt per `createIpv4Lookup` auf ihre IPv4-Adressen auf
  (Hostname bleibt TLS-Servername) und probiert mehrere A-Records durch.
- **PTR**: nur beim Hosting-Provider setzbar. Erwartet wird genau `imap.li`
  (nicht `imap`). Prüfen: `dig +short -x 194.127.179.3` → `imap.li.`
- **Relay-Meldungen**: `Refused an event … kind:1/30078 … blocked: this relay
  only takes gift wraps` sind normal, wenn ein Nostr-Client `wss://nostr.imap.li`
  als allgemeinen Relay eingetragen hat — der Relay ist nur für Gift Wraps an
  die Domain-Keys gedacht.
- **Graceful Shutdown**: Seit Upstream `182e469` beendet sich der Server
  geordnet (Outbox bis 30 s, SMTP 10 s, WebSockets 1 s).
  `deploy/vps/compose.yml` setzt `stop_grace_period: 1m`, **podman-compose 1.5
  ignoriert das aber** (`podman inspect … {{.Config.StopTimeout}}` bleibt `10`).
  Deshalb stoppt `deploy.sh` den alten `server`-Container nach dem Build
  explizit mit `podman stop -t 60` (und entfernt ihn), bevor neu gestartet
  wird. Manuell beim Stoppen/Recreate ebenso: `podman stop -t 60 nostrmail-server`.
- **Exec-Bit**: Das Repo speichert kein `+x`; auf dem VPS
  `git config core.fileMode false` setzen und Skripte mit `bash …` aufrufen.

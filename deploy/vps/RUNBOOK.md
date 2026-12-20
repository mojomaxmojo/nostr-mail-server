# Runbook: 10 Schritte zur Inbetriebnahme auf imap.li

Reihenfolge einhalten und **nach jedem Schritt die Prüfung** machen. Erst weiter,
wenn die Prüfung passt. **Der MX von `imap.li` bleibt bis Schritt 10 auf
`10 mail.unbox.at.`** — bis dahin läuft der bestehende Mailbetrieb unverändert
weiter. Nichts in diesen Schritten löscht Daten oder stoppt andere Projekte auf
dem VPS (Nginx-Reload ist graceful, Postfix wird nicht angefasst).

Alle Befehle als **root** (`sudo -i`) auf dem VPS. Konvention:

```sh
REPO=/opt/nostr-mail        # wo das Repo liegt (bei Bedarf anpassen)
V=$REPO/deploy/vps
IP=194.127.179.3
```

---

## Schritt 1 — Bestand prüfen und sichern (nur lesen)

```sh
# Zertifikate: Aussteller, Gültigkeit, Anzahl Zertifikate in der Kette
for h in imap.li nostr.imap.li; do
  echo "== $h"
  openssl x509 -in /usr/local/nginx/conf/ssl/$h/$h.crt -noout -subject -issuer -dates
  echo "Zertifikate in Datei: $(grep -c 'BEGIN CERTIFICATE' /usr/local/nginx/conf/ssl/$h/$h.crt)"
done

# Ports: Postfix nur loopback, 3000 belegt (next-server), 3100 frei, 25 auf öffentlicher IP frei
ss -lntp | grep -E ':(25|3000|3100|443) '

# Aktuelle DNS-Lage
for q in "MX imap.li" "A imap.li" "AAAA imap.li" "A nostr.imap.li" "AAAA nostr.imap.li" "TXT imap.li"; do
  echo "== $q"; dig +short $q
done
echo "== PTR"; dig +short -x $IP

# Repo vorhanden? sonst in Schritt 2 klonen
ls -d $REPO 2>/dev/null || echo "Repo fehlt noch (ok, Schritt 2)"
```

**Prüfung / Erwartung**

- `issuer` ist eine echte CA (z. B. `Let's Encrypt`, `ZeroSSL`), `Zertifikate in
  Datei` ≥ 2. Wenn `issuer=imap.li` (selbstsigniert) oder nur 1 Zertifikat:
  in Schritt 4 neu ausstellen (Pflicht für Website **und** STARTTLS).
- `127.0.0.1:25` gehört Postfix; **kein** Listener auf `$IP:25`; `127.0.0.1:3100`
  frei (leer); `:3000` gehört `next-server` (bleibt so).
- `A imap.li` und `A nostr.imap.li` = `194.127.179.3`; `AAAA` beide leer;
  `MX imap.li` = `10 mail.unbox.at.` (bleibt bis Schritt 10).
- `PTR` ist noch leer → in Schritt 3 beim Provider beantragen.

---

## Schritt 2 — Repo holen, `.env` anlegen, Werkzeuge prüfen

```sh
mkdir -p /opt && cd /opt
# Repo (URL deines Git-Repos einsetzen) – oder vorhandenes Verzeichnis aktualisieren
git clone <REPO-URL> nostr-mail 2>/dev/null || (cd nostr-mail && git pull --ff-only)
cd $REPO
git config core.fileMode false   # sonst gilt "chmod +x" als lokale Änderung und blockiert git pull
cd $V
chmod +x *.sh
cp -n .env.example .env
openssl rand -hex 32          # Ausgabe als POSTGRES_PASSWORD in .env eintragen
$EDITOR .env
```

Inhalt von `.env` (Pflichtwerte):

```
SITE_HOST=imap.li
PUBLIC_IPV4=194.127.179.3
SPF_INCLUDE=spf.imap.li
POSTGRES_PASSWORD=<64 Hex aus openssl rand>
ADMIN_PUBKEYS=npub1...        # dein Admin-npub, mehrere kommagetrennt
```

Prüfung:

```sh
cd $V
grep -E '^(SITE_HOST|PUBLIC_IPV4|SPF_INCLUDE|POSTGRES_PASSWORD|ADMIN_PUBKEYS)=' .env \
  | sed -E 's/(POSTGRES_PASSWORD=).*/\1***/'
echo "Passwortlänge: $(sed -n 's/^POSTGRES_PASSWORD=//p' .env | tr -d '\n' | wc -c)"
node -v && npm -v && podman --version && podman-compose --version | head -1 && rsync --version | head -1
```

**Prüfung / Erwartung**

- `SITE_HOST=imap.li`, `PUBLIC_IPV4=194.127.179.3`, `SPF_INCLUDE=spf.imap.li`
  (**muss** ungleich `SITE_HOST` sein, sonst SPF-Loop), Passwortlänge 64,
  `ADMIN_PUBKEYS` beginnt mit `npub1` (oder 64 Hex).
- `node` ≥ 24, `npm`, `podman` 5.x, `podman-compose` 1.x, `rsync` vorhanden.
  Falls `rsync` fehlt: `dnf install -y rsync`.

---

## Schritt 3 — DNS vorbereiten (MX bleibt auf mail.unbox.at!)

In Cloudflare (alle Einträge **DNS only / graue Wolke**):

| Eintrag | Aktion |
|---------|--------|
| `spf.imap.li` TXT | **neu:** `v=spf1 ip4:194.127.179.3 -all` — **nur** eine TXT-Zeile: kein A/AAAA, kein MX, kein Proxy, **kein Zertifikat, kein Nginx-Vhost** (der Name wird nur per DNS abgefragt) |
| `imap.li` TXT (SPF) | ändern auf: `v=spf1 mx include:spf.imap.li -all` (genau **eine** SPF-Zeile; `aa-verify=…` bleibt separate TXT-Zeile) |
| `imap.li` MX | **nicht ändern** (bleibt `10 mail.unbox.at.`) |
| `imap.li` A / `nostr.imap.li` A | bleiben `194.127.179.3`, kein AAAA, Proxy aus (grau) |
| TTL der MX-Zeile | auf 300 s (oder 60 s) setzen, damit der Cutover in Schritt 10 schnell greift |

PTR bei deinem Hosting-Provider (nicht Cloudflare) beantragen:
`194.127.179.3` → `imap.li`.

Prüfung (kann bei DNS 1–5 Minuten dauern):

```sh
dig +short TXT spf.imap.li        # -> "v=spf1 ip4:194.127.179.3 -all"
dig +short TXT imap.li            # -> genau ein "v=spf1 mx include:spf.imap.li -all" (+ aa-verify)
dig +short MX imap.li             # -> 10 mail.unbox.at.   (noch!)
dig +short A imap.li              # -> 194.127.179.3
dig +short AAAA imap.li           # -> leer
dig +short A nostr.imap.li        # -> 194.127.179.3
dig +short AAAA nostr.imap.li     # -> leer
dig +short -x 194.127.179.3       # -> imap.li.
```

**Prüfung / Erwartung**

- SPF-Zeilen exakt wie oben, nur eine `v=spf1 …`-Zeile für `imap.li`.
- Alle A-Records = `194.127.179.3`, keine AAAA-Records.
- `MX` unverändert `mail.unbox.at.` → Mail an `*@imap.li` läuft weiter.
- PTR = `imap.li`. (Kann beim Provider etwas dauern; spätestens vor Schritt 9
  muss er stehen, sonst bleibt der PTR-Check im Admin-Panel rot.)

### Wenn DNS bei Hurricane Electric (`dns.he.net`) liegt

HE hat keine API für TXT-Records (nur DDNS für A/AAAA), also **kein DNS-01** —
Zertifikate dann ausschließlich per HTTP-01/Webroot ausstellen (Schritt 4),
dazu vorher `/root/.acme.sh/<domain>_ecc` löschen, damit
`Le_Webroot='dns_cf'` nicht kleben bleibt. Bei einem Nameserver-Wechsel die
Records aus der Tabelle **vorher** bei HE anlegen (besonders MX und
`spf.imap.li`), sonst bricht Mail während der Umstellung. `spf.imap.li`
braucht nur TXT, kein A/AAAA. `www.imap.li` nur anlegen, wenn `-d www.imap.li`
im Zertifikat gebraucht wird (dann A-Record + Port-80-Vhost für www). Alte
Records vorher exportieren, z. B. über die Cloudflare-API:
`curl -s -H "Authorization: Bearer $CF_Token" "https://api.cloudflare.com/client/v4/zones/$ZONE/dns_records?per_page=100" | jq -r '.result[] | "\(.type) \(.name) \(.content)"'`.

---

## Schritt 4 — TLS-Zertifikate (Centmin Mod verwaltet sie) und Container-Cert

Centmin Mod legt die Let's-Encrypt-Dateien selbst ab — **nicht** manuell auf
`imap.li.crt`/`.key` schreiben (das sind die selbstsignierten Defaults):

```
/usr/local/nginx/conf/ssl/imap.li/imap.li-acme-ecc.cer          (Fullchain)
/usr/local/nginx/conf/ssl/imap.li/imap.li-acme-ecc.key
/usr/local/nginx/conf/ssl/nostr.imap.li/nostr.imap.li-acme-ecc.cer
/usr/local/nginx/conf/ssl/nostr.imap.li/nostr.imap.li-acme-ecc.key
```

Unsere Vhosts in `nginx/` zeigen auf diese Dateien. Prüfen:

```sh
for f in /usr/local/nginx/conf/ssl/imap.li/imap.li-acme-ecc.cer \
         /usr/local/nginx/conf/ssl/nostr.imap.li/nostr.imap.li-acme-ecc.cer; do
  echo "== $f"
  openssl x509 -in "$f" -noout -subject -issuer -dates
  echo "Kette: $(grep -c 'BEGIN CERTIFICATE' "$f") Zertifikate"
done
```

Erwartung: `issuer=Let's Encrypt` (ISRG), Kette ≥ 2. Fehlen sie oder sind sie
selbstsigniert (z. B. `imap.li` als Issuer): in Centmin Mod per acmetool
ausstellen (`centmin` → acmetool) — die Cloudflare-Zugangsdaten stehen in
`/etc/centminmod/custom_config.inc`. Direkt geht auch:

```sh
export CF_Token="$(sed -n "s/^CF_Token=['\"]\(.*\)['\"]$/\1/p" /etc/centminmod/custom_config.inc)"
export CF_Account_ID='5ac05b7a32f948c9517a6388fc9737d0'
unset CF_Zone_ID CF_Key CF_Email

/root/.acme.sh/acme.sh --dns dns_cf --issue -d imap.li -d www.imap.li \
  --keylength ec-384 --preferred-chain "ISRG" --force
/root/.acme.sh/acme.sh --install-cert -d imap.li \
  --fullchain-file /usr/local/nginx/conf/ssl/imap.li/imap.li-acme-ecc.cer \
  --key-file       /usr/local/nginx/conf/ssl/imap.li/imap.li-acme-ecc.key \
  --reloadcmd      "bash $V/sync-tls.sh && /usr/local/sbin/nginx -s reload"

/root/.acme.sh/acme.sh --dns dns_cf --issue -d nostr.imap.li \
  --keylength ec-384 --preferred-chain "ISRG" --force
/root/.acme.sh/acme.sh --install-cert -d nostr.imap.li \
  --fullchain-file /usr/local/nginx/conf/ssl/nostr.imap.li/nostr.imap.li-acme-ecc.cer \
  --key-file       /usr/local/nginx/conf/ssl/nostr.imap.li/nostr.imap.li-acme-ecc.key \
  --reloadcmd      "/usr/local/sbin/nginx -s reload"
```

Danach das Zertifikat für den Container (STARTTLS) bereitstellen und stündlich
synchronisieren lassen:

```sh
bash $V/sync-tls.sh
( crontab -l 2>/dev/null | grep -v sync-tls.sh; echo "17 * * * * /bin/bash $V/sync-tls.sh >/dev/null 2>&1" ) | crontab -
```

### Wenn `--dns dns_cf` scheitert („Add TXT record error“)

Das ist ein Cloudflare-API-Problem (fehlender/abgelaufener `CF_Token`,
fehlendes `Zone:DNS:Edit`, oder Token ohne Zugriff auf Zone `imap.li`), nicht
das Zertifikat. Ursache im acme.sh-Log nachsehen (`errors`/`message`/`code`).

Da die A-Records direkt auf den VPS zeigen und Port 80 offen ist, genügt für
`imap.li` und `nostr.imap.li` die HTTP-01-Challenge per Webroot — **ohne**
Cloudflare-API:

```sh
# Webroot muss die Challenge ausliefern (centmin-Default- oder unsere Vhosts)
mkdir -p /home/nginx/domains/nostr.imap.li/public/.well-known/acme-challenge
echo ok > /home/nginx/domains/nostr.imap.li/public/.well-known/acme-challenge/test.txt
curl -s http://nostr.imap.li/.well-known/acme-challenge/test.txt   # -> ok
rm -f /home/nginx/domains/nostr.imap.li/public/.well-known/acme-challenge/test.txt

/root/.acme.sh/acme.sh --issue -d nostr.imap.li \
  -w /home/nginx/domains/nostr.imap.li/public \
  --keylength ec-384 --preferred-chain "ISRG" --force
```

Danach wie oben `--install-cert`.

Nur wer DNS-01 braucht (Wildcard o. ä.), behebt den Cloudflare-Zugriff. Centmin
Mod hält die Zugangsdaten in `/etc/centminmod/acmetool-config.ini`
(`CF_DNSAPI='y'`, `CF_Token`, `CF_Account_ID`; älter: `custom_config.inc`) und
überträgt sie beim Ausstellen nach `/root/.acme.sh/account.conf`
(`SAVED_CF_Token`, `SAVED_CF_Account_ID`; **`SAVED_CF_Zone_ID` muss leer sein**).
Diagnose:

```sh
echo y | /usr/local/src/centminmod/addons/acmetool.sh check_cfapi
grep -nE '"success"|"errors"|"message"|"code"|Adding record' \
  /root/centminlogs/acmetool.sh-debug-log-*.log | tail -30
grep -nE 'CF_(Token|Key|Email|Account_ID|Zone_ID)' /root/.acme.sh/account.conf
grep -rnE 'CF_(Token|Account_ID|Zone_ID)' /root/.acme.sh/nostr.imap.li_ecc/*.conf 2>/dev/null

# Token direkt testen (aus account.conf)
set -a; . /root/.acme.sh/account.conf; set +a
TOKEN="${CF_Token:-$SAVED_CF_Token}"
curl -s -H "Authorization: Bearer $TOKEN" \
  https://api.cloudflare.com/client/v4/user/tokens/verify | jq '{success, errors, result}'
curl -s -H "Authorization: Bearer $TOKEN" \
  "https://api.cloudflare.com/client/v4/zones?name=imap.li" | jq '{success, errors, id: .result[0].id}'
```

Token braucht **Zone:Zone:Read + Zone:DNS:Edit** (Centmin empfiehlt „all zones“),
und `CF_Zone_ID`/`SAVED_CF_Zone_ID` darf nicht auf eine falsche Zone zeigen.
`check_cfapi` prüft nur `/user/tokens/verify` (Token gültig/aktiv), **nicht** die
DNS-Schreibrechte — der Beweis ist die `permissions`-Liste der Zonen-Antwort:

```sh
set -a; . /etc/centminmod/custom_config.inc; set +a   # je nach Stand: acmetool-config.ini
ZONE=$(curl -s -H "Authorization: Bearer $CF_Token" \
  "https://api.cloudflare.com/client/v4/zones?name=imap.li" | jq -r '.result[0].id')
curl -s -H "Authorization: Bearer $CF_Token" \
  "https://api.cloudflare.com/client/v4/zones/$ZONE" | jq -r '.result.permissions[]' | grep dns
# erwartet: #dns_records:write — fehlt es (nur #dns_records:read), scheitert
# acme.sh mit "Add txt record error" / code 10000 Authentication error.
# Fix: Token in Cloudflare bearbeiten (… → Edit): Zone:Read + DNS:Edit; der
# Token-Wert bleibt gleich, ini/account.conf müssen nicht geändert werden.
```
Nach Korrektur: `rm -rf /root/.acme.sh/nostr.imap.li_ecc /root/.acme.sh/nostr.imap.li`
(dort steht `Le_Webroot='dns_cf'`, sonst bleibt die DNS-01-Methode auch bei
Webroot-Nutzung aktiv), dann neu ausstellen.

Prüfung:

```sh
for h in imap.li nostr.imap.li; do
  echo "== $h"
  openssl x509 -in /usr/local/nginx/conf/ssl/$h/$h.crt -noout -issuer -dates
  echo "Kette: $(grep -c 'BEGIN CERTIFICATE' /usr/local/nginx/conf/ssl/$h/$h.crt) Zertifikate"
done
ls -ld $V/tls
ls -l  $V/tls/fullchain.pem $V/tls/key.pem
```

**Prüfung / Erwartung**

- Beide Zertifikate: `issuer` = Let's Encrypt/ZeroSSL, gültige Daten, Kette ≥ 2.
- `$V/tls` gehört `10001:10001`, Modus `700`; `fullchain.pem`/`key.pem` gehören
  `10001:10001`, Modus `600`.

---

## Schritt 5 — Nginx-Vhosts einspielen

Das Skript sichert die bestehenden `imap.li.ssl.conf` und
`nostr.imap.li.ssl.conf`, installiert die neuen, testet mit `nginx -t`, lädt neu
und rollt bei Fehler automatisch zurück.

```sh
bash $V/install-nginx.sh
```

Prüfung:

```sh
/usr/local/sbin/nginx -t

# HTTP -> HTTPS
curl -s -o /dev/null -w 'http imap.li: %{http_code}\n' -I http://imap.li
# Website (noch Centmin-Default, 200)
curl -s -o /dev/null -w 'https imap.li: %{http_code}\n' -I https://imap.li
# Relay-Host: nicht erlaubter Pfad -> 404, / -> 502 (Backend noch nicht gestartet)
curl -s -o /dev/null -w 'nostr /foo: %{http_code}\n' https://nostr.imap.li/foo
curl -s -o /dev/null -w 'nostr /: %{http_code}\n'    https://nostr.imap.li/
# Zertifikat, das Nginx auf 443 ausliefert
echo | openssl s_client -connect imap.li:443 -servername imap.li 2>/dev/null \
  | openssl x509 -noout -subject -issuer
# Andere Projekte laufen weiter?
curl -s -o /dev/null -w 'mojobus.co: %{http_code}\n' -I https://mojobus.co
```

**Prüfung / Erwartung**

- `nginx -t` = `syntax is ok` / `test is successful`.
- `http imap.li: 301`, `https imap.li: 200`.
- `nostr /foo: 404`, `nostr /: 502` (Backend fehlt noch) — beweist, dass der
  Proxy-Pfad steht.
- Zertifikatsausgabe = `imap.li` von echter CA.
- Beispiel-Website (anderes Projekt) antwortet weiter (200/301/302).

---

## Schritt 6 — Container mit Podman starten

```sh
cd $V
set -a; . ./.env; set +a
podman-compose -f compose.yml up -d --build
```

Der erste Build dauert einige Minuten (`npm ci` im server-Image). Danach:

```sh
podman ps --format '{{.Names}}\t{{.Status}}' | grep nostrmail
podman logs --tail 40 nostrmail-server
```

Prüfung:

```sh
# API direkt und über Nginx
curl -fsS http://127.0.0.1:3100/healthz; echo
curl -fsS https://imap.li/healthz; echo
curl -fsS 'https://imap.li/.well-known/nostr.json?name=test'; echo

# Listener: API nur loopback, SMTP auf öffentlicher IP
ss -lntp | grep -E ':(3100|25) '

# Container-Netz/DNS: Namen auflösbar?
podman exec nostrmail-server getent hosts postgres rspamd
# Interne Erreichbarkeit von Rspamd/Postgres
podman logs --tail 20 nostrmail-rspamd
podman logs --tail 20 nostrmail-postgres

# SMTP-Banner + STARTTLS mit Zertifikat
printf 'EHLO test.local\r\nQUIT\r\n' | timeout 8 openssl s_client -quiet -connect imap.li:25 -starttls smtp 2>/dev/null | head -15
echo | openssl s_client -connect imap.li:25 -starttls smtp -servername imap.li 2>/dev/null \
  | openssl x509 -noout -subject -issuer
```

**Prüfung / Erwartung**

- 5 Container `Up`, `nostrmail-postgres` `healthy`.
- `nostrmail-server`-Log enthält `SMTP server listening`; keine Crash-Schleife.
- `127.0.0.1:3100` und `194.127.179.3:25` lauschen, **nicht** `0.0.0.0:25`.
- `curl /healthz` liefert `ok` (direkt und über `https://imap.li`).
- `nostr.json?name=test` liefert `{"names":{}}` (noch keine Domain verbunden).
- `getent hosts` liefert je eine IP für `postgres` und `rspamd`.
- SMTP-Banner `220 imap.li ESMTP`, `STARTTLS` in der EHLO-Antwort, Zertifikat
  `imap.li` von echter CA.
- Falls `server` neu startet: `podman logs nostrmail-server` ansehen (meist
  fehlendes/ unlesbares `/tls/…` → Schritt 4 `sync-tls.sh`).

### CSF-Hook für Podman-Ports (wichtig!)

`csf -r` flusht alle iptables/nftables-Tabellen — inklusive Podmans
Netavark-Chains — und `FORWARD` steht danach auf `DROP`. Dann funktioniert
kein veröffentlichter Container-Port mehr (SMTP 25, API 3100, andere
Podman-Projekte), bis die Regeln wiederhergestellt sind. Der Hook aus dem Repo
erledigt beides bei jedem CSF-Start/Reload:

```sh
install -m 700 $V/csfpost.sh /etc/csf/csfpost.sh
csf -r
iptables -S FORWARD | head -4
# -A FORWARD -m conntrack --ctstate DNAT -j ACCEPT
# -A FORWARD -m comment --comment "netavark firewall rules" -j NETAVARK_FORWARD
```

Gegenprobe von **extern**: Mail an `du@imap.li` → Logzeile
`Delivered an email`; `curl https://imap.li/healthz` → `ok`.

---

## Schritt 7 — Website bauen und ausliefern

```sh
bash $V/deploy.sh
```

(`deploy.sh` baut `web/` mit dem Host-Node, rsynct nach
`/home/nginx/domains/imap.li/public`, startet die Container erneut mit
`up -d --build` — idempotent.)

Prüfung:

```sh
ls /home/nginx/domains/imap.li/public | head -20
for p in / /admin /dashboard /connect /domain /de /fr /pt-BR /ja/dashboard; do
  printf '%-16s ' "$p"; curl -s -o /dev/null -w '%{http_code}\n' "https://imap.li$p"
done
curl -fsS https://imap.li/ | grep -o '<title>[^<]*</title>' | head -1
# Statisches Asset (Beispiel: erstes JS/CSS aus /_astro/)
asset=$(curl -fsS https://imap.li/ | grep -o '/_astro/[^"]*\.\(css\|js\)' | head -1)
echo "asset: $asset"; curl -s -o /dev/null -w 'asset: %{http_code}\n' "https://imap.li$asset"
# WebSocket-Relay über Nginx (101 = Upgrade erfolgreich; curl läuft in Timeout, das ist ok)
curl -s -i -N --max-time 3 \
  -H 'Connection: Upgrade' -H 'Upgrade: websocket' \
  -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' \
  https://nostr.imap.li/ | head -1
# Blossom: nicht erlaubter Pfad 404
curl -s -o /dev/null -w 'nostr /foo: %{http_code}\n' https://nostr.imap.li/foo
```

**Prüfung / Erwartung**

- Webroot enthält `index.html`, `admin.html`, `dashboard.html`, `fr/`, `_astro/`.
- Alle Seiten oben `200`, Titel der Startseite sichtbar.
- Asset `200`.
- WebSocket-Antwort beginnt mit `HTTP/1.1 101 Switching Protocols`.
- `nostr /foo` → `404`.

---

## Schritt 8 — Autostart und Neustart-Festigkeit

```sh
systemctl enable --now podman-restart.service
systemctl is-enabled podman-restart.service

# Neustart-Verhalten des Servers testen (ohne den VPS zu rebooten)
podman restart nostrmail-server
sleep 10
curl -fsS https://imap.li/healthz; echo
podman logs --tail 10 nostrmail-server
# Optional: Postgres-Neustart
podman restart nostrmail-postgres && sleep 15
podman ps --format '{{.Names}}\t{{.Status}}' | grep nostrmail
curl -fsS https://imap.li/healthz; echo
```

**Prüfung / Erwartung**

- `podman-restart.service` = `enabled`; nach `podman restart` antwortet
  `/healthz` innerhalb ~10 s wieder mit `ok`, Postgres wieder `healthy`.
- Optional Backups (wenn gewünscht): `dnf install -y epel-release && dnf install -y age`,
  `BACKUP_RECIPIENT` in `.env` setzen, `bash $V/backup.sh > /tmp/test.age`, Größe > 0,
  und auf der Backup-Maschine `deploy/pull-backup.sh` wie in `deploy/README.md`.

---

## Schritt 9 — Admin-Panel: Server-Checks und Domain `imap.li` verbinden (MX noch alt)

1. `https://imap.li/admin` öffnen, mit einem Key aus `ADMIN_PUBKEYS` anmelden.
2. Tab **Server**: A `imap.li`, PTR `194.127.179.3`, SPF und A `nostr.imap.li`
   müssen `ok` sein. (Rot? → Schritt 3: `dig` prüfen; bei SPF `dig +short TXT spf.imap.li`.)
3. Tab **Domains** → `imap.li` verbinden.
4. Domain-Seite → Tab **DNS**:
   - `nostrmail._domainkey.imap.li` TXT mit dem Wert aus der Seite anlegen
   - `_dmarc.imap.li` TXT `v=DMARC1; p=none` (optional, empfohlen)
   - **Check** drücken. Erwartung: NIP-05 (A) `ok`, SPF `ok`, DKIM `ok`;
     **MX zeigt `mismatch`** (weil noch `mail.unbox.at`) — das ist jetzt richtig so.
5. Auf der Domain-Seite im Tab **Addresses** eine Test-Adresse anlegen
   (z. B. `preflight`; sie liefert standardmäßig an deinen Admin-Key). Alternativ
   im Dashboard eine Adresse auf `imap.li` erstellen, falls du die Domain für
   alle geöffnet hast.

Prüfung auf dem VPS:

```sh
dig +short TXT nostrmail._domainkey.imap.li | head -c 80; echo
# NIP-05: der Domain-Key (_smtp) und eine Adresse müssen auftauchen
curl -fsS 'https://imap.li/.well-known/nostr.json?name=_smtp'; echo
curl -fsS 'https://imap.li/.well-known/nostr.json?name=preflight'; echo
# Log: SMTP lauscht weiter, keine Fehler
podman logs --tail 30 nostrmail-server | grep -iE 'error|refused' || echo "keine Fehler"
```

**Prüfung / Erwartung**

- Server-Tab: alle vier Checks `ok`.
- DKIM-TXT ist auflösbar; `nostr.json?name=_smtp` liefert
  `{"names":{"_smtp":"<hex>"}}`; die Test-Adresse liefert ihren Pubkey.
- Domain-Check: SPF/DKIM/NIP-05 `ok`, nur MX noch `mismatch`.
- **Ab hier ist der Versand aus `@imap.li`-Adressen technisch freigeschaltet**
  (der Server sendet, sobald SPF+DKIM ok sind); Empfang wartet auf Schritt 10.

---

## Schritt 10 — Cutover: MX auf `imap.li` umstellen und End-to-End testen

Erst jetzt, wenn Schritte 1–9 grün sind:

1. In Cloudflare den MX von `imap.li` ändern: `mail.unbox.at` entfernen/löschen,
   neuen MX anlegen: Name `@`, Mailserver `imap.li`, Priorität `10`, TTL 300 s.
2. 1–5 Minuten warten (Cloudflare TTL), dann prüfen:

```sh
dig +short MX imap.li
dig @8.8.8.8 +short MX imap.li     # muss ebenfalls 10 imap.li. liefern
dig +short A imap.li               # 194.127.179.3
```

3. Admin-Panel → Domain `imap.li` → **Check**: jetzt alle Zeilen `ok`
   (MX, NIP-05, SPF, DKIM, DMARC).
4. Optional SPF verschärfen (Cloudflare): `imap.li` TXT auf
   `v=spf1 include:spf.imap.li -all` (ohne `mx`), danach Check erneut `ok`.
5. **Eingangstest**: Von einem externen Mailkonto an die Test-Adresse
   `preflight@imap.li` (bzw. deine npub-Adresse) schreiben. Parallel:

```sh
podman logs -f nostrmail-server
```

   Erwartung in der Ausgabe: `Delivered an email` (mit session/emailId/
   recipients/bytes und der Authentifizierung). Danach erscheint die Mail in
   Nostr Mail beim Empfänger-Key (Gift Wrap an die DM-Relays).
6. **Ausgangstest**: In Nostr Mail mit einem Admin-/Member-Key eine Mail von
   der `@imap.li`-Adresse an ein externes Konto schicken. Logausgabe:
   `Queued an email`, danach `Attempted an email` mit `delivered: 1`.
   Beim Empfänger im Header prüfen: `spf=pass`, `dkim=pass`
   (`Authentication-Results`).
7. **Abschlusstest**:

```sh
curl -fsS https://imap.li/healthz; echo
curl -fsS https://imap.li/ | grep -o '<title>[^<]*</title>' | head -1
podman ps --format '{{.Names}}\t{{.Status}}' | grep nostrmail
ss -lntp | grep -E ':(443|25|3100) '
podman logs --tail 100 nostrmail-server | grep -iE 'error|bounce' || echo "keine Fehler/Bounces"
```

**Prüfung / Erwartung**

- `dig MX imap.li` = `10 imap.li.` (auch über 8.8.8.8); Admin-Check alle `ok`.
- Eingang: Logzeile `Delivered an email`, Mail erscheint beim Empfänger über Nostr.
- Ausgang: Log `Queued an email` → `Attempted an email` mit `delivered: 1`;
  Empfänger empfängt, SPF und DKIM `pass`.
- Alle 5 Container `Up`, `/healthz` = `ok`, Ports wie oben.

**Rollback, falls etwas nicht klappt:** MX in Cloudflare zurück auf
`10 mail.unbox.at.` (TTL 300). Der alte Mailserver nimmt dann wieder alle Mail
an; auf dem VPS muss nichts zurückgebaut werden. Adressen/Domain im
Admin-Panel können bleiben.

---

## Danach

- **Updates**: `cd $REPO && git pull && bash $V/deploy.sh`. Nginx-Änderungen nach
  `$V/nginx/` einmalig mit `bash $V/install-nginx.sh` einspielen.
- **Weitere Domains verbinden**: Im Admin-Panel verbinden, MX auf `imap.li`,
  SPF `v=spf1 include:spf.imap.li -all`, DKIM aus der Domain-Seite. Wegen der
  Nginx-On-Demand-Lücke: NIP-05 auf `owner` stellen und in der Website der
  Domain `/.well-known/nostr.json` auf `https://imap.li/nip05/<domain>`
  weiterleiten — oder einen eigenen Nginx-Vhost + acme.sh-Cert auf diesem VPS
  anlegen.
- **Backup/Überwachung**: siehe `deploy/README.md` (Backups) und `README.md`
  (Troubleshooting, Logs, CSF/Podman-Ports).

---

## Anhang A — Stand der Inbetriebnahme (Checkliste)

Was auf dem VPS bereits steht und wie du es jederzeit nachprüfst:

| Punkt | Prüfbefehl | Soll |
|---|---|---|
| Nginx-Vhosts (Centmin) | `nginx -t` | `test is successful` |
| TLS `imap.li`/`nostr.imap.li` | `echo \| openssl s_client -connect imap.li:443 -servername imap.li 2>/dev/null \| openssl x509 -noout -issuer -dates` | `Let's Encrypt`, Kette ≥ 2 |
| Container | `podman ps --format '{{.Names}}\t{{.Status}}' \| grep nostrmail` | 5× Up, postgres `healthy` |
| API direkt/über Nginx | `curl -fsS http://127.0.0.1:3100/healthz; curl -fsS https://imap.li/healthz` | `ok` |
| Website | `curl -s -o /dev/null -w '%{http_code}\n' https://imap.li/admin` | `200` |
| NIP-05 `_smtp`/`preflight` | `curl -fsS 'https://imap.li/.well-known/nostr.json?name=_smtp'` | `{"names":{"_smtp":"<hex>"}}` |
| Domain/Adressen in der DB | `podman exec nostrmail-postgres psql -U nostrmail -d nostrmail -c "select domain,nip05 from domains;" -c "select domain,local_part from addresses;"` | `imap.li server`; Adressen |
| Eingehend SMTP | von extern Mail an `du@imap.li`; `podman logs --tail 20 nostrmail-server \| grep 'Delivered an email'` | `Delivered an email`, `spf/dkim/dmarc pass` |
| Relay/WebSocket | `curl -s -i -N --http1.1 --max-time 3 -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' https://nostr.imap.li/ \| head -1` | `HTTP/1.1 101 Switching Protocols` |
| CSF-Hook | `iptables -S FORWARD \| head -4` | `-A FORWARD -m conntrack --ctstate DNAT -j ACCEPT` + Netavark-Jump |
| Autostart | `systemctl is-enabled podman-restart.service` | `enabled` |
| TLS-Sync-Cron | `crontab -l \| grep sync-tls` | Eintrag vorhanden |
| PTR | `dig +short -x 194.127.179.3` | `imap.li.` |
| MX | `dig +short MX imap.li` / `dig @1.1.1.1 +short MX imap.li` | `10 imap.li.` |
| SPF | `dig +short TXT spf.imap.li` / `dig +short TXT imap.li` | `v=spf1 ip4:194.127.179.3 -all` / SPF mit `include:spf.imap.li` |
| Ausgehend 25 (Provider) | `timeout 5 bash -c 'cat </dev/null >/dev/tcp/159.69.72.33/25' && echo ok` | `ok` (sonst Provider-Ticket) |
| Outbox | `podman exec nostrmail-postgres psql -U nostrmail -d nostrmail -c "select address,status,attempts,response from outbound_recipients;"` | `delivered` |

## Anhang B — Die wichtigsten Stolpersteine

Ausführlich in `README.md` → „Stolpersteine aus der Inbetriebnahme“:

1. **Nginx-Binary** liegt unter `/usr/local/sbin/nginx` (Centmin `--sbin-path`).
2. **Cert-Pfade**: Centmin-LE-Dateien sind `…-acme-ecc.cer/.key`; `.crt/.key`
   sind selbstsigniert. Vhosts/`sync-tls.sh` zeigen auf `-acme-ecc`.
3. **Cloudflare-Token**: `cfut_…` ist gültig; `check_cfapi` prüft nur
   `/user/tokens/verify`. Die Zonen-Antwort muss `#dns_records:write` in
   `permissions` zeigen (`Zone:Zone Read` + `Zone:DNS Edit`). Bearbeiten ändert
   den Token-Wert nicht. Zugangsdaten liegen in
   `/etc/centminmod/custom_config.inc` (bzw. `acmetool-config.ini`).
4. **SPF-Loop vermeiden**: `SPF_INCLUDE=spf.imap.li` (nur TXT, kein Cert/Vhost).
5. **Podman/Compose**: `default: {}` im `networks`-Block; `resolver` und
   `redis` sind `internal`; Unbound hängt zusätzlich am `default`-Netz;
   voll qualifizierte Images.
6. **CSF `csf -r`** flusht Netavark-Regeln und setzt `FORWARD` auf DROP:
   `/etc/csf/csfpost.sh` (= `deploy/vps/csfpost.sh`) ausführen lassen
   (`podman network reload --all` + `FORWARD -m conntrack --ctstate DNAT -j ACCEPT`).
   Lokale Tests umgehen FORWARD — Erreichbarkeit immer von extern prüfen.
7. **Ausgehend Port 25** ist beim Provider gesperrt (SYN raus, kein SYN-ACK;
   443/465/587 gehen) → Provider-Ticket; **PTR** `194.127.179.3 → imap.li`
   ebenfalls Provider.
8. **IPv6**: Container haben kein IPv6; `delivery.ts` löst MX-Hosts seit
   Commit `88e71cc` nach IPv4 auf (sonst `ENETUNREACH` bei AAAA).
9. **Relay-Refusals** (`kind:1`/`30078`, „only takes gift wraps“) sind normal,
   wenn ein Client `wss://nostr.imap.li` als normalen Relay eingetragen hat.
10. **Exec-Bit**: `git config core.fileMode false` + Skripte mit `bash …`.

## Anhang C — Offene Punkte

- **Provider**: ausgehend TCP 25 für `194.127.179.3` freischalten lassen (Ticket
  siehe README). Danach `podman restart nostrmail-server`, pending-Mail an
  `max@mojomail.me` wird zugestellt, Ausgangstest aus Nostr Mail wiederholen
  (`Queued an email` → `Attempted an email … delivered: 1`; Empfänger-Header
  `spf=pass dkim=pass`).
- Optional SPF verschärfen: TXT `imap.li` → `v=spf1 include:spf.imap.li -all`,
  Domain-Check erneut.
- Optional Backups: `age`, `BACKUP_RECIPIENT`, `deploy/vps/backup.sh` +
  `deploy/pull-backup.sh` auf einer zweiten Maschine.
- Optional weitere Domains: `nip05: owner` + Relay auf
  `https://imap.li/nip05/<domain>` (siehe README Abschnitt 7).

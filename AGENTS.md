# AGENTS.md

Hinweise für KI-Assistenten, die in diesem Repository arbeiten.

## Sprache & Arbeitsweise

- **Mit dem Betreiber wird Deutsch gesprochen.** Code, Kommentare und
  Commit-Nachrichten bleiben im Stil des Upstream-Projekts (Englisch,
  Präfixe wie `server:`, `web:`, `deploy:`, `deploy/vps:`).
- **Jede Änderung wird committet und nach `origin/main` gepusht**
  (`git push origin main`), sofern der Betreiber nichts anderes sagt.
- Auf dem VPS wird **nicht** im Repo editiert (Ausnahme: die ignorierte
  `deploy/vps/.env`). Änderungen kommen ausschließlich über Commit + Push;
  auf dem VPS danach `cd /opt/nostr-mail && git pull --ff-only`.
- Das Repo speichert **kein Exec-Bit** (Shakespeare-VFS): Skripte mit
  `bash …` aufrufen, auf dem VPS `git config core.fileMode false` setzen.
- Keine Secrets ins Repo (`.env`, `deploy/vps/tls/`, Token, nsec). Der
  Admin-nsec gehört in einen Passwort-Manager, nicht in Dateien.

## Projekt

Nostr Mail Server: SMTP↔Nostr-Gateway („SimpleLogin für Nostr“).

| Pfad | Inhalt |
|------|--------|
| `server/` | API, SMTP-Ein-/Ausgang, Relay, Blossom. TypeScript, Fastify, Postgres, smtp-server, nodemailer, nostr-tools. Tests mit Vitest. |
| `web/` | Statische Website (Astro + React + Tailwind), Seiten als `<name>.html` plus 11 Sprachen (`src/i18n/<code>.ts`). API wird auf derselben Origin erwartet (NIP-98). |
| `deploy/` | Upstream: Docker Compose + Caddy (`compose.yml`, `Caddyfile`, `README.md`). |
| `deploy/vps/` | **Produktiv-Deployment auf imap.li**: Centmin-Mod-Nginx auf dem Host + Podman (kein Caddy/web-Container). Siehe `deploy/vps/README.md` und `deploy/vps/RUNBOOK.md`. |

Weiterführende Doku: `README.md` (Überblick), `server/README.md` (API, SMTP,
Sicherheit), `web/README.md` (Seiten, i18n), `deploy/vps/README.md`
(Pfade/Stolpersteine), `deploy/vps/RUNBOOK.md` (10 Schritte + Checkliste).

## Checks & Tests

Biome-Konfiguration liegt zentral in `biome.json` (2 Spaces, Single Quotes,
keine Semikolons, 120 Zeichen, Import-Sortierung).

```sh
# server
cd server
npm run check        # Biome (check:write korrigiert)
npm run typecheck
npm test             # Vitest; Repository-Tests brauchen TEST_DATABASE_URL
npm run build        # tsc

# web
cd web
npm run check
npm run typecheck    # astro check
npm test
npm run build        # dist/, jede Seite als <name>.html + <locale>/…
```

CI (`.github/workflows/ci.yml`) fährt `check`, `typecheck`, `test`, `build`
für beide Pakete; die Server-Tests laufen gegen echtes Postgres 18
(`TEST_DATABASE_URL=postgres://nostrmail:nostrmail@localhost:5432/nostrmail`).
Wenn die Umgebung kein Node/Postgres hat, ehrlich vermerken, dass Checks nicht
liefen.

## Code-Konventionen

- TypeScript, ESM; im Server werden relative Importe mit `.js`-Endung
  geschrieben (`./config.js`), Pfade/URLs kommen aus `server/src/config.ts`.
- Fastify-Routen liegen in `server/src/handlers/`; sie authentifizieren mit
  NIP-98 (`authenticate`, `authenticateAdmin` in `handlers/auth.ts`). Der
  Proxy muss `Host` und Pfad unverändert durchreichen (NIP-98 bindet an
  Host + Pfad, Schema wird ignoriert).
- SMTP-Eingang: `server/src/smtp.ts` (STARTTLS nur mit `TLS_CERT_FILE` +
  `TLS_KEY_FILE`; `disabledCommands`), Ausgang: `server/src/outbox.ts` +
  `delivery.ts`. Mailversand nur wenn `checks.spf` und `checks.dkim` `ok`
  sind (`records.ts:sendsMail`).
- DNS-Prüfungen/erwartete Records: `server/src/records.ts` (`expectedRecords`,
  `checkServerRecords`); SPF-Format `v=spf1 include:<SPF_INCLUDE> ~all`.
- Neue Texte der Website in allen 11 `web/src/i18n/*.ts` ergänzen (TypeScript
  erzwingt Vollständigkeit gegenüber `en.ts`).
- Kommentare erklären das „Warum“, kurz und im Stil der Datei.

## VPS-Deployment (imap.li) — wichtige Fakten

- **Nginx**: Centmin Mod, Binary `/usr/local/sbin/nginx` (`--sbin-path`),
  Vhosts in `/usr/local/nginx/conf/conf.d/{imap.li,nostr.imap.li}.ssl.conf`
  (aus `deploy/vps/nginx/`, Installation mit `bash deploy/vps/install-nginx.sh`,
  Backups unter `/root/nostrmail-nginx-backup-*`). Webroot
  `/home/nginx/domains/imap.li/public` (Deploy per `rsync --delete`,
  Centmin-Fehlerseiten bleiben).
- **TLS**: Centmin-acmetool legt LE-Dateien als
  `ssl/<domain>/<domain>-acme-ecc.cer|.key` ab; die `.crt`/`.key` daneben sind
  selbstsigniert. `sync-tls.sh` kopiert Fullchain+Key nach
  `deploy/vps/tls/` (uid/gid 10001, 600; Cron stündlich) für STARTTLS im
  Container.
- **Cloudflare**: Zugangsdaten in `/etc/centminmod/custom_config.inc`
  (`CF_DNSAPI_GLOBAL='y'`, `CF_Token` = `cfut_…`, `CF_Account_ID`).
  `acmetool.sh check_cfapi` prüft nur `/user/tokens/verify`; entscheidend ist
  `#dns_records:write` in `permissions` der Zonen-Antwort (Token: Zone:Read +
  DNS:Edit). `acme.sh --install-cert` muss auf die `-acme-ecc`-Pfade zeigen.
- **DNS**: A `imap.li`/`nostr.imap.li` = `194.127.179.3`, kein AAAA; PTR beim
  Provider = `imap.li`; `spf.imap.li` **nur TXT** `v=spf1 ip4:194.127.179.3 -all`;
  SPF von `imap.li` enthält `include:spf.imap.li`; MX `10 imap.li`;
  DKIM `nostrmail._domainkey.imap.li` kommt aus dem Admin-Panel.
- **SPF_INCLUDE**: in `.env` `spf.imap.li` (nicht `imap.li`!), sonst
  Selbstinclude-Loop. `MEMBERS_ONLY_ADDRESSES=true` (in `.env` gesetzt) lässt
  auf geteilten Domains nur Admins/Mitglieder Adressen anlegen
  (`403 members_only`; die npub-Adresse bleibt für alle).
- **Podman/Compose** (`deploy/vps/compose.yml`, podman-compose 1.5):
  Projekt `nostrmail`, Container `nostrmail-{postgres,server,rspamd,redis,unbound}`.
  Ports: `194.127.179.3:25→2525` (Postfix behält `127.0.0.1:25`),
  `127.0.0.1:3100→3000` (API/Relay/Blossom für Nginx). Images voll qualifiziert.
  Netze: `default` explizit deklariert, `resolver` (192.0.2.0/24) und `redis`
  `internal`; Unbound hängt zusätzlich am `default`-Netz (Rekursion) und hat
  `192.0.2.254`. Container haben kein IPv6; `delivery.ts` löst MX-Hosts deshalb
  per `createIpv4Lookup` auf IPv4 auf.
- **CSF-Firewall**: `csf -r` flusht alle iptables/nftables-Tabellen inklusive
  Netavark-Ketten und setzt `FORWARD` auf DROP. `/etc/csf/csfpost.sh`
  (= `deploy/vps/csfpost.sh`) macht `podman network reload --all` und setzt
  `FORWARD -m conntrack --ctstate DNAT -j ACCEPT`. Ohne diesen Hook ist kein
  veröffentlichter Container-Port erreichbar (auch nicht für andere Projekte).
  Lokale Tests von der VPS umgehen FORWARD — Erreichbarkeit von extern prüfen.
- **Ausgehend 25** ist beim Provider gesperrt (Clouvider: „No emails“, AGB
  6.6); ohne 25 kein Direktversand, Empfang unabhängig. Dafür gibt es den
  Relay-Modus des Servers: `SMTP_RELAY_HOST`, `SMTP_RELAY_PORT`,
  `SMTP_RELAY_USER`, `SMTP_RELAY_PASS`, `SMTP_RELAY_TLS` (`starttls` für
  587/2525/2587, `implicit` für 465/2465; ohne `SMTP_RELAY_TLS` inferiert) in
  `deploy/vps/.env` — siehe `server/src/config.ts:parseSmtpRelay` und
  `delivery.ts`. Getestete Kandidaten: Resend, SMTP2GO, Mailgun EU,
  Cloudflare Email Sending (465 implicit, User `api_token`). Der Relay
  (`wss://nostr.imap.li`) nimmt absichtlich nur Gift Wraps an — „Refused an
  event … kind:1/30078“ ist normal, wenn ein Client ihn als normalen Relay
  nutzt.

## Deployment-Ablauf

```sh
# hier: ändern, Checks, committen, pushen
git add -A && git commit -m "…" && git push origin main

# auf dem VPS
cd /opt/nostr-mail && git pull --ff-only
bash deploy/vps/deploy.sh               # Website bauen/rsync + podman-compose up -d --build
bash deploy/vps/install-nginx.sh        # nur bei Änderungen in deploy/vps/nginx/
```

Konfiguration auf dem VPS: `/opt/nostr-mail/deploy/vps/.env` (600), Vorlage
`deploy/vps/.env.example`. Backups optional über `deploy/vps/backup.sh`
(ersetzen das Docker-Compose-`deploy/backup.sh` des Upstreams).

Vor jedem „fertig“: relevante Prüfungen aus `deploy/vps/RUNBOOK.md`
(Anhang A) nennen bzw. ausführen, z. B. `https://imap.li/healthz`,
`podman ps`, `nginx -t`, Log auf `Delivered an email`/`Attempted an email`.

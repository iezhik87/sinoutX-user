# Installing the personal self-hosted edition

This repository is the single-user SinoutX edition. It uses your server and API
keys. The first account owns the instance; further registration is closed.
It has no admin panel, team sharing, cloud billing, marketing server or private
browser laboratory. The optional public-search Chromium service is separate
from that laboratory and is included.

## Requirements

- Linux server with Bash, Python 3.9+, Docker Engine with BuildKit and Docker
  Compose supporting `up --wait`. Install Git and `flock` (util-linux) for updates.
- Allow 8 GB RAM for the build. Leave room for the Docker build cache, local
  models and backups. Check `docker system df` and `df -h` before upgrading.
- The first build needs outbound access to image registries, Alpine, npm,
  Prisma, GitHub and the Go module proxy. Object storage is built from
  [MinIO source](https://github.com/minio/minio/tree/7aac2a2c5b7c882e68c1ce017d8256be2feea27f).
  BuildKit checks the source archive digest in `scripts/minio.Dockerfile`.
  Keep the MinIO data volume when updating. No host installation of Go is needed.
- A domain and a reverse proxy with TLS if exposing the app to the internet.

## Install

The repository is public: no GitHub token is needed.

```bash
git clone https://github.com/iezhik87/sinoutX-user.git
cd sinoutX-user
bash install.sh
```

For a ZIP download run the last command in the extracted directory. The installer
asks for the app URL and optional Search and Chromium services. Press Enter for
the local defaults. Search stores query history. Chromium needs extra memory.
ONLYOFFICE requires a separate domain and is configured after installation.
Use `--lang en`, `--lang ru` or `--lang be` to select the language.

```bash
# Validate without starting services or saving credentials
bash install.sh --check
# Example unattended first installation
bash install.sh --yes --url https://notes.example.com --search --browser-search
```

The installer generates independent credentials and saves them in a private
`.env`. Keep an encrypted copy separately, especially `ENCRYPTION_KEY`.
Rerun `bash install.sh` without setup flags to reuse this file after interruption.
If you lose it, restore the original file before starting containers.
A matching Compose project with existing containers or volumes blocks fresh
installation. For a renamed installation check your project name and
volume mappings manually. Never copy the populated file into Git.

The installer checks the local gateway, API and edition. Verify external TLS
and proxy routing separately. If startup fails, inspect `docker compose ps`
and `docker compose logs --tail=60 backend nginx frontend` locally.

If downloads fail, check the first error in the build output. For a slow
machine, retry with `COMPOSE_PARALLEL_LIMIT=1 bash install.sh`. For a storage
build failure, use `docker compose --progress plain build minio` to see the
failing step. Keep checksum verification enabled. Resume with `bash install.sh`.

The first build/download can take several minutes. Backend startup applies the
database migrations automatically. Open your configured URL and choose the
interface language. Create the owner account, then name your personal workspace.
If email verification is configured, verify your address and sign in to continue.
You can connect your AI provider now or skip this step and return to Settings
later. Choose the home widgets and theme, then open the dashboard.

The server remembers the last setup step after account creation. Language,
theme and home widgets are preferences for the current browser. Existing
accounts do not enter setup when upgrading. A second account cannot
register in solo mode. The instance owner is not charged by SinoutX; providers
charge for calls made using your keys.

Solo mode disables billing, instance administration and adding collaborators
on the server. Workspace backups remain available. Use a fresh database for
a new personal installation. Changing the edition flag on a shared database
does not revoke existing access or delete other accounts.

## Domain and TLS

New automated installations bind **127.0.0.1:8090**. Use an SSH tunnel
to port 8090 on the server to register privately from your computer.
Keep the instance private until the owner is registered.
For a proxy on the host, keep the loopback binding. For a containerized proxy
set `SINOUT_BIND` to a host interface reachable by that proxy, restrict access
to it, then run `docker compose up -d nginx`. Set `APP_URL` and `CORS_ORIGIN`
to the external HTTPS origin and rerun `bash install.sh` after changes.
Existing manual installations without `SINOUT_BIND` retain the old port mapping.
The app uses port **8090**. There is no landing page or port 8091 in this
edition. Point your reverse proxy to the Docker host's port 8090, enable TLS and
WebSocket support, and allow long-lived AI streaming responses. If the proxy
runs in a container, use a reachable host address rather than that container's
own `127.0.0.1`. Keep database, Redis, object storage and other internal services
off public interfaces.

## Optional project editors and mail

Projects, the 3D board, calendar, file previews and task rules are included
in the standard build. No hosted account is required.

- **ONLYOFFICE** requires a separate hostname on your reverse proxy. Follow
  [the Docs setup guide](docs/onlyoffice.md). Run
  `bash scripts/enable-onlyoffice.sh prepare docs.example.org` with your own
  DNS name, configure HTTPS and WebSockets, then run
  `bash scripts/enable-onlyoffice.sh on`. Use `check` to verify the connection.
  Leave the office settings empty for built-in previews only.
- **Mail** supports IMAP/SMTP and optional Gmail OAuth. For Gmail register
  the exact public app origin with the path `/mail` as the callback,
  e.g. `https://notes.example.com/mail`. Set your own `GMAIL_CLIENT_ID` and
  `GMAIL_CLIENT_SECRET` in `.env`, keep `ENCRYPTION_KEY` unchanged and run
  `docker compose up -d backend`. See [mail setup](docs/MAIL.md).

## Search

SearXNG is included in the base stack. Optional Serper is configured using
`SEARCH_API=serper` and `SEARCH_API_KEY` in `.env`. Check from the backend network:

```bash
bash scripts/search-doctor.sh "погода Минск"
# This makes one Serper call and consumes API quota:
bash scripts/search-doctor.sh --api-only "погода Минск"
```

Browser search is an optional fallback, off by default. Enable it explicitly:

```bash
bash scripts/enable-browser-search.sh fallback
docker compose --profile browser-search up -d --no-deps --wait --wait-timeout 90 browser-search
bash scripts/search-doctor.sh --browser-only "погода Минск"
```

The setup script generates a separate internal token and preserves provider
keys. Search may still be blocked by the provider. This service does not solve
CAPTCHAs or share login sessions. Its memory limit is 1 GB; allow extra RAM for
it. Disable browser search by setting `BROWSER_SEARCH_MODE=off` in `.env` and
recreating the backend; the container can be stopped separately.

### Optional Search service

Search works without this service. To use it, install Python 3 on the host,
start the base stack, then run the following commands from the checkout.
The diagnostic query may consume provider quota.

```bash
bash scripts/enable-search-service.sh on
bash scripts/search-doctor.sh --service-only "Minsk weather"
```

The service keeps a persistent history in the Docker volume `search_logs`.
It can include user IDs, queries, visited URLs and page excerpts. Treat the
volume and its backups as private. The solo edition has no admin history UI.
To return to the built-in search path, run `bash scripts/enable-search-service.sh off`.
This leaves the history intact.

## Agent memory and Code

Open **Agent memory** to review facts, compare conflicting values and inspect
earlier texts. Personal memory is separate from each project's decisions.
For SinoutX Code, connect the client to this instance with your own API key
and choose SinoutX as the memory location. Run `sinout memory id` inside the
project folder to identify its notes. The Code client is installed separately.

## Back up or transfer an installation

Use Bash, Python 3.9+, Docker Compose and Linux `flock` (util-linux). Finish
editing documents first. Leave the stack running. The script stops writers
temporarily and starts them again even if creating the copy fails.

```bash
bash backup.sh --check
bash backup.sh
```

Copy the **whole** printed directory, including the hidden `.env` and
`manifest.json`. Use an encrypted transfer and storage location. The backup
contains plaintext keys and private data. It uses the same snapshot format
as the updater below. Only running optional services are captured. Start
Search and ONLYOFFICE first if you need their volumes. Redis, local browser
preferences, models, external mailboxes and the reverse proxy are outside
the snapshot. Meilisearch rebuilds its index on startup.

### Restore onto a new server

Use a trusted copy and a fresh checkout of the same or a compatible newer
Community release. **Do not run install.sh first.** Use a new Compose project
name (a new checkout directory), empty storage and a free local port 8090.
Keep the destination isolated from live integrations while testing. On a
permanent move, stop the old instance before starting the new one so that
scheduled actions and mail connections only run once.

```bash
# Replace the example path with the directory containing manifest.json
bash restore.sh /secure/path/to/snapshot
bash restore.sh /secure/path/to/snapshot --apply
```

The first command checks file hashes, archive members and the dump header
without writing data. Checksums alone cannot authenticate a backup. The
second command checks for existing data, builds images, restores files
into new named volumes, then imports PostgreSQL in a single transaction.
It preserves the original encryption key and credentials. If interrupted,
keep the snapshot and inspect the new project before trying another empty
destination. No cleanup or overwrite of existing data happens automatically.

The restored gateway binds to `127.0.0.1:8090`. Old host storage and backup
paths are cleared. Review `APP_URL`, `CORS_ORIGIN`, mail redirects, external
credentials and the proxy before exposing the instance. ONLYOFFICE stays
disabled until you configure its proxy and run the setup commands again.
Verify that you can sign in with the original account, open a document,
download an older attachment and read a previous conversation.

## Updates and backups

Use a clean Git checkout on `main` with the original `.env`, Linux `flock`
(util-linux) and the same Compose project and storage paths. Finish edits in
ONLYOFFICE first. Allow room for the image build and one uncompressed copy of
the file volumes on the parent filesystem. Keep an independent off-host backup.
For ZIP installations or custom Compose overrides, plan a manual upgrade.

```bash
cd /path/to/sinoutX-user
bash update.sh --check
bash update.sh
docker compose ps
curl http://localhost:8090/health
```

The check fetches the target commit and validates both configurations against
running services without changing the checkout or stopping containers. The
updater builds in a disposable Git worktree, stops writers and creates a
private directory in `../.sinoutx-backups-<project>/`. The copy includes
the original **plaintext .env**, PostgreSQL custom dump, MinIO data, uploads,
active Search logs and active ONLYOFFICE data, cache and database. Keep the
directory private. The manifest lists commits, paths and checksums. Copies
are not pruned automatically. Redis, Meilisearch and downloaded models stay
on their existing volumes and are not archived.

Only a fast-forward is allowed. Active profiles are preserved. Prisma applies
migrations during backend startup. The script recreates the gateway and checks
the local site, health and personal edition flags. A failed pre-switch snapshot
restarts previously running containers. After switching versions, resolve the
startup error and repeat `bash update.sh` with the same configuration to resume.
Never revert just the code after a database migration. The updater does not
automatically restore a snapshot or delete volumes. `bash deploy.sh` in this
edition now calls the same updater.

### First upgrade from a release without update.sh

Run this from the root of the existing public Git checkout. Check that
`origin` points to the trusted public repository. The helper files are
read from the fetched branch without changing the installed version.

```bash
git fetch origin main
tools=$(mktemp -d)
git archive FETCH_HEAD update.sh scripts/update-personal.py scripts/install-personal.py | tar -x -C "$tools"
bash "$tools/update.sh" --check
bash "$tools/update.sh"
```

Logs:

```bash
docker compose logs --tail=80 backend
docker compose logs --tail=80 frontend nginx
docker compose --profile browser-search logs --tail=80 browser-search
```

The common core includes the authenticated Code client APIs, model tiers and
the price-limit checks. They do not require enabling the multi-user admin UI.
See [README.md](README.md) for features, API keys, MCP and optional services.

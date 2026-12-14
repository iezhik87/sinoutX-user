#!/bin/bash
set -e

cd "$(dirname "$0")"

# Commit that was actually deployed last time (not just the previous pull).
# Lets us detect everything changed since the last successful deploy, even if
# code was pulled in between by another command (e.g. migrate-storage.sh).
PREV_DEPLOYED=$(cat .last-deploy 2>/dev/null || true)

echo "==> Pulling latest code..."
git pull

# Record the deployed version so the admin panel can show what's running.
# Persisted into .env so every `docker compose` invocation sees it.
APP_VERSION=$(git rev-parse --short HEAD)
APP_BUILT_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)
echo "==> Deploy version: $APP_VERSION ($APP_BUILT_AT)"
touch .env
grep -v -E '^(APP_VERSION|APP_BUILT_AT)=' .env > .env.tmp 2>/dev/null || true
mv .env.tmp .env
printf 'APP_VERSION=%s\nAPP_BUILT_AT=%s\n' "$APP_VERSION" "$APP_BUILT_AT" >> .env

# Diff against the last *deployed* commit when we know it AND it is still an
# ancestor of HEAD. Existence alone is not enough: after a history rewrite the
# old SHA lingers in the object store but describes a tree from a dead branch,
# so diffing against it reports phantom changes (or none) until gc drops it.
if [ -n "$PREV_DEPLOYED" ] \
  && git cat-file -e "${PREV_DEPLOYED}^{commit}" 2>/dev/null \
  && git merge-base --is-ancestor "$PREV_DEPLOYED" HEAD 2>/dev/null; then
  echo "==> Comparing against last deployed commit: $PREV_DEPLOYED"
  CHANGED=$(git diff "$PREV_DEPLOYED" HEAD --name-only)
else
  if [ -n "$PREV_DEPLOYED" ]; then
    echo "==> $PREV_DEPLOYED is not an ancestor of HEAD (history rewritten?) — rebuilding everything"
    CHANGED=$(git ls-files)
  else
    CHANGED=$(git diff HEAD@{1} HEAD --name-only 2>/dev/null || git diff HEAD~1 HEAD --name-only)
  fi
fi

BACKEND_CHANGED=false
FRONTEND_CHANGED=false
MCP_CHANGED=false
COLLAB_CHANGED=false
COMPOSE_CHANGED=false
SEARXNG_CHANGED=false
BROWSER_SEARCH_CHANGED=false
SEARCH_SERVICE_CHANGED=false

echo "$CHANGED" | grep -q "^packages/backend/" && BACKEND_CHANGED=true
echo "$CHANGED" | grep -q "^packages/frontend/" && FRONTEND_CHANGED=true
echo "$CHANGED" | grep -q "^packages/mcp-server/" && MCP_CHANGED=true
echo "$CHANGED" | grep -q "^packages/collab-server/" && COLLAB_CHANGED=true
echo "$CHANGED" | grep -qE "^docker-compose\.yml|^nginx/" && COMPOSE_CHANGED=true
# Настройки поисковика живут отдельной папкой и монтируются в контейнер. Их
# правки не трогают ни один пакет, поэтому деплой говорил «изменений нет» и
# уходил, оставив поиск на старом конфиге.
echo "$CHANGED" | grep -q "^searxng/" && SEARXNG_CHANGED=true
echo "$CHANGED" | grep -q "^search-browser/" && BROWSER_SEARCH_CHANGED=true
echo "$CHANGED" | grep -q "^search-service/" && SEARCH_SERVICE_CHANGED=true
# Корневые package.json / package-lock.json общие для всех пакетов (workspaces).
# Обновление зависимостей меняло только lock-файл, скрипт говорил «изменений нет»
# и оставлял в контейнерах старые версии библиотек, в том числе с уязвимостями.
if echo "$CHANGED" | grep -qE "^package(-lock)?\.json$"; then
  echo "==> Root package.json/lock changed — rebuilding all packages..."
  BACKEND_CHANGED=true
  FRONTEND_CHANGED=true
  MCP_CHANGED=true
  COLLAB_CHANGED=true
fi

if [ "$BACKEND_CHANGED" = false ] && [ "$FRONTEND_CHANGED" = false ] && [ "$MCP_CHANGED" = false ] && [ "$COLLAB_CHANGED" = false ] && [ "$COMPOSE_CHANGED" = false ] && [ "$SEARXNG_CHANGED" = false ] && [ "$BROWSER_SEARCH_CHANGED" = false ] && [ "$SEARCH_SERVICE_CHANGED" = false ]; then
  echo "==> No relevant changes detected. Done."
  exit 0
fi

if [ "$SEARCH_SERVICE_CHANGED" = true ] || [ "$COMPOSE_CHANGED" = true ]; then
  SEARCH_SERVICE_ACTIVE="$(docker compose config --format json | python3 -c 'import json,sys; print(str(json.load(sys.stdin)["services"]["backend"].get("environment", {}).get("SEARCH_SERVICE_ENABLED", "false")).lower())')"
  if [ "$SEARCH_SERVICE_ACTIVE" = true ] || docker compose --profile search ps --status running --services | grep -qx 'search-service'; then
    echo "==> SinoutX Search changed — rebuilding enabled service..."
    docker compose --profile search build search-service
    docker compose --profile search up -d --no-deps search-service
  else
    echo "==> SinoutX Search is not running — leaving it disabled."
  fi
fi

if [ "$BROWSER_SEARCH_CHANGED" = true ]; then
  if docker compose --profile browser-search ps --status running --services | grep -qx 'browser-search'; then
    echo "==> Browser search changed — rebuilding enabled service..."
    docker compose --profile browser-search build browser-search
    docker compose --profile browser-search up -d --no-deps browser-search
  else
    echo "==> Browser search is optional and not running — leaving it disabled."
  fi
fi

if [ "$SEARXNG_CHANGED" = true ]; then
  echo "==> Search settings changed — restarting searxng..."
  # Файл примонтирован, пересобирать нечего: контейнер читает настройки
  # только при старте.
  docker compose up -d --force-recreate --no-deps searxng
fi

if [ "$BACKEND_CHANGED" = true ]; then
  echo "==> Backend changed — rebuilding..."
  docker compose build --no-cache backend
  docker compose up -d --no-deps backend
  echo "==> Waiting for backend to be healthy..."
  for i in $(seq 1 30); do
    if docker compose ps backend | grep -q "healthy"; then
      echo "==> Backend is healthy."
      break
    fi
    sleep 2
  done
fi

if [ "$FRONTEND_CHANGED" = true ]; then
  echo "==> Frontend changed — rebuilding..."
  docker build --no-cache -t sinout-frontend:latest packages/frontend/
  docker compose up -d --no-deps frontend
fi

if [ "$MCP_CHANGED" = true ]; then
  echo "==> MCP server changed — rebuilding..."
  docker compose build mcp-server
  docker compose up -d --no-deps mcp-server
fi

if [ "$COLLAB_CHANGED" = true ]; then
  echo "==> Collab server changed — rebuilding..."
  docker compose build collab-server
  docker compose up -d --no-deps collab-server
fi

if [ "$COMPOSE_CHANGED" = true ]; then
  echo "==> docker-compose.yml or nginx changed — restarting affected services..."
  docker compose up -d
fi

# Always re-apply the backend env so the deploy version updates even when only
# the frontend changed. compose recreates the container only because APP_VERSION
# changed; if it was already rebuilt above this is a no-op.
if [ "$BACKEND_CHANGED" = false ] && [ "$COMPOSE_CHANGED" = false ]; then
  echo "==> Refreshing backend deploy version..."
  docker compose up -d --no-deps backend
  BACKEND_CHANGED=true  # ensure nginx re-resolves the new backend IP below
fi

# Reload nginx when either (a) backend/frontend were recreated — they get a new
# internal IP and the static `upstream` blocks resolve only once at start, so
# without a reload nginx proxies to the old dead IP and 502s; or (b) nginx.conf
# itself changed — a bind-mounted config is NOT picked up by `up -d`, it needs an
# explicit reload (otherwise config edits silently never deploy).
if [ "$BACKEND_CHANGED" = true ] || [ "$FRONTEND_CHANGED" = true ] || [ "$COMPOSE_CHANGED" = true ]; then
  echo "==> Reloading nginx (re-resolve upstream IPs / pick up nginx.conf changes)..."
  docker compose exec -T nginx nginx -s reload || docker compose restart nginx
fi

# Remember what we just deployed, so the next run diffs from here.
git rev-parse HEAD > .last-deploy

echo ""
echo "==> Deploy complete!"
docker compose ps

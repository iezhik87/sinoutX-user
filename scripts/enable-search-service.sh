#!/usr/bin/env bash
# Explicit rollout/rollback of the private Search API. No provider keys are changed.
set -euo pipefail
cd "$(dirname "$0")/.."
MODE="${1:-on}"
case "$MODE" in on|off) ;; *) echo 'Usage: bash scripts/enable-search-service.sh [on|off]'; exit 1;; esac
command -v python3 >/dev/null || { echo 'python3 is required'; exit 1; }
docker compose version >/dev/null
python3 - "$MODE" <<'PY'
import os
from pathlib import Path
import re
import secrets
import shlex
import stat
import sys
import tempfile

p = Path('.env')
if not p.is_file():
    raise SystemExit('Create and configure .env first')
text = p.read_text(encoding='utf-8')
updates = {'SEARCH_SERVICE_ENABLED': 'true' if sys.argv[1] == 'on' else 'false'}
if sys.argv[1] == 'on':
    lines = re.findall(r'^(?:export\s+)?SEARCH_SERVICE_TOKEN=(.*)$', text, re.M)
    parts = shlex.split(lines[-1], comments=True) if lines else []
    if not parts or not parts[0]:
        updates['SEARCH_SERVICE_TOKEN'] = secrets.token_hex(32)
    elif not re.fullmatch(r'[a-fA-F0-9]{64,128}', parts[0]):
        raise SystemExit('Existing SEARCH_SERVICE_TOKEN is invalid; use 64–128 hex characters')
for key, value in updates.items():
    pattern = r'^(?:export\s+)?' + key + r'=[^\r\n]*$'
    if re.search(pattern, text, re.M): text = re.sub(pattern, lambda _: key + '=' + value, text, flags=re.M)
    else: text = text.rstrip('\n') + '\n' + key + '=' + value + '\n'
with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir='.', prefix='.env.search-service-', delete=False) as out:
    temporary = out.name
    out.write(text)
try:
    os.chmod(temporary, stat.S_IMODE(p.stat().st_mode))
    os.replace(temporary, p)
finally:
    if os.path.exists(temporary): os.unlink(temporary)
print('SinoutX Search: ' + sys.argv[1] + '; credential not displayed.')
PY

if [ "$MODE" = on ]; then
  docker compose --profile search build search-service backend
  # Attach SearXNG to its dedicated Search network, also on existing installations.
  docker compose up -d --no-deps searxng
  docker compose --profile search up -d --no-deps search-service
  docker compose --profile search exec -T search-service node -e "(async()=>{for(let i=0;i<20;i++){try{if((await fetch('http://127.0.0.1:8092/health')).ok)return}catch{}await new Promise(r=>setTimeout(r,500))}process.exit(1)})()"
fi
docker compose up -d --no-deps --force-recreate backend
docker compose exec -T nginx nginx -s reload || docker compose restart nginx
if [ "$MODE" = on ]; then
  echo 'Verify: bash scripts/search-doctor.sh --service-only "педагог дополнительного образования Беларусь оклад"'
else
  echo 'Legacy search restored. The unused Search container can be stopped separately.'
fi

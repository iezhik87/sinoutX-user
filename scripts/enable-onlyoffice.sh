#!/usr/bin/env bash
# Run after deploy.sh. No host port is exposed.
set -euo pipefail
cd "$(dirname "$0")/.."
mode=${1:-prepare}
case "$mode" in prepare|on|off|check) ;; *) echo 'Usage: bash scripts/enable-onlyoffice.sh prepare|on|off|check [docs.example.org]'; exit 2;; esac
test -f .env || { echo 'Missing .env'; exit 1; }
command -v python3 >/dev/null || { echo 'Install python3 first'; exit 1; }
office_env() {
  python3 - "$1" "$mode" "${network:-}" "$domain" <<'PY'
import os,re,secrets,sys,tempfile,shlex
from pathlib import Path
action,mode,network,domain=sys.argv[1:]
p=Path('.env')
if p.is_symlink(): sys.exit('Edit the linked .env manually')
text=p.read_text(encoding='utf8')
def pattern(k): return r'^[ \t]*(?:export[ \t]+)?'+k+r'[ \t]*=[ \t]*([^\n]*)$'
def get(k):
    vals=re.findall(pattern(k),text,re.M)
    parts=shlex.split(vals[-1],comments=True) if vals else []
    return parts[0] if parts else ''
if action=='resolve':
    if not domain:
        active=re.fullmatch(r'https://([^/]+)/?',get('ONLYOFFICE_URL'))
        active=active.group(1) if active else ''
        pending=get('ONLYOFFICE_SETUP_DOMAIN')
        domain=(pending or active) if mode=='on' else (active or pending)
    labels=domain.split('.')
    if len(domain)>253 or len(labels)<2 or any(not re.fullmatch(r'[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?',label) for label in labels):
        sys.exit('Specify your Docs DNS name, e.g. bash scripts/enable-onlyoffice.sh '+mode+' docs.example.org')
    print(domain.lower())
    sys.exit(0)
updates={}
if mode=='prepare':
    secret=get('ONLYOFFICE_JWT_SECRET') or secrets.token_hex(32)
    if not re.fullmatch('[a-fA-F0-9]{64,128}',secret) or secret==get('JWT_SECRET'):
        sys.exit('Expected a separate 64–128 hex character ONLYOFFICE_JWT_SECRET')
    updates.update(ONLYOFFICE_SETUP_DOMAIN=domain,ONLYOFFICE_NPM_NETWORK=network,ONLYOFFICE_JWT_SECRET=secret)
elif mode=='on':
    if not get('ONLYOFFICE_NPM_NETWORK') or not get('ONLYOFFICE_JWT_SECRET'): sys.exit('Run prepare first')
    updates.update(ONLYOFFICE_SETUP_DOMAIN='',ONLYOFFICE_URL='https://'+domain,ONLYOFFICE_INTERNAL_URL='http://onlyoffice',
                   ONLYOFFICE_CALLBACK_BASE='http://backend:3010')
else:
    updates.update(ONLYOFFICE_URL='',ONLYOFFICE_INTERNAL_URL='',ONLYOFFICE_CALLBACK_BASE='')
for k,v in updates.items():
    if re.search(pattern(k),text,re.M): text=re.sub(pattern(k),lambda _:k+'='+v,text,flags=re.M)
    else: text=text.rstrip('\n')+'\n'+k+'='+v+'\n'
with tempfile.NamedTemporaryFile('w',encoding='utf8',dir='.',prefix='.env.office-',suffix='.local',delete=False) as f:
    try:
        f.write(text)
        f.close()
        os.replace(f.name,p)
    finally:
        if os.path.exists(f.name): os.unlink(f.name)
PY
}
domain=${2:-}
if [[ $mode != off ]]; then
  domain=$(office_env resolve)
fi
unset ONLYOFFICE_NPM_NETWORK ONLYOFFICE_URL ONLYOFFICE_INTERNAL_URL ONLYOFFICE_CALLBACK_BASE ONLYOFFICE_JWT_SECRET
dc=(docker compose --profile office)
"${dc[@]}" config -q
if [[ $mode == prepare ]]; then
  # Multiple networks require an explicit choice. Never join the built-in bridge.
  network=$(python3 - "${NPM_NETWORK:-}" <<'PY'
import subprocess, sys
def docker(*args):
    return subprocess.check_output(['docker',*args],text=True).strip()
ids=[row.split()[0] for row in docker('ps','--format','{{.ID}} {{.Image}}').splitlines()
     if 'nginx-proxy-manager' in row.lower() and 'mariadb' not in row.lower()]
nets=set()
for cid in ids:
    nets.update(docker('inspect','-f','{{range $n, $_ := .NetworkSettings.Networks}}{{println $n}}{{end}}',cid).split())
nets-=set(['bridge','host','none'])
choice=sys.argv[1]
if not choice and len(nets)==1: choice=next(iter(nets))
if not choice or (nets and choice not in nets) or choice in ('bridge','host','none'):
    sys.exit('Specify NPM_NETWORK=... before bash. NPM networks: '+', '.join(sorted(nets)))
if docker('network','inspect','-f','{{.Driver}}',choice)!='bridge': sys.exit('Expected a user-defined Docker bridge')
print(choice)
PY
)
fi
internal_check() {
  "${dc[@]}" exec -T onlyoffice curl -fsS --max-time 10 http://backend:3010/health >/dev/null
  "${dc[@]}" exec -T backend node -e "fetch('http://onlyoffice/healthcheck',{signal:AbortSignal.timeout(10000)}).then(async r=>{if(!r.ok||await r.text()!=='true')process.exit(1)})"
}
if [[ $mode == prepare ]]; then
  office_env write
  "${dc[@]}" up -d --no-deps --wait --wait-timeout 300 onlyoffice
  internal_check
  image=$(docker inspect -f '{{.Image}}' "$("${dc[@]}" ps -q onlyoffice)")
  test "$(docker run --rm --network "$network" --entrypoint curl "$image" -fsS --max-time 10 http://sinoutx-docs/healthcheck)" = true || {
    echo 'NPM network cannot reach sinoutx-docs'; exit 1
  }
  echo "NPM ($network): $domain -> http://sinoutx-docs:80, WebSockets + HTTPS"
  exit 0
fi
if [[ $mode != off ]]; then
  internal_check
  test "$(curl -fsS --max-time 15 "https://$domain/healthcheck")" = true || { echo 'Check DNS, TLS and NPM'; exit 1; }
  curl -fsS --max-time 30 "https://$domain/web-apps/apps/api/documents/api.js" | grep 'DocsAPI' >/dev/null
  echo 'ONLYOFFICE HTTPS and internal checks passed'
fi
if [[ $mode != check ]]; then
  office_env write
  "${dc[@]}" up -d --no-deps --wait --wait-timeout 180 backend
  "${dc[@]}" exec -T nginx nginx -s reload
  if [[ $mode == off ]]; then "${dc[@]}" stop onlyoffice; fi
  echo "ONLYOFFICE: $mode"
fi

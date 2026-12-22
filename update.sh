#!/usr/bin/env bash
set -euo pipefail
runner="$(cd "$(dirname "$0")" && pwd)"
if [[ -f "$runner/docker-compose.yml" ]]; then cd "$runner"; fi
command -v python3 >/dev/null || { echo "Python 3.9+ required / Нужен Python 3.9+ / Патрэбны Python 3.9+" >&2; exit 1; }
command -v flock >/dev/null || { echo "flock (util-linux) required / Нужен flock / Патрэбны flock" >&2; exit 1; }
exec 9>"$(git rev-parse --git-path sinout-update.lock)"
flock -n 9 || { echo "Update in progress / Идёт обновление / Ідзе абнаўленне" >&2; exit 1; }
exec python3 "$runner/scripts/update-personal.py" "$@"

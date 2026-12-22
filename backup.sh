#!/usr/bin/env bash
set -euo pipefail
export SINOUT_CALLER="$PWD"
cd "$(dirname "$0")"
command -v python3 >/dev/null || { echo "Python 3.9+ required / Нужен Python 3.9+ / Патрэбны Python 3.9+" >&2; exit 1; }
command -v flock >/dev/null || { echo "flock (util-linux) required / Нужен flock / Патрэбны flock" >&2; exit 1; }
if [[ -e .git ]]; then
  exec 9>"$(git rev-parse --git-path sinout-update.lock)"
else
  exec 9<.
fi
flock -n 9 || { echo "Busy / Операция уже выполняется / Аперацыя ўжо выконваецца" >&2; exit 1; }
case "$(basename "$0")" in
  backup.sh) mode=backup ;;
  restore.sh) mode=restore ;;
  *) exit 2 ;;
esac
exec python3 scripts/backup-personal.py "$mode" "$@"

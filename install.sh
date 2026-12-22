#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
if ! command -v python3 >/dev/null; then
  echo "Python 3.9+ required / Нужен Python 3.9+ / Патрэбны Python 3.9+" >&2
  exit 1
fi
exec python3 scripts/install-personal.py "$@"

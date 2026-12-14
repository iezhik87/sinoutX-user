#!/usr/bin/env bash
# Explicit comparison spends provider quota (up to three paid calls for two paths).
set -euo pipefail
cd "$(dirname "$0")/.."
docker compose exec -T -e SEARCH_COMPARE_QUERY="${1:-педагог дополнительного образования Беларусь оклад}" backend node - < scripts/compare-search.mjs

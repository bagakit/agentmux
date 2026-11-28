#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

case "${1:-}" in
  membership)
    node_modules/.bin/vitest run --no-cache packages/relay/test/mesh-membership.test.ts
    node_modules/.bin/vitest run --no-cache --config packages/core/test/vitest.headless-endpoint.config.mts headless-mesh-group.integration
    ;;
  endpoint)
    node_modules/.bin/vitest run --no-cache packages/relay/test/mesh-network.test.ts
    node_modules/.bin/vitest run --no-cache --config packages/core/test/vitest.headless-endpoint.config.mts headless-mesh-group.integration
    ;;
  recovery)
    node_modules/.bin/vitest run --no-cache --config packages/core/test/vitest.headless-endpoint.config.mts headless-mesh-group.integration
    ;;
  desktop)
    node_modules/.bin/vitest run --no-cache --config apps/desktop/test/mesh-topology.config.mts
    node_modules/.bin/vitest run --no-cache --config apps/desktop/test/mesh-home.config.mts
    ;;
  *)
    printf 'Usage: bash scripts/verify-mesh-group.sh membership|endpoint|recovery|desktop\n' >&2
    exit 2
    ;;
esac

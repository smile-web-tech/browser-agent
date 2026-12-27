#!/usr/bin/env bash
# Starts the local Browser Agent proxy.
# Configuration comes from environment variables and/or browser-agent/.env
# (copy .env.example to .env and fill in your provider).
set -euo pipefail
cd "$(dirname "$0")"

exec node proxy.mjs "$@"

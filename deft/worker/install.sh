#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
exec node install.mjs "$@"

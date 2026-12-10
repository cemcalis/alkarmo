#!/bin/zsh
set -e
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null; then
  echo "Node.js 22 veya üzerini kurup tekrar açın."
  read -k 1
  exit 1
fi
if [[ ! -d node_modules ]]; then
  npm ci
fi
npm run build
echo "Panel: http://localhost:3000 — bu pencere açık kalmalı."
npm run local

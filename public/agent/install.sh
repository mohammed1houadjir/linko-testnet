#!/bin/sh
# تثبيت وكيل مزود linko بسطر واحد؛ رمز الاقتران من تبويب المزود في التطبيق
set -eu
COORDINATOR="${LINKO_COORDINATOR:-https://linko-testnet.vercel.app}"
mkdir -p "$HOME/.linko-agent"
curl -fsSL "$COORDINATOR/agent/linko-agent.mjs" -o "$HOME/.linko-agent/linko-agent.mjs"
echo "linko agent downloaded. Starting (outbound only)..."
LINKO_COORDINATOR="$COORDINATOR" LINKO_DATA_DIR="$HOME/.linko-agent/data" \
  exec node "$HOME/.linko-agent/linko-agent.mjs"

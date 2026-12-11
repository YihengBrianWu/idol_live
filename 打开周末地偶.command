#!/bin/zsh
cd -- "${0:A:h}" || exit 1
export PATH="/usr/local/bin:/opt/homebrew/bin:$PATH"
if /usr/bin/curl -fsS --max-time 1 http://127.0.0.1:8765/api/health | /usr/bin/grep -q '"app":"weekend-idol"'; then
  /usr/bin/open http://127.0.0.1:8765/
  exit 0
fi
exec node server.mjs --open

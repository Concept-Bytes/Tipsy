#!/usr/bin/env bash
# Opens the round touchscreen UI full screen once the Tipsy service is answering.
PORT="${TIPSY_PORT:-8000}"
URL="http://localhost:$PORT/kiosk/"
pgrep -f "app=$URL" >/dev/null && exit 0

until curl -fs "http://localhost:$PORT/api/state" >/dev/null 2>&1; do sleep 1; done

CHROMIUM="$(command -v chromium || command -v chromium-browser)"
exec "$CHROMIUM" --kiosk --app="$URL" \
  --noerrdialogs --disable-infobars --no-first-run --disable-session-crashed-bubble \
  --disable-pinch --overscroll-history-navigation=0 --disable-features=Translate \
  --check-for-update-interval=31536000 --password-store=basic --ozone-platform-hint=auto

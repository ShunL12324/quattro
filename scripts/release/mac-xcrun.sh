#!/bin/bash
# Installed as xcrun on the Tauri build's private PATH. Forward all calls except its app stapling step.
set -eu
if [ "$#" != 4 ] || [ "$1" != stapler ] || [ "$2" != staple ] || [ "$3" != -v ] || [ "$4" != Quattro.app ]; then
  exec "$QUATTRO_APPLE_XCRUN" "$@"
fi

# Tauri discards the subprocess output and exit status. Leave a failure marker for mac.sh until
# Apple confirms both the attachment and its validity on the app that will go in the disk image.
failed="${0%/*}/staple-failed"
: > "$failed"
for delay in 0 2 5 10 20 40; do
  if [ "$delay" != 0 ]; then sleep "$delay"; fi
  if "$QUATTRO_APPLE_XCRUN" "$@" && "$QUATTRO_APPLE_XCRUN" stapler validate "$4"; then
    rm "$failed"
    exit 0
  fi
done
exit 1

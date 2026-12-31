#!/usr/bin/env bash
# The Mac's part of a local release; local.mjs copies it there and runs it in a folder of its own.
#   mac.sh build VERSION ENV_FILE            builds, signs and notarizes ./src, packs the updater archive
#   mac.sh check VERSION TEAM SHA_ARCHIVE SHA_DMG   checks exactly these two files in ./files
# ENV_FILE stays on the Mac. It exports APPLE_SIGNING_IDENTITY, APPLE_API_KEY, APPLE_API_ISSUER and
# APPLE_API_KEY_PATH; also APPLE_CERTIFICATE and APPLE_CERTIFICATE_PASSWORD when the identity is not in
# an unlocked keychain. It may set PATH. Nothing of it is printed.
set -euo pipefail
cd "$(dirname "$0")"
here=$PWD
mode=$1
version=$2
target=aarch64-apple-darwin
archive=Quattro_${version}_aarch64.app.tar.gz
dmg=Quattro_${version}_aarch64.dmg

stop() {
  echo "$1" >&2
  exit 1
}
[ "$(uname -s)" = Darwin ] || stop "this part runs on a Mac"

if [ "$mode" = build ]; then
  env_file=${3/#\~/$HOME}
  export PATH="$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
  [ -f "$env_file" ] || stop "the settings' file with the APPLE_ variables is not on the Mac"
  # shellcheck disable=SC1090
  . "$env_file"
  for name in APPLE_SIGNING_IDENTITY APPLE_API_KEY APPLE_API_ISSUER APPLE_API_KEY_PATH; do
    [ -n "${!name:-}" ] || stop "$name is not set on the Mac"
    export "${name?}"
  done
  [ -z "${APPLE_CERTIFICATE:-}" ] || export APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD
  # the updater key never comes to the Mac, and the bundler reads only the source's own target/
  unset TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PATH TAURI_SIGNING_PRIVATE_KEY_PASSWORD CARGO_TARGET_DIR
  export CI=true # no Finder layout of the dmg: over ssh it runs out of time

  # asked before compiling: a refusal would otherwise come at the end
  xcrun notarytool history --key "$APPLE_API_KEY_PATH" --key-id "$APPLE_API_KEY" --issuer "$APPLE_API_ISSUER" \
    >/dev/null 2>&1 || stop "Apple's notary service does not answer to the key on the Mac"

  # codesign asks Apple for the time; without an answer signing fails after the whole build
  curl -s -o /dev/null --max-time 20 http://timestamp.apple.com/ts01 || stop "timestamp.apple.com does not answer"
  df -h .

  cd src/apps/gui
  pnpm install --frozen-lockfile
  # Tauri 2.13 waits for stapler to exit but ignores its status before constructing the DMG.
  # Give only this build a stapler that waits for the accepted ticket to become available.
  tools=$(mktemp -d "$here/staple.XXXXXX")
  trap 'rm -rf "$tools"' EXIT
  cp "$here/mac-xcrun.sh" "$tools/xcrun"
  chmod 700 "$tools/xcrun"
  QUATTRO_APPLE_XCRUN=/usr/bin/xcrun PATH="$tools:$PATH" node node_modules/@tauri-apps/cli/tauri.js build --target "$target" \
    --config src-tauri/tauri.release.conf.json --config "$here/unsigned-updater.json"
  [ ! -f "$tools/staple-failed" ] || stop "Apple's ticket could not be stapled and validated before packaging"
  cd "$here"
  bundle=src/target/$target/release/bundle
  xcrun stapler validate "$bundle/macos/Quattro.app" || stop "the app is not notarized"
  mkdir -p files
  # without the ._ files macOS adds for itself: unpacked by the updater they would break the signature
  COPYFILE_DISABLE=1 tar --no-xattrs --no-mac-metadata -czf "files/$archive" -C "$bundle/macos" Quattro.app
  cp "$bundle/dmg/$dmg" "files/$dmg"
  exit 0
fi

[ "$mode" = check ] || stop "unknown part: $mode"
team=$3
printf '%s  files/%s\n%s  files/%s\n' "$4" "$archive" "$5" "$dmg" | shasum -a 256 -c -

work=$(mktemp -d "$here/check.XXXXXX")
mounted=
tidy() {
  [ -z "$mounted" ] || hdiutil detach "$work/dmg" -quiet || true
  rm -rf "$work/app"
  rmdir "$work/dmg" "$work" 2>/dev/null || true
}
trap tidy EXIT
mkdir "$work/app" "$work/dmg"
# (read whole first: grep -q would end tar early, which pipefail takes for a failure)
names=$(tar -tzf "files/$archive")
if grep -qE '(^|/)\._' <<<"$names"; then stop "the archive holds macOS ._ files"; fi
if grep -qvE '^Quattro\.app(/|$)' <<<"$names"; then stop "the archive holds more than Quattro.app"; fi
tar -xzf "files/$archive" -C "$work/app"
hdiutil attach "files/$dmg" -readonly -nobrowse -noautoopen -mountpoint "$work/dmg" -quiet
mounted=1

check_app() {
  local app=$1 bin about assessed
  codesign --verify --deep --strict "$app"
  for bin in "$app" "$app/Contents/MacOS/quattro"; do
    about=$(codesign -dvv -r- "$bin" 2>&1)
    grep -q 'anchor apple generic' <<<"$about" || stop "not signed with a Developer ID: ${bin##*/}"
    grep -qxF "TeamIdentifier=$team" <<<"$about" || stop "signed by another team than the settings name: ${bin##*/}"
  done
  assessed=$(spctl --assess --type execute -vv "$app" 2>&1) || stop "Gatekeeper refuses the app"
  grep -q 'source=Notarized Developer ID' <<<"$assessed" || stop "the app is not notarized"
  xcrun stapler validate "$app"
  [ "$(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist")" = "$version" ] ||
    stop "the app is another version"
}
check_app "$work/app/Quattro.app"
check_app "$work/dmg/Quattro.app"
diff -r "$work/app/Quattro.app" "$work/dmg/Quattro.app" || stop "the dmg and the archive hold different apps"
echo "MAC CHECKED $version"

#!/usr/bin/env bash
# Build and run the iOS app (ios/PiFi.xcodeproj).
#   scripts/ios.sh sim [Debug|Dev|Release] [app arguments...]   booted simulator (default Debug;
#                                                               PIFI_SIM=<udid> picks another)
#   scripts/ios.sh device [Dev|Release]                         first connected iPhone (default Dev)
# Debug starts on the seeded demo (http://127.0.0.1:7490). Dev and Release ask for a server, unless
# PIFI_HOST = <host> in ios/Config/Local.xcconfig (git-ignored) names one to start on.
# TestFlight uploads run in CI (.github/workflows/ios.yml, ios/fastlane/Fastfile).
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"

# Xcode, not the command line tools, whatever xcode-select says.
if [[ "$(xcode-select -p)" == */CommandLineTools ]]; then
  export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
fi

project=ios/PiFi.xcodeproj
derived=ios/build

bundle_id() {
  case "$1" in
    Release) echo com.spencerboucher.pifi ;;
    *) echo com.spencerboucher.pifi.dev ;;
  esac
}

usage() {
  sed -n '2,8p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2
  exit 2
}

mode="${1:-}"
[[ -n "$mode" ]] || usage
shift

case "$mode" in
  sim)
    config="${1:-Debug}"
    [[ $# -gt 0 ]] && shift
    [[ "$config" =~ ^(Debug|Dev|Release)$ ]] || usage
    udid="${PIFI_SIM:-}"
    [[ -n "$udid" ]] || udid="$(xcrun simctl list devices booted -j | python3 -c '
import json, sys
booted = [d for ds in json.load(sys.stdin)["devices"].values() for d in ds if d["state"] == "Booted"]
print(booted[0]["udid"] if booted else "")
')"
    [[ -n "$udid" ]] || { echo "No booted simulator: boot one first (xcrun simctl boot <name>)." >&2; exit 1; }
    xcodebuild -project "$project" -scheme PiFi -configuration "$config" \
      -destination "platform=iOS Simulator,id=$udid" -derivedDataPath "$derived" \
      CODE_SIGNING_ALLOWED=NO build -quiet
    app="$derived/Build/Products/$config-iphonesimulator/PiFi.app"
    xcrun simctl install "$udid" "$app"
    xcrun simctl launch --terminate-running-process "$udid" "$(bundle_id "$config")" "$@"
    ;;
  device)
    config="${1:-Dev}"
    [[ "$config" =~ ^(Dev|Release)$ ]] || usage
    udid="$(xcrun devicectl list devices -j /dev/stdout 2>/dev/null | python3 -c '
import json, sys
devices = json.load(sys.stdin)["result"]["devices"]
phones = [d for d in devices
          if d["hardwareProperties"].get("deviceType") == "iPhone"
          and d["connectionProperties"].get("tunnelState") in ("connected", "connecting")]
print(phones[0]["hardwareProperties"]["udid"] if phones else "")
')"
    [[ -n "$udid" ]] || { echo "No connected iPhone (xcrun devicectl list devices)." >&2; exit 1; }
    xcodebuild -project "$project" -scheme PiFi -configuration "$config" \
      -destination "platform=iOS,id=$udid" -derivedDataPath "$derived" \
      -allowProvisioningUpdates build -quiet
    app="$derived/Build/Products/$config-iphoneos/PiFi.app"
    xcrun devicectl device install app --device "$udid" "$app"
    xcrun devicectl device process launch --terminate-existing --device "$udid" "$(bundle_id "$config")"
    ;;
  *)
    usage
    ;;
esac

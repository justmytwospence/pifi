#!/usr/bin/env bash
# Build and run the iOS app (ios/PiFi.xcodeproj).
#   scripts/ios.sh sim [Debug|Dev|Release] [app arguments...]   booted simulator (default Debug;
#                                                               PIFI_SIM=<udid> picks another)
#   scripts/ios.sh device [Dev|Release]                         first connected iPhone (default Dev)
#   scripts/ios.sh audit [light|dark]                           walk every screen against the demo
#                                                               (AuditTests); screenshots in
#                                                               ios/build/audit/<theme>/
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
  sed -n '2,11p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2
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
  audit)
    theme="${1:-light}"
    [[ "$theme" =~ ^(light|dark)$ ]] || usage
    udid="${PIFI_SIM:-}"
    [[ -n "$udid" ]] || udid="$(xcrun simctl list devices booted -j | python3 -c '
import json, sys
booted = [d for ds in json.load(sys.stdin)["devices"].values() for d in ds if d["state"] == "Booted"]
print(booted[0]["udid"] if booted else "")
')"
    [[ -n "$udid" ]] || { echo "No booted simulator: boot one first (xcrun simctl boot <name>)." >&2; exit 1; }
    out="$derived/audit/$theme"
    log="$derived/audit/demo.log"
    mkdir -p "$out"
    # The seeded demo the Debug build starts on, unless one already answers.
    if ! curl -sf -o /dev/null http://127.0.0.1:7490/healthz; then
      node site/capture/demo-stack.ts >"$log" 2>&1 &
      demo=$!
      trap 'kill "$demo" 2>/dev/null || true' EXIT
      for _ in $(seq 1 120); do
        grep -q "device enrollment token" "$log" 2>/dev/null && break
        sleep 1
      done
    fi
    admin="$(grep -o 'admin token: \S*' "$log" 2>/dev/null | cut -d' ' -f3 || true)"
    [[ -n "$admin" ]] || { echo "Start the demo with scripts/ios.sh audit, or put its log at $log." >&2; exit 1; }
    token="$(curl -s -X POST -H "authorization: Bearer $admin" http://127.0.0.1:7490/api/devices/enrollments |
      python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])')"
    rm -rf "$out.xcresult" "$out"/*
    TEST_RUNNER_PIFI_AUDIT_THEME="$theme" \
      TEST_RUNNER_PIFI_LIVE_PAIR="http://127.0.0.1:7490/sign-in#token=$token" \
      xcodebuild test -project "$project" -scheme PiFi -configuration Debug \
      -destination "platform=iOS Simulator,id=$udid" -derivedDataPath "$derived" \
      -only-testing:PiFiUITests/AuditTests -resultBundlePath "$out.xcresult" \
      CODE_SIGNING_ALLOWED=NO -quiet || true
    xcrun xcresulttool export attachments --path "$out.xcresult" --output-path "$out" >/dev/null
    python3 - "$out" <<'PY'
import json, os, sys
out = sys.argv[1]
for test in json.load(open(os.path.join(out, "manifest.json"))):
    for a in test["attachments"]:
        f = os.path.join(out, a["exportedFileName"])
        name = a["suggestedHumanReadableName"].split("_0_")[0]
        if f.endswith(".png") and name[:2].isdigit():
            os.rename(f, os.path.join(out, name + ".png"))
        elif name.startswith(("tree-", "missing-")):
            os.rename(f, os.path.join(out, name + ".txt"))
        else:
            os.remove(f)
PY
    echo "Screenshots in $out"
    ;;
  *)
    usage
    ;;
esac

---
name: ios-release
description: How Spencer's iOS apps (team H85BMD57JA; swipe-sort, firsttracks, vertmill) are signed and shipped to TestFlight with fastlane match. Use whenever you change an iOS build, TestFlight upload, code signing, certificates, provisioning profiles or App Store Connect secrets, add an app or app extension, set up iOS CI for a new app, or Apple emails that a certificate was created, revoked or is expiring.
---

# iOS release

One Apple Developer team (H85BMD57JA, individual) ships every app, and every app signs the same way: fastlane match.

## The rules

- **CI never creates or revokes a certificate.** A GitHub runner is thrown away after each build; a certificate made on it is not. Letting Xcode's automatic signing mint one per run is what sent Apple's "null null has revoked your certificate" email on every build (December 2026).
- **Signing is fastlane match, `appstore` type, git storage.** The team's Apple Distribution certificate and the App Store profiles of every app and extension live encrypted in the private repo `justmytwospence/ios-certificates`. Each app repo has `ios/fastlane/Matchfile` naming that repo, `type("appstore")`, `team_id("H85BMD57JA")` and its bundle IDs.
- **CI reads it with `readonly: true`.** The lane runs `setup_ci` (temporary keychain), `match(api_key:, readonly: true, app_identifier:)`, then `update_code_signing_settings` per target (manual signing, `Apple Distribution`, the profile from `lane_context[SharedValues::MATCH_PROVISIONING_PROFILE_MAPPING]`), then `build_app` with `export_method: "app-store-connect"` and `export_options: { signingStyle: "manual", provisioningProfiles: {...} }`, then `upload_to_testflight`. No `-allowProvisioningUpdates`.
- **Uploads run only in CI.** Lanes refuse to run elsewhere (`is_ci`), so `update_code_signing_settings` never leaves a local `project.pbxproj` modified. Upload by hand with `gh workflow run <workflow> --ref <branch>` (firsttracks: `gh workflow run testflight.yml -f app=<dev|prod>`).
- **Secrets, the same five in every repo that uploads:** `ASC_KEY_P8` (the App Store Connect `.p8`, base64), `ASC_KEY_ID`, `ASC_ISSUER_ID`, `MATCH_PASSWORD` and `MATCH_GIT_PRIVATE_KEY` (a read-only deploy key on `ios-certificates`, "CI match (read-only)"). The API key is Bitwarden's `AppStoreConnectAPI` item (key id in its username, the `.p8` in field `P8_BASE64`); match's passphrase is Bitwarden's `ios-certificates` item.
- **Local development builds** (simulator, your own iPhone) keep Xcode's automatic signing with your own Apple ID; match is only for distribution.

## Changing what is signed

Match must be run without `readonly` (from a Mac, never CI) whenever the set of signed things changes:

- a new app or extension: add its bundle ID to the repo's Matchfile and to the lane's targets;
- the distribution certificate expires (a year after it was made; Apple emails a month ahead);
- a profile is invalid (a capability changed on its App ID).

From the `ios` directory of a repo with a Matchfile (`bundle install` once), with the credentials from Bitwarden:

```sh
aac-touchid run \
  --env ASC_KEY_P8=bw://AppStoreConnectAPI#field:P8_BASE64 \
  --env ASC_KEY_ID=bw://AppStoreConnectAPI#username \
  --env MATCH_PASSWORD=bw://ios-certificates \
  --agent "pi · ios" --reason "update match certificates" -- \
  bash -c 'f=$(mktemp); trap "rm -f $f" EXIT
    export GIT_CONFIG_GLOBAL=/dev/null GIT_AUTHOR_NAME=fastlane GIT_AUTHOR_EMAIL=github@spencerboucher.com GIT_COMMITTER_NAME=fastlane GIT_COMMITTER_EMAIL=github@spencerboucher.com
    python3 -c "import base64,json,os,sys; json.dump({\"key_id\": os.environ[\"ASC_KEY_ID\"], \"issuer_id\": \"1f179d90-01fd-42a6-8768-8347b9094710\", \"key\": base64.b64decode(os.environ[\"ASC_KEY_P8\"]).decode()}, open(sys.argv[1], \"w\"))" "$f"
    bundle exec fastlane match appstore --api_key_path "$f" --app_identifier "<every bundle ID of every app>"'
```

`GIT_CONFIG_GLOBAL=/dev/null` keeps your global git hooks (commit-message style, publish guard) off match's own commits to the certificates repo; with them, its commit fails and nothing reaches the repo even though Apple already made the certificate. Afterwards check that `git ls-remote git@github.com:justmytwospence/ios-certificates.git` shows a new commit.

Pass every bundle ID of every app (swipe-sort's and firsttracks' Matchfiles together), since all apps share the one certificate. Never run `match nuke`: it revokes the certificate every app signs with.

## Checking

- The team's certificates (developer.apple.com, Certificates): your own `Apple Development` ones from Xcode, and exactly one `Apple Distribution` (match's). Anything else is a leak to investigate, not to revoke blindly.
- A CI log shows `match` installing `match AppStore <bundle id>` and no `Created certificate` line.

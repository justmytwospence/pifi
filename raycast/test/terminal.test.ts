import assert from "node:assert/strict";
import { test } from "node:test";
import {
  appleScriptString,
  buildTuiArgv,
  detectTerminal,
  planTerminalLaunch,
  resolvePifiPath,
  shellJoin,
  shellQuote,
} from "../src/lib/terminal.ts";

test("detectTerminal by bundle id or name", () => {
  assert.equal(detectTerminal({ bundleId: "com.mitchellh.ghostty" }), "ghostty");
  assert.equal(detectTerminal({ name: "Ghostty" }), "ghostty");
  assert.equal(detectTerminal({ bundleId: "com.apple.Terminal" }), "terminal");
  assert.equal(detectTerminal({ name: "iTerm" }), "iterm");
  assert.equal(detectTerminal({ bundleId: "com.googlecode.iterm2" }), "iterm");
  assert.equal(detectTerminal({ name: "WezTerm" }), null);
  assert.equal(detectTerminal(undefined), null);
});

test("shell quoting", () => {
  assert.equal(shellQuote("abc/def-1.2"), "abc/def-1.2");
  assert.equal(shellQuote("a b"), "'a b'");
  assert.equal(shellQuote("it's"), "'it'\\''s'");
  assert.equal(shellQuote(""), "''");
  assert.equal(shellJoin(["a", "b c"]), "a 'b c'");
  assert.equal(appleScriptString('say "hi" \\ there'), '"say \\"hi\\" \\\\ there"');
});

test("tui argv: login shell adds pifi's directory to PATH, no credential anywhere", () => {
  const argv = buildTuiArgv("/opt/homebrew/bin/pifi", "ses_abc", {
    coordinatorUrl: "https://pifi.example.com",
    clientConfigPath: "/tmp/client.json",
  });
  assert.deepEqual(argv, [
    "/bin/zsh",
    "-l",
    "-c",
    'PATH="$1:$PATH"; shift; exec "$@"',
    "pifi-tui",
    "/opt/homebrew/bin",
    "/usr/bin/env",
    "PIFI_URL=https://pifi.example.com",
    "PIFI_CLIENT_CONFIG=/tmp/client.json",
    "/opt/homebrew/bin/pifi",
    "tui",
    "ses_abc",
  ]);
  const bare = buildTuiArgv("/usr/local/bin/pifi", "ses_1");
  assert.deepEqual(bare.slice(6), ["/usr/bin/env", "/usr/local/bin/pifi", "tui", "ses_1"]);
});

test("Ghostty: open -na <app> --args ... -e <argv>", () => {
  const argv = buildTuiArgv("/opt/homebrew/bin/pifi", "ses_abc");
  const plan = planTerminalLaunch("ghostty", "/Applications/Ghostty.app", argv);
  assert.equal(plan.command, "/usr/bin/open");
  assert.deepEqual(plan.args.slice(0, 5), [
    "-na",
    "/Applications/Ghostty.app",
    "--args",
    "--quit-after-last-window-closed=true",
    "-e",
  ]);
  assert.deepEqual(plan.args.slice(5), argv);
});

test("Terminal.app: AppleScript do script with a quoted command", () => {
  const argv = buildTuiArgv("/opt/homebrew/bin/pifi", "ses_abc");
  const plan = planTerminalLaunch("terminal", "Terminal", argv);
  assert.equal(plan.command, "/usr/bin/osascript");
  const script = plan.args.filter((_, i) => i % 2 === 1).join("\n");
  assert.match(script, /^tell application "Terminal"\nactivate\ndo script "exec /);
  assert.match(script, /pifi-tui/);
  assert.match(script, /ses_abc/);
  assert.match(script, /end tell$/);
  assert.ok(plan.args.every((a, i) => (i % 2 === 0 ? a === "-e" : true)));
});

test("iTerm: create window with a command", () => {
  const plan = planTerminalLaunch("iterm", "iTerm", buildTuiArgv("/opt/homebrew/bin/pifi", "ses_abc"));
  const script = plan.args.filter((_, i) => i % 2 === 1).join("\n");
  assert.match(script, /^tell application "iTerm"\nactivate\ncreate window with default profile command "/);
  assert.match(script, /ses_abc/);
});

test("a session id can never break out of the quoting", () => {
  const evil = "x'; rm -rf ~; echo '";
  const plan = planTerminalLaunch("iterm", "iTerm", buildTuiArgv("/opt/homebrew/bin/pifi", evil));
  const cmd = plan.args[5]!;
  // The whole id stays inside one single-quoted word.
  assert.ok(cmd.includes(shellQuote(evil).replace(/\\/g, "\\\\").replace(/"/g, '\\"')));
});

test("resolvePifiPath: preference, candidates, missing", () => {
  const present = new Set(["/usr/local/bin/pifi", "/custom/pifi", "/Users/me/bin/pifi"]);
  const exists = (p: string) => present.has(p);
  assert.equal(resolvePifiPath("/custom/pifi", exists, "/Users/me"), "/custom/pifi");
  assert.equal(resolvePifiPath("~/bin/pifi", exists, "/Users/me"), "/Users/me/bin/pifi");
  assert.equal(resolvePifiPath("/nope/pifi", exists, "/Users/me"), null);
  assert.equal(resolvePifiPath("", exists, "/Users/me"), "/usr/local/bin/pifi");
  assert.equal(
    resolvePifiPath(undefined, () => false, "/Users/me"),
    null,
  );
});

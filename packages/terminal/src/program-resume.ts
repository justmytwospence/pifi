/**
 * OSC 7577, the Program Resume Protocol (https://www.superlogical.com/rex/docs/build/program-resume):
 * how a terminal that sets `OSC7577_TOKEN` can bring `pifi tui` back after it restarts.
 */
import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";

// biome-ignore lint/suspicious/noControlCharactersInRegex: the spec refuses control characters
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** A token as the spec allows it: 22 to 64 of `[A-Za-z0-9_-]`. */
export function validResumeToken(token: string | undefined): token is string {
  return !!token && /^[A-Za-z0-9_-]{22,64}$/.test(token);
}

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");

/** The `mac` is a plain SHA-256 of the body, `:` and the token (not an HMAC). */
function sign(body: string, token: string): string {
  const mac = createHash("sha256").update(`${body}:${token}`, "utf8").digest("hex");
  return `\x1b]7577;${body}:mac=${mac}\x1b\\`;
}

/** A report registering `argv` (run in `cwd`) as the command that resumes process `pid`. */
export function resumeReport(
  r: { pid: number; time: number; argv: string[]; cwd: string },
  token: string,
): string | null {
  const [cmd] = r.argv;
  if (!cmd) return null;
  if (!isAbsolute(cmd) && cmd.includes("/")) return null;
  if (cmd.startsWith("-")) return null;
  if (r.argv.some((a) => CONTROL.test(a)) || CONTROL.test(r.cwd)) return null;
  if (!isAbsolute(r.cwd)) return null;
  return sign(
    `pid=${r.pid}:time=${r.time}:argv=${r.argv.map(b64).join(",")}:cwd=${b64(r.cwd)}`,
    token,
  );
}

/** A report removing process `pid`'s resume command. */
export function resumeClearReport(r: { pid: number; time: number }, token: string): string {
  return sign(`pid=${r.pid}:time=${r.time}:clear=1`, token);
}

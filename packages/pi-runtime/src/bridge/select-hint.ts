/**
 * Pi's RPC mode sends a select as `{ title, options, timeout }` and drops the rest of its dialog
 * options, so an extension's `initial` (the option PiFi preselects, keeping the options in their
 * natural order) never reaches the host. The bridge wraps `ctx.ui.select` to send a hint over its
 * socket just before each select; the host pairs it with the request (PiRpcProcess).
 */
export interface SelectHint {
  type: "select_hint";
  title: string;
  options: string[];
  /** The option to preselect, or null when the extension named none. */
  initial: string | null;
}

const wrapped = new WeakSet<object>();

/** Wrap `ui.select` once to report each select's `initial` through `send` before it opens. */
export function wrapSelect(ui: any, send: (hint: SelectHint) => void): void {
  if (!ui || typeof ui !== "object" || typeof ui.select !== "function" || wrapped.has(ui)) return;
  const select = ui.select;
  ui.select = (title: unknown, options: unknown, opts?: any) => {
    try {
      if (typeof title === "string" && Array.isArray(options)) {
        const initial = opts?.initial;
        send({
          type: "select_hint",
          title,
          options: options.map(String),
          initial: typeof initial === "string" && options.includes(initial) ? initial : null,
        });
      }
    } catch {
      // A hint is best effort; the select still opens.
    }
    return select.call(ui, title, options, opts);
  };
  wrapped.add(ui);
}

/** How the host pairs a hint with a select request: the same title and options. */
export function selectKey(title: string, options: readonly string[]): string {
  return JSON.stringify([title, options]);
}

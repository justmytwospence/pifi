import { z } from "zod";
import { BLOCKED_KINDS, PROGRAM_STATES } from "./program-status.js";

/**
 * Terminal relay frames. A viewer (`pifi tui`, the herdr integration) talks to the
 * coordinator on `/ws/terminal/:sessionId`; the coordinator wraps the same messages in `term`
 * frames with a stream id on the host link; the host pipes them to the session's terminal holder.
 * Bytes travel base64 encoded. A viewer that opens with `?status=1` also gets `status` frames:
 * the session's state as one OSC 7501 root record (null when Pi is not running), to report to
 * the terminal it runs in.
 */
const Cols = z.number().int().min(10).max(1000);
const Rows = z.number().int().min(5).max(500);

/** Who is viewing: a client's pane or a plain terminal. `auto` is a view the client opened itself. */
export const TerminalViewer = z.object({
  clientId: z.string().min(1).max(200).nullable(),
  paneId: z.string().min(1).max(200).nullable(),
  machine: z.string().min(1).max(200).nullable(),
  auto: z.boolean(),
});
export type TerminalViewer = z.infer<typeof TerminalViewer>;

export const TermViewerToServer = z.discriminatedUnion("t", [
  z.object({ t: z.literal("in"), d: z.string() }),
  z.object({ t: z.literal("resize"), cols: Cols, rows: Rows }),
  z.object({ t: z.literal("claim") }),
]);
export type TermViewerToServer = z.infer<typeof TermViewerToServer>;

export const TermServerToViewer = z.discriminatedUnion("t", [
  z.object({ t: z.literal("out"), d: z.string() }),
  z.object({
    t: z.literal("closed"),
    reason: z.string(),
    code: z
      .enum(["host_unreachable", "session_unavailable", "unsupported", "forbidden"])
      .optional(),
  }),
  z.object({ t: z.literal("size"), cols: Cols, rows: Rows, owner: z.boolean() }),
  z.object({
    t: z.literal("status"),
    status: z
      .object({
        state: z.enum(PROGRAM_STATES),
        kind: z.enum(BLOCKED_KINDS).optional(),
        app: z.string().optional(),
        msg: z.string().optional(),
      })
      .nullable(),
  }),
]);
export type TermServerToViewer = z.infer<typeof TermServerToViewer>;

export const TermCoordinatorMsg = z.discriminatedUnion("t", [
  z.object({
    t: z.literal("open"),
    sessionId: z.string(),
    cols: Cols,
    rows: Rows,
    passive: z.boolean().optional(),
    viewer: TerminalViewer.optional(),
  }),
  z.object({ t: z.literal("claim") }),
  z.object({ t: z.literal("in"), d: z.string() }),
  z.object({ t: z.literal("resize"), cols: Cols, rows: Rows }),
  z.object({ t: z.literal("close") }),
]);
export type TermCoordinatorMsg = z.infer<typeof TermCoordinatorMsg>;

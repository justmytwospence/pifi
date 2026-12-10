import { describe, expect, it } from "vitest";
import { describeTool } from "../src/index.js";

describe("describeTool for PiFi's agent tools", () => {
  it("says what a session started, with how and what it runs on", () => {
    const v = describeTool(
      {
        name: "pifi_start_session",
        args: {
          branch: "fix-login",
          prompt: "Fix the retry",
          context: "fork",
          gate: "checks",
          model: "anthropic/claude-opus",
        },
      },
      null,
    );
    expect(v).toMatchObject({
      verb: "Started a session on",
      activeVerb: "Starting a session on",
      target: "fix-login",
      meta: ["carrying this conversation", "checks must pass", "anthropic/claude-opus"],
      detail: { t: "message", text: "Fix the retry" },
    });
    expect(
      describeTool({ name: "pifi_start_session", args: { branch: "x", prompt: "p" } }, null).meta,
    ).toEqual(["fresh"]);
  });

  it("labels messages, stops and reads", () => {
    expect(
      describeTool(
        {
          name: "pifi_send",
          args: { sessionId: "ses_1", body: "Rebase please", mode: "queue", awaitReply: true },
        },
        null,
      ),
    ).toMatchObject({
      verb: "Messaged",
      target: "ses_1",
      meta: ["after its turn", "awaiting its reply"],
      detail: { t: "message", text: "Rebase please" },
    });
    expect(
      describeTool(
        { name: "pifi_stop_session", args: { sessionId: "ses_1", action: "close" } },
        null,
      ).verb,
    ).toBe("Closed session");
    expect(
      describeTool({ name: "pifi_stop_session", args: { sessionId: "ses_1" } }, null).verb,
    ).toBe("Interrupted session");
    expect(describeTool({ name: "pifi_inbox", args: {} }, null).verb).toBe("Read its inbox");
    expect(describeTool({ name: "pifi_peers", args: {} }, null).verb).toBe(
      "Listed the project's sessions",
    );
    expect(
      describeTool(
        { name: "pifi_read_session", args: { sessionId: "ses_2", query: "auth" } },
        null,
      ),
    ).toMatchObject({ verb: "Read session", target: "ses_2", meta: ["matching auth"] });
    expect(
      describeTool({ name: "pifi_create_task", args: { objective: "Ship it\nwith care" } }, null),
    ).toMatchObject({
      verb: "Queued a task",
      target: "Ship it",
      detail: { t: "message", text: "Ship it\nwith care" },
    });
  });
});

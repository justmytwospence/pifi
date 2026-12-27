// @module-tag slow
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Interaction } from "@pifi/protocol";
import { afterEach, describe, expect, it } from "vitest";
import {
  enrollDevice,
  enrollHost,
  FakeHost,
  hostSession,
  startCoordinator,
  type TestCoordinator,
} from "./helpers.js";

let t: TestCoordinator | undefined;
let host: FakeHost | undefined;
afterEach(async () => {
  await host?.close();
  host = undefined;
  await t?.cleanup();
  t = undefined;
});

const CODE = "WXYZ-1234";
const prompt = {
  verificationUri: "https://login.example/device",
  userCode: CODE,
  expiresAt: "2099-01-01T00:00:00.000Z",
};
const signIn: Interaction = {
  id: "int_d",
  sessionId: "ses_d",
  revision: 1,
  source: { kind: "extension_ui", method: "confirm", piRequestIds: ["pi-1"] },
  adapterId: null,
  devicePrompt: true,
  title: "Sign in to docs",
  presentation: { t: "text", text: "Sign in to docs" },
  state: "pending",
  resolution: null,
  createdAt: "2026-01-01T00:00:00.000Z",
};
const path = (session = "ses_d", id = "int_d", revision = 1) =>
  `/api/sessions/${session}/interactions/${id}/device-prompt?revision=${revision}`;

async function setup(features: string[] = ["devicePrompt.v1"]) {
  t = await startCoordinator();
  host = await FakeHost.connect(t, await enrollHost(t));
  await host.close();
  await host.open({ features });
  await host.event("session.updated", hostSession("ses_d", { runtime: "waiting_input" }));
  await host.event("session.updated", hostSession("ses_other", { runtime: "running" }));
  await host.event("interaction.updated", signIn);
  const { cookie } = await enrollDevice(t, "browser");
  let answer: unknown = prompt;
  host.handler = (cmd) => (cmd.type === "session.devicePrompt" ? answer : null);
  return {
    get: (url = path()) => t!.api("GET", url, { cookie: cookie! }),
    hostAnswers: (value: unknown) => {
      answer = value;
    },
    asked: () => host!.commands.filter((c) => c.command.type === "session.devicePrompt"),
  };
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? filesUnder(join(dir, e.name)) : e.isFile() ? [join(dir, e.name)] : [],
  );
}

describe("device sign-in prompt", () => {
  it("reads it from the host for a signed-in browser and keeps it nowhere", async () => {
    const h = await setup();
    const r = await h.get();
    expect(r.status).toBe(200);
    expect(r.body).toEqual(prompt);
    expect(r.headers.get("cache-control")).toBe("private, no-store");
    expect(h.asked()[0]!.command).toEqual({
      type: "session.devicePrompt",
      sessionId: "ses_d",
      interactionId: "int_d",
      revision: 1,
    });
    for (const url of ["/api/interactions", "/api/attention", "/api/sessions/ses_d"]) {
      expect(JSON.stringify((await t!.admin("GET", url)).body)).not.toContain(CODE);
    }
    for (const file of filesUnder(t!.dir)) expect(readFileSync(file).includes(CODE)).toBe(false);
  });

  it("refuses tokens, other sessions, stale revisions and unknown requests", async () => {
    const h = await setup();
    expect((await t!.admin("GET", path())).status).toBe(403);
    expect((await h.get(path("ses_other"))).status).toBe(404);
    expect((await h.get(path("ses_d", "int_none"))).status).toBe(404);
    const stale = await h.get(path("ses_d", "int_d", 2));
    expect(stale.body.error.code).toBe("conflict");
    expect((await h.get("/api/sessions/ses_d/interactions/int_d/device-prompt")).status).toBe(400);
    await host!.event("interaction.updated", { ...signIn, revision: 2, devicePrompt: undefined });
    expect((await h.get(path("ses_d", "int_d", 2))).body.error.code).toBe("conflict");
    expect(h.asked()).toHaveLength(0);
  });

  it("needs a host with devicePrompt.v1", async () => {
    const h = await setup([]);
    const r = await h.get();
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe("unsupported_capability");
    expect(h.asked()).toHaveLength(0);
  });

  it("returns null for none or expired, and refuses a bad link without quoting it", async () => {
    const h = await setup();
    h.hostAnswers(null);
    expect((await h.get()).body).toBeNull();
    h.hostAnswers({ ...prompt, expiresAt: "2000-01-01T00:00:00.000Z" });
    expect((await h.get()).body).toBeNull();
    for (const verificationUri of ["http://login.example/device", "https://a:b@login.example/d"]) {
      h.hostAnswers({ ...prompt, verificationUri });
      const r = await h.get();
      expect(r.status).toBe(500);
      expect(JSON.stringify(r.body)).not.toContain(CODE);
    }
  });

  it("drops a code whose request was settled during the read", async () => {
    const h = await setup();
    host!.handler = async (cmd) => {
      if (cmd.type !== "session.devicePrompt") return null;
      await host!.event("interaction.updated", {
        ...signIn,
        revision: 2,
        state: "canceled",
        devicePrompt: undefined,
      });
      return prompt;
    };
    const r = await h.get();
    expect(r.status).toBe(409);
    expect(JSON.stringify(r.body)).not.toContain(CODE);
  });
});

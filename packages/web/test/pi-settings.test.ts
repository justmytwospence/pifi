import type { Checkout, Host, ProjectSettingsFile } from "@pifi/protocol";
import { describe, expect, it } from "vitest";
import { copySources, copyTargets, piSettingsDiff } from "../src/features/settings/piSettings";

const A = "a".repeat(64);
const B = "b".repeat(64);

function checkout(id: string, hostId: string, files?: ProjectSettingsFile[]): Checkout {
  return {
    id,
    projectId: "prj",
    hostId,
    path: "/Users/me/Projects/app",
    commonDir: "/Users/me/Projects/app/.git",
    defaultBranch: "main",
    createdAt: "2026-01-01T00:00:00Z",
    ...(files ? { piSettings: { dir: "~/.pi/agent/projects/home/Projects/app", files } } : {}),
  };
}
const host = (id: string, name: string) =>
  ({ id, name, connectivity: "connected" }) as unknown as Host;
const hosts = { mac: host("mac", "Mac"), nuc: host("nuc", "NUC"), box: host("box", "Box") };
const f = (name: string, sha256: string | null, size = 10) => ({ name, size, sha256 });

describe("piSettingsDiff", () => {
  it("compares files across reporting hosts, differences first", () => {
    const d = piSettingsDiff(
      [
        checkout("c1", "mac", [f("issues.json", A), f("tool-gate.json", A)]),
        checkout("c2", "nuc", [f("issues.json", A), f("tool-gate.json", B), f("pi-ship.json", A)]),
        checkout("c3", "box"),
      ],
      hosts,
    );
    expect(d.columns.map((c) => c.hostName)).toEqual(["Mac", "NUC"]);
    expect(d.unreported.map((u) => u.hostName)).toEqual(["Box"]);
    expect(d.rows.map((r) => [r.name, r.same])).toEqual([
      ["pi-ship.json", false],
      ["tool-gate.json", false],
      ["issues.json", true],
    ]);
    expect(d.rows[0]!.cells).toEqual([null, f("pi-ship.json", A)]);
  });

  it("offers copies only from hashed files to other hosts with another version", () => {
    const d = piSettingsDiff(
      [
        checkout("c1", "mac", [f("tool-gate.json", A)]),
        checkout("c2", "nuc", [f("tool-gate.json", B)]),
        checkout("c3", "box", [f("tool-gate.json", null, 9_000_000)]),
      ],
      hosts,
    );
    const row = d.rows[0]!;
    expect(copySources(row)).toEqual([0, 1]);
    // Box's file is not hashed: its version is unknown, so it is never replaced.
    expect(copyTargets(d, row, 0)).toEqual([1]);
    expect(copyTargets(d, row, 1)).toEqual([0]);
  });
});

import { PifiConfigFile } from "@pifi/protocol";
import { describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";

describe("coordination configuration", () => {
  it("round-trips the optional recipe flag through YAML", () => {
    for (const coordinate of [undefined, true, false]) {
      const recipe = coordinate === undefined ? { kind: "staged" } : { kind: "staged", coordinate };
      const doc = {
        version: 1,
        automations: {
          issues: {
            project: "owner/repo",
            sources: [{ kind: "issues", assigned: true }],
            recipe,
            template: { title: "Issues", objective: "" },
          },
        },
      };
      expect(PifiConfigFile.parse(parse(stringify(doc))).automations!.issues!.recipe).toEqual(
        recipe,
      );
    }
  });
});

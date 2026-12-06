import { describe, expect, it } from "vitest";
import { tildePath } from "../src/features/code/Details";

describe("tildePath", () => {
  it("shortens a home directory", () => {
    expect(tildePath("/Users/x/Projects/p")).toBe("~/Projects/p");
    expect(tildePath("/home/y")).toBe("~");
    expect(tildePath("/opt/z")).toBe("/opt/z");
  });
});

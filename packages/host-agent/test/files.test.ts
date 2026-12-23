// @module-tag slow
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PiFiError, type WorktreeTarget } from "@pifi/protocol";
import { makeRepo, type TempRepo } from "@pifi/test-fixtures";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  listDir,
  MAX_READ_BYTES,
  readWorkspaceFile,
  resolveInside,
  writeWorkspaceFile,
} from "../src/files.js";

const sha = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

async function expectCode(p: Promise<unknown>, code: string): Promise<PiFiError> {
  const err = await p.then(
    () => {
      throw new Error(`expected ${code}, but it succeeded`);
    },
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(PiFiError);
  expect((err as PiFiError).code).toBe(code);
  return err as PiFiError;
}

let repo: TempRepo;
let outside: string;

beforeEach(() => {
  repo = makeRepo();
  outside = realpathSync(mkdtempSync(join(tmpdir(), "pifi-outside-")));
  writeFileSync(join(outside, "secret.txt"), "secret\n");
  mkdirSync(join(repo.path, "src", "nested"), { recursive: true });
  writeFileSync(join(repo.path, "src", "b.ts"), "export const b = 1;\n");
  writeFileSync(join(repo.path, "src", "a.ts"), "export const a = 1;\n");
  mkdirSync(join(repo.path, "src", ".git"));
  writeFileSync(join(repo.path, "Zed.txt"), "zed\n");
  symlinkSync("README.md", join(repo.path, "link-in"));
  symlinkSync(join(outside, "secret.txt"), join(repo.path, "link-out"));
  symlinkSync(outside, join(repo.path, "dir-out"));
});

afterEach(() => {
  repo.cleanup();
  rmSync(outside, { recursive: true, force: true });
});

describe("resolveInside", () => {
  it("resolves paths inside the root", async () => {
    expect(await resolveInside(repo.path, "")).toBe(repo.path);
    expect(await resolveInside(repo.path, "/")).toBe(repo.path);
    expect(await resolveInside(repo.path, "src/a.ts")).toBe(join(repo.path, "src", "a.ts"));
    expect(await resolveInside(repo.path, "/src/a.ts")).toBe(join(repo.path, "src", "a.ts"));
    expect(await resolveInside(repo.path, "link-in")).toBe(join(repo.path, "README.md"));
  });

  it("refuses escapes", async () => {
    const err = await expectCode(resolveInside(repo.path, "../"), "forbidden");
    expect(err.message).toBe("Path is outside the workspace");
    await expectCode(resolveInside(repo.path, "src/../../x"), "forbidden");
    await expectCode(resolveInside(repo.path, "link-out"), "forbidden");
    await expectCode(resolveInside(repo.path, "dir-out/secret.txt"), "forbidden");
  });

  it("reports missing paths", async () => {
    await expectCode(resolveInside(repo.path, "missing.txt"), "not_found");
  });
});

describe("listDir", () => {
  it("lists the root with dirs first and hides .git", async () => {
    const { dir, entries } = await listDir(repo.path, "");
    expect(dir).toBe("");
    expect(entries.map((e) => e.name)).toEqual([
      "src",
      "README.md",
      "Zed.txt",
      "dir-out",
      "link-in",
      "link-out",
    ]);
    expect(entries.find((e) => e.name === "src")).toEqual({
      name: "src",
      path: "src",
      kind: "dir",
      size: null,
    });
    expect(entries.find((e) => e.name === "README.md")).toEqual({
      name: "README.md",
      path: "README.md",
      kind: "file",
      size: 12,
    });
    expect(entries.find((e) => e.name === "link-out")).toMatchObject({
      kind: "symlink",
      size: null,
    });
  });

  it("lists a subdirectory with root-relative paths", async () => {
    const { dir, entries } = await listDir(repo.path, "/src/");
    expect(dir).toBe("src");
    expect(entries.map((e) => e.path)).toEqual(["src/nested", "src/a.ts", "src/b.ts"]);
  });

  it("refuses escapes and files", async () => {
    await expectCode(listDir(repo.path, ".."), "forbidden");
    await expectCode(listDir(repo.path, "dir-out"), "forbidden");
    await expectCode(listDir(repo.path, "README.md"), "invalid_request");
  });
});

describe("readWorkspaceFile", () => {
  it("reads text files", async () => {
    expect(await readWorkspaceFile(repo.path, "src/a.ts")).toEqual({
      path: "src/a.ts",
      size: 20,
      encoding: "utf8",
      content: "export const a = 1;\n",
      binary: false,
      sha256: sha("export const a = 1;\n"),
      // src/ has a .git entry, so it counts as another checkout.
      editable: false,
    });
  });

  it("reads binary files as base64", async () => {
    writeFileSync(join(repo.path, "bin"), Buffer.from([1, 0, 2]));
    expect(await readWorkspaceFile(repo.path, "bin")).toEqual({
      path: "bin",
      size: 3,
      encoding: "base64",
      content: Buffer.from([1, 0, 2]).toString("base64"),
      binary: true,
      sha256: sha(Buffer.from([1, 0, 2])),
      editable: false,
    });
  });

  it("says what can be edited", async () => {
    const editable = async (file: string) => (await readWorkspaceFile(repo.path, file)).editable;
    expect(await editable("README.md")).toBe(true);
    // Read through the link or from the root, but a save would refuse these paths.
    expect(await editable("link-in")).toBe(false);
    expect(await editable("/README.md")).toBe(false);
    for (const [content, expected] of [
      ["", true],
      ["one line", true],
      ["a\r\nb\r\n", true],
      ["\ufeffa\n", true],
      ["a\r\nb\n", false],
      ["a\rb", false],
      [Buffer.from([0x61, 0xff, 0x0a]), false],
      // Past what decides `binary`, which stays as it was.
      [`${"a".repeat(9000)}\0`, false],
    ] as const) {
      writeFileSync(join(repo.path, "f.txt"), content);
      const read = await readWorkspaceFile(repo.path, "f.txt");
      expect(read, JSON.stringify(content.slice(0, 20))).toMatchObject({
        editable: expected,
        binary: false,
        sha256: sha(content as string),
      });
    }
  });

  it("refuses directories, escapes and large files", async () => {
    await expectCode(readWorkspaceFile(repo.path, "src"), "invalid_request");
    await expectCode(readWorkspaceFile(repo.path, "../x"), "forbidden");
    await expectCode(readWorkspaceFile(repo.path, "link-out"), "forbidden");
    await expectCode(readWorkspaceFile(repo.path, "nope"), "not_found");
    writeFileSync(join(repo.path, "big.txt"), Buffer.alloc(MAX_READ_BYTES + 1, "a"));
    const err = await expectCode(readWorkspaceFile(repo.path, "big.txt"), "too_large");
    expect(err.message).toBe("File is larger than 1 MB");
    expect(err.details).toEqual({ size: MAX_READ_BYTES + 1 });
  });
});

describe("writeWorkspaceFile", () => {
  const at = (file: string) => join(repo.path, file);
  const target = (): WorktreeTarget => ({
    path: repo.path,
    checkoutPath: repo.path,
    branch: "main",
  });
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd });
  /** Save `text` over what is on disk now. */
  const save = (
    file: string,
    text: string,
    expectedSha256 = sha(readFileSync(at(file))),
    beforeRename?: () => void | Promise<void>,
  ) => writeWorkspaceFile(target(), { file, text, expectedSha256 }, { beforeRename });
  const leftovers = (dir = repo.path) =>
    readdirSync(dir, { recursive: true }).filter((f) => String(f).includes(".pifi-"));

  beforeEach(() => {
    mkdirSync(at("lib/deep"), { recursive: true });
    writeFileSync(at("lib/deep/x.txt"), "one\ntwo\n");
  });

  afterEach(() => {
    expect(leftovers()).toEqual([]);
  });

  it("replaces the file and returns its new hash and size", async () => {
    expect(await save("lib/deep/x.txt", "one\n2 é\n")).toEqual({
      sha256: sha("one\n2 é\n"),
      size: 9,
    });
    expect(readFileSync(at("lib/deep/x.txt"), "utf8")).toBe("one\n2 é\n");
    expect(await save("lib/deep/x.txt", "")).toEqual({ sha256: sha(""), size: 0 });
  });

  it("keeps CRLF, the byte order mark and the last newline as typed", async () => {
    writeFileSync(at("dos.txt"), "\ufeffa\r\nb\r\n");
    const saved = await save("dos.txt", "a\nc\nd");
    const bytes = readFileSync(at("dos.txt"));
    expect(bytes.toString("utf8")).toBe("\ufeffa\r\nc\r\nd");
    expect(saved).toEqual({ sha256: sha(bytes), size: bytes.length });
  });

  it("keeps mode bits, whatever the umask", async () => {
    for (const mode of [0o755, 0o666, 0o600]) {
      chmodSync(at("lib/deep/x.txt"), mode);
      await save("lib/deep/x.txt", `mode ${mode}\n`);
      expect(statSync(at("lib/deep/x.txt")).mode & 0o7777).toBe(mode);
    }
  });

  it("writes in a linked worktree, and only while it is what the caller expects", async () => {
    git(repo.path, "worktree", "add", "-q", "-b", "side", "wt");
    const side: WorktreeTarget = { path: at("wt"), checkoutPath: repo.path, branch: "side" };
    const input = { file: "README.md", text: "side\n", expectedSha256: sha("# test repo\n") };
    await expectCode(writeWorkspaceFile({ ...side, branch: "main" }, input), "conflict");
    await expectCode(writeWorkspaceFile({ ...side, path: at("lib") }, input), "conflict");
    await expectCode(writeWorkspaceFile({ ...side, path: at("gone") }, input), "not_found");
    await writeWorkspaceFile(side, input);
    expect(readFileSync(at("wt/README.md"), "utf8")).toBe("side\n");
    expect(readFileSync(at("README.md"), "utf8")).toBe("# test repo\n");
    // The same file from the main checkout belongs to the other worktree.
    await expectCode(save("wt/README.md", "main\n"), "forbidden");
  });

  it("refuses paths that are not plain files of this checkout", async () => {
    git(repo.path, "init", "-q", "nested");
    mkdirSync(at("nested/sub"));
    writeFileSync(at("nested/sub/n.txt"), "n\n");
    symlinkSync("lib", at("lib-link"));
    linkSync(at("Zed.txt"), at("zed-2.txt"));
    const any = sha("");
    for (const file of [
      "",
      "/README.md",
      "../x",
      "lib/../README.md",
      "./README.md",
      "lib//x",
      "a\0",
    ])
      await expectCode(save(file, "x", any), "invalid_request");
    for (const file of [
      ".git/config",
      ".GIT/config",
      "src/.Git/x",
      "nested/sub/n.txt",
      "src/a.ts",
      "link-in",
      "link-out",
      "dir-out/secret.txt",
      "lib-link/deep/x.txt",
      "Zed.txt",
    ])
      await expectCode(save(file, "x", any), "forbidden");
    await expectCode(save("lib", "x", any), "invalid_request");
    expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("secret\n");
    expect(readFileSync(at("Zed.txt"), "utf8")).toBe("zed\n");
  });

  it.skipIf(process.getuid?.() === 0)("refuses files it may not write", async () => {
    chmodSync(at("README.md"), 0o444);
    await expectCode(save("README.md", "x"), "forbidden");
    expect((await readWorkspaceFile(repo.path, "README.md")).editable).toBe(false);
    chmodSync(at("lib/deep"), 0o555);
    try {
      await expectCode(save("lib/deep/x.txt", "x"), "forbidden");
    } finally {
      chmodSync(at("lib/deep"), 0o755);
    }
  });

  it("refuses files and text that do not survive a text field", async () => {
    for (const content of ["a\r\nb\n", "a\rb", "a\0b", Buffer.from([0x61, 0xff])]) {
      writeFileSync(at("f.txt"), content);
      await expectCode(save("f.txt", "x"), "invalid_request");
      expect(readFileSync(at("f.txt"))).toEqual(Buffer.from(content as string));
    }
    for (const text of ["a\r\n", "a\0", "\ufeffa", "\ud800"])
      await expectCode(save("README.md", text), "invalid_request");
  });

  it("limits the size on disk before and after", async () => {
    writeFileSync(at("big.txt"), Buffer.alloc(MAX_READ_BYTES + 1, "a"));
    await expectCode(save("big.txt", "x"), "too_large");
    writeFileSync(at("big.txt"), "a\r\n");
    await save("big.txt", "a".repeat(MAX_READ_BYTES));
    // Fits as typed, but not with CRLF or as UTF-8.
    writeFileSync(at("big.txt"), "a\r\n");
    await expectCode(save("big.txt", "\n".repeat(MAX_READ_BYTES / 2 + 1)), "too_large");
    await expectCode(save("big.txt", "é".repeat(MAX_READ_BYTES / 2 + 1)), "too_large");
    expect(readFileSync(at("big.txt"), "utf8")).toBe("a\r\n");
  });

  it("reports a stale or missing file as a conflict and does not create it", async () => {
    const stale = await expectCode(save("lib/deep/x.txt", "mine\n", sha("old\n")), "conflict");
    expect(stale.details).toEqual({ currentSha256: sha("one\ntwo\n") });
    // Also when what is there now could not be edited at all.
    writeFileSync(at("lib/deep/x.txt"), "a\0b");
    const binary = await expectCode(save("lib/deep/x.txt", "mine\n", sha("old\n")), "conflict");
    expect(binary.details).toEqual({ currentSha256: sha("a\0b") });
    for (const file of ["lib/gone.txt", "gone/x.txt", "README.md/x.txt"]) {
      const missing = await expectCode(save(file, "mine\n", sha("old\n")), "conflict");
      expect(missing.details).toEqual({ currentSha256: null });
      expect(existsSync(at(file))).toBe(false);
    }
  });

  it("accepts what is already there without writing, even from a stale version", async () => {
    writeFileSync(at("dos.txt"), "a\r\nb\r\n");
    const before = statSync(at("dos.txt"));
    const same = await save("dos.txt", "a\nb\n", sha("old"), () => {
      throw new Error("must not write");
    });
    expect(same).toEqual({ sha256: sha("a\r\nb\r\n"), size: 6 });
    const after = statSync(at("dos.txt"));
    expect([after.ino, after.mtimeMs]).toEqual([before.ino, before.mtimeMs]);
  });

  describe("when something changes just before the rename", () => {
    const file = "lib/deep/x.txt";
    const during = async (change: () => void) =>
      (await expectCode(save(file, "mine\n", undefined, change), "conflict")).details;

    it("keeps another program's write", async () => {
      expect(await during(() => writeFileSync(at(file), "theirs\n"))).toEqual({
        currentSha256: sha("theirs\n"),
      });
      expect(readFileSync(at(file), "utf8")).toBe("theirs\n");
    });

    it("does not bring back a deleted file", async () => {
      expect(await during(() => rmSync(at(file)))).toEqual({ currentSha256: null });
      expect(existsSync(at(file))).toBe(false);
    });

    it("notices a replaced file, even with the same content", async () => {
      const swap = () => {
        writeFileSync(at("lib/deep/new"), "one\ntwo\n");
        renameSync(at("lib/deep/new"), at(file));
      };
      expect(await during(swap)).toEqual({ currentSha256: sha("one\ntwo\n") });
      const link = () => {
        rmSync(at(file));
        symlinkSync(join(outside, "secret.txt"), at(file));
      };
      expect(await during(link)).toEqual({ currentSha256: null });
      expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("secret\n");
    });

    it("notices a swapped folder and still removes its temporary file", async () => {
      const swap = () => {
        renameSync(at("lib/deep"), at("lib/moved"));
        mkdirSync(at("lib/deep"));
        writeFileSync(at(file), "one\ntwo\n");
      };
      expect(await during(swap)).toEqual({ currentSha256: sha("one\ntwo\n") });
      expect(readdirSync(at("lib/moved"))).toEqual(["x.txt"]);

      const link = () => {
        renameSync(at("lib/deep"), join(outside, "deep"));
        symlinkSync(join(outside, "deep"), at("lib/deep"));
      };
      expect(await during(link)).toEqual({ currentSha256: null });
      expect(readFileSync(join(outside, "deep", "x.txt"), "utf8")).toBe("one\ntwo\n");
      expect(leftovers(outside)).toEqual([]);
    });

    it("removes its temporary file when anything else fails", async () => {
      let seen: unknown[] = [];
      const failing = save(file, "mine\n", undefined, () => {
        seen = leftovers();
        throw new Error("disk on fire");
      });
      await expect(failing).rejects.toThrow("disk on fire");
      expect(seen).toHaveLength(1);
      expect(leftovers()).toEqual([]);
      expect(readFileSync(at(file), "utf8")).toBe("one\ntwo\n");
    });
  });
});

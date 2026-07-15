import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { resolveDataRoot } from "../../../src/main/persistence/data-root";
import {
  JsonRepository,
  PersistenceError,
} from "../../../src/main/persistence/json-repository";

const roots: string[] = [];
async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "ykc-persistence-"));
  roots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

const v1Schema = z.object({ schemaVersion: z.literal(1), value: z.string() });

describe("resolveDataRoot", () => {
  it("resolves installed and portable roots deterministically", () => {
    expect(
      resolveDataRoot({
        portable: false,
        userDataPath: "C:\\Users\\tester\\AppData\\YKC",
      }),
    ).toBe(path.resolve("C:\\Users\\tester\\AppData\\YKC", "data"));
    expect(
      resolveDataRoot({
        portable: true,
        execPath: "D:\\tools\\ykc\\simulator.exe",
      }),
    ).toBe(path.resolve("D:\\tools\\ykc", "data"));
  });

  it("rejects missing or relative platform paths", () => {
    expect(() =>
      resolveDataRoot({ portable: false, userDataPath: "relative" }),
    ).toThrow();
    expect(() =>
      resolveDataRoot({ portable: true, execPath: "simulator.exe" }),
    ).toThrow();
  });
});

describe("JsonRepository", () => {
  it("returns null for a missing file and ignores an interrupted sibling temp file", async () => {
    const root = await temporaryRoot();
    const repository = new JsonRepository({
      dataRoot: root,
      fileName: "config.json",
      schema: v1Schema,
    });
    await writeFile(
      path.join(root, "config.json.tmp"),
      '{"schemaVersion":1,"value":"interrupted"}',
    );
    expect(await repository.load()).toBeNull();
    expect(
      await readFile(path.join(root, "config.json.tmp"), "utf8"),
    ).toContain("interrupted");
  });

  it("atomically saves and loads validated JSON", async () => {
    const root = await temporaryRoot();
    const repository = new JsonRepository({
      dataRoot: root,
      fileName: "config.json",
      schema: v1Schema,
    });
    await repository.save({ schemaVersion: 1, value: "valid" });
    expect(await repository.load()).toEqual({
      schemaVersion: 1,
      value: "valid",
    });
    await expect(
      readFile(path.join(root, "config.json.tmp"), "utf8"),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("skips unsupported parent directory fsync on Windows but performs it elsewhere", async () => {
    const root = await temporaryRoot();
    let windowsCalls = 0;
    let posixCalls = 0;
    await new JsonRepository({
      dataRoot: root,
      fileName: "windows.json",
      schema: v1Schema,
      platform: "win32",
      parentDirectorySync: async () => {
        windowsCalls += 1;
      },
    }).save({ schemaVersion: 1, value: "windows" });
    await new JsonRepository({
      dataRoot: root,
      fileName: "posix.json",
      schema: v1Schema,
      platform: "linux",
      parentDirectorySync: async () => {
        posixCalls += 1;
      },
    }).save({ schemaVersion: 1, value: "posix" });
    expect(windowsCalls).toBe(0);
    expect(posixCalls).toBe(1);
  });

  it("does not replace the last valid target when writing is interrupted before rename", async () => {
    const root = await temporaryRoot();
    const first = new JsonRepository({
      dataRoot: root,
      fileName: "config.json",
      schema: v1Schema,
    });
    await first.save({ schemaVersion: 1, value: "last-valid" });
    const interrupted = new JsonRepository({
      dataRoot: root,
      fileName: "config.json",
      schema: v1Schema,
      hooks: {
        beforeRename: (_temporary, target) => {
          if (target.endsWith("config.json")) {
            throw new Error("simulated interruption");
          }
        },
      },
    });

    await expect(
      interrupted.save({ schemaVersion: 1, value: "incomplete" }),
    ).rejects.toBeInstanceOf(PersistenceError);
    expect(await first.load()).toEqual({
      schemaVersion: 1,
      value: "last-valid",
    });
  });

  it("keeps the prior validated version as a backup", async () => {
    const root = await temporaryRoot();
    const repository = new JsonRepository({
      dataRoot: root,
      fileName: "config.json",
      schema: v1Schema,
    });
    await repository.save({ schemaVersion: 1, value: "first" });
    await repository.save({ schemaVersion: 1, value: "second" });
    expect(
      JSON.parse(await readFile(path.join(root, "config.json.bak"), "utf8")),
    ).toEqual({ schemaVersion: 1, value: "first" });
  });

  it("loads an explicit pure v0 to v1 migration without silently overwriting source evidence", async () => {
    const root = await temporaryRoot();
    const file = path.join(root, "config.json");
    const original = '{"schemaVersion":0,"legacy":"old"}';
    await writeFile(file, original);
    const repository = new JsonRepository({
      dataRoot: root,
      fileName: "config.json",
      schema: v1Schema,
      migrations: {
        0: (input: Record<string, unknown>) => ({
          schemaVersion: 1,
          value: input.legacy,
        }),
      },
    });
    expect(await repository.load()).toEqual({ schemaVersion: 1, value: "old" });
    expect(await readFile(file, "utf8")).toBe(original);
  });

  it("throws an actionable Chinese error for corrupt JSON and preserves all evidence", async () => {
    const root = await temporaryRoot();
    const target = path.join(root, "config.json");
    const backup = `${target}.bak`;
    const temp = `${target}.tmp`;
    await Promise.all([
      writeFile(target, "{bad"),
      writeFile(backup, '{"schemaVersion":1,"value":"good"}'),
      writeFile(temp, "partial"),
    ]);
    const repository = new JsonRepository({
      dataRoot: root,
      fileName: "config.json",
      schema: v1Schema,
    });
    await expect(repository.load()).rejects.toEqual(
      expect.objectContaining({
        name: "PersistenceError",
        message: expect.stringContaining(target),
        cause: expect.anything(),
      }),
    );
    await expect(repository.load()).rejects.toThrow("备份");
    expect(await readFile(target, "utf8")).toBe("{bad");
    expect(await readFile(backup, "utf8")).toContain("good");
    expect(await readFile(temp, "utf8")).toBe("partial");
  });

  it("does not replace a good backup when the current target is corrupt", async () => {
    const root = await temporaryRoot();
    const target = path.join(root, "config.json");
    await Promise.all([
      writeFile(target, "{bad"),
      writeFile(`${target}.bak`, '{"schemaVersion":1,"value":"good"}'),
    ]);
    const repository = new JsonRepository({
      dataRoot: root,
      fileName: "config.json",
      schema: v1Schema,
    });
    await expect(
      repository.save({ schemaVersion: 1, value: "new" }),
    ).rejects.toBeInstanceOf(PersistenceError);
    expect(await readFile(`${target}.bak`, "utf8")).toContain("good");
    expect(await readFile(target, "utf8")).toBe("{bad");
  });

  it("serializes concurrent saves with deterministic last-call-wins behavior", async () => {
    const root = await temporaryRoot();
    const repository = new JsonRepository({
      dataRoot: root,
      fileName: "config.json",
      schema: v1Schema,
    });
    await Promise.all([
      repository.save({ schemaVersion: 1, value: "first" }),
      repository.save({ schemaVersion: 1, value: "second" }),
    ]);
    expect(await repository.load()).toEqual({
      schemaVersion: 1,
      value: "second",
    });
    expect(
      JSON.parse(await readFile(path.join(root, "config.json.bak"), "utf8"))
        .value,
    ).toBe("first");
  });

  it("rejects traversal file names and invalid values before writing", async () => {
    const root = await temporaryRoot();
    expect(
      () =>
        new JsonRepository({
          dataRoot: root,
          fileName: "../escape.json",
          schema: v1Schema,
        }),
    ).toThrow();
    const repository = new JsonRepository({
      dataRoot: root,
      fileName: "config.json",
      schema: v1Schema,
    });
    await expect(
      repository.save({ schemaVersion: 1, value: 123 } as never),
    ).rejects.toBeInstanceOf(PersistenceError);
    await mkdir(path.join(root, "sub"), { recursive: true });
    expect(await repository.load()).toBeNull();
  });

  it.each([
    "",
    ".",
    "..",
    "CON",
    "con.json",
    "NUL.txt",
    "COM1.json",
    "LPT9 ",
    "name/child.json",
    "name\\child.json",
    "C:\\escape.json",
    "config.json.",
    "config.json ",
    "normal. ",
  ])("rejects unsafe repository filename %j", async (fileName) => {
    const root = await temporaryRoot();
    expect(
      () => new JsonRepository({ dataRoot: root, fileName, schema: v1Schema }),
    ).toThrow();
  });
});

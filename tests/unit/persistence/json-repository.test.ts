import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { EventEmitter } from "node:events";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { resolveDataRoot } from "../../../src/main/persistence/data-root";
import {
  JsonRepository,
  MAX_REPOSITORY_BYTES,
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
  it("keeps the existing document when a save exceeds the read byte limit", async () => {
    const repository = new JsonRepository({
      dataRoot: await temporaryRoot(),
      fileName: "config.json",
      schema: v1Schema,
    });
    const original = { schemaVersion: 1 as const, value: "valid" };
    await repository.save(original);
    const oversized = "桩".repeat(Math.ceil(MAX_REPOSITORY_BYTES / 3));

    await expect(repository.save({ ...original, value: oversized })).rejects.toBeInstanceOf(PersistenceError);
    expect(await repository.load()).toEqual(original);
  });
  it("normalizes Windows target aliases to one process queue key", async () => {
    const persistenceModule =
      await import("../../../src/main/persistence/json-repository");
    const normalizeTargetKey = Reflect.get(
      persistenceModule,
      "normalizeTargetKey",
    );
    expect(normalizeTargetKey).toBeTypeOf("function");
    expect(
      Reflect.apply(normalizeTargetKey, undefined, [
        "C:/Data/YKC/CONFIG.json",
        "win32",
      ]),
    ).toBe(
      Reflect.apply(normalizeTargetKey, undefined, [
        "c:\\data\\ykc\\config.JSON",
        "win32",
      ]),
    );
  });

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
  }, 15_000);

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

  it("does not rename a completed temp file after its save signal is aborted", async () => {
    const root = await temporaryRoot();
    const target = path.join(root, "config.json");
    const initial = new JsonRepository({ dataRoot: root, fileName: "config.json", schema: v1Schema });
    await initial.save({ schemaVersion: 1, value: "last-valid" });
    let releaseRename!: () => void;
    let markRenameReady!: () => void;
    const renameReady = new Promise<void>((resolve) => { markRenameReady = resolve; });
    const renameGate = new Promise<void>((resolve) => { releaseRename = resolve; });
    const repository = new JsonRepository({
      dataRoot: root,
      fileName: "config.json",
      schema: v1Schema,
      hooks: {
        beforeRename: async (_temporary, candidate) => {
          if (candidate === target) {
            markRenameReady();
            await renameGate;
          }
        },
      },
    });
    const controller = new AbortController();
    const saving = repository.save({ schemaVersion: 1, value: "must-not-commit" }, { signal: controller.signal });
    await renameReady;
    controller.abort(new Error("runtime closed"));
    releaseRename();
    await expect(saving).rejects.toThrow(/abort|closed|cancel/i);
    expect(JSON.parse(await readFile(target, "utf8"))).toEqual({ schemaVersion: 1, value: "last-valid" });
    expect((await readdir(root)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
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

  it("serializes saves across repository instances and preserves the prior backup", async () => {
    const root = await temporaryRoot();
    let releaseFirst!: () => void;
    let signalFirst!: () => void;
    const firstBlocked = new Promise<void>((resolve) => {
      signalFirst = resolve;
    });
    const release = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const first = new JsonRepository({
      dataRoot: root,
      fileName: "config.json",
      schema: v1Schema,
      hooks: {
        beforeRename: async (_temporary, target) => {
          if (target.endsWith("config.json")) {
            signalFirst();
            await release;
          }
        },
      },
    });
    const second = new JsonRepository({
      dataRoot: root,
      fileName: "config.json",
      schema: v1Schema,
    });
    const saveFirst = first.save({ schemaVersion: 1, value: "first" });
    await firstBlocked;
    const saveSecond = second.save({ schemaVersion: 1, value: "second" });
    releaseFirst();
    await Promise.all([saveFirst, saveSecond]);
    expect(await second.load()).toEqual({ schemaVersion: 1, value: "second" });
    expect(
      JSON.parse(await readFile(path.join(root, "config.json.bak"), "utf8")),
    ).toEqual({ schemaVersion: 1, value: "first" });
  });

  it("snapshots validated input before waiting in the target queue", async () => {
    const root = await temporaryRoot();
    let releaseFirst!: () => void;
    let signalFirst!: () => void;
    const firstBlocked = new Promise<void>((resolve) => {
      signalFirst = resolve;
    });
    const release = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const slow = new JsonRepository({
      dataRoot: root,
      fileName: "config.json",
      schema: v1Schema,
      hooks: {
        beforeRename: async (_temporary, target) => {
          if (target.endsWith("config.json")) {
            signalFirst();
            await release;
          }
        },
      },
    });
    const queued = new JsonRepository({
      dataRoot: root,
      fileName: "config.json",
      schema: v1Schema,
    });
    const saveFirst = slow.save({ schemaVersion: 1, value: "first" });
    await firstBlocked;
    const input = { schemaVersion: 1 as const, value: "call-time" };
    const saveSecond = queued.save(input);
    input.value = "mutated-after-save";
    releaseFirst();
    await Promise.all([saveFirst, saveSecond]);
    expect(await queued.load()).toEqual({
      schemaVersion: 1,
      value: "call-time",
    });
  });

  it("uses exclusive unique temp files, retries EEXIST, and cleans up only its own temp", async () => {
    const root = await temporaryRoot();
    const collision = path.join(
      root,
      `config.json.${process.pid}.collision.tmp`,
    );
    await writeFile(collision, "do-not-touch");
    const tokens = ["collision", "fresh"];
    const flags: string[] = [];
    const repository = new JsonRepository({
      dataRoot: root,
      fileName: "config.json",
      schema: v1Schema,
      temporaryTokenFactory: () => tokens.shift() ?? "unexpected",
      fileSystem: {
        open: async (file, flag) => {
          flags.push(String(flag));
          return open(file, flag);
        },
      },
    });
    await repository.save({ schemaVersion: 1, value: "valid" });
    expect(flags).toContain("wx");
    expect(await readFile(collision, "utf8")).toBe("do-not-touch");
    await expect(
      readFile(path.join(root, `config.json.${process.pid}.fresh.tmp`), "utf8"),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("preserves a failed atomic-write temp when reporting rename-preparation and cleanup failures", async () => {
    const root = await temporaryRoot();
    const writeFailure = new Error("before rename failed");
    const cleanupFailure = new Error("temp cleanup failed");
    const temporary = path.join(
      root,
      `config.json.${process.pid}.cleanup-proof.tmp`,
    );
    const repository = new JsonRepository({
      dataRoot: root,
      fileName: "config.json",
      schema: v1Schema,
      temporaryTokenFactory: () => "cleanup-proof",
      hooks: {
        beforeRename: () => {
          throw writeFailure;
        },
      },
      fileSystem: {
        rm: async () => {
          throw cleanupFailure;
        },
      },
    });

    const failure = await repository
      .save({ schemaVersion: 1, value: "not-saved" })
      .catch((error: unknown) => error);
    expect(failure).toMatchObject({
      name: "PersistenceError",
      message: expect.stringMatching(/原子写入/u),
      cause: expect.any(AggregateError),
    });
    expect(
      ((failure as PersistenceError).cause as AggregateError).errors,
    ).toEqual([writeFailure, cleanupFailure]);
    expect(await readFile(temporary, "utf8")).toContain('"not-saved"');
  });

  it("preserves temp write and handle-close failures together", async () => {
    const root = await temporaryRoot();
    const writeFailure = new Error("write failed");
    const closeFailure = new Error("close failed");
    const repository = new JsonRepository({
      dataRoot: root,
      fileName: "config.json",
      schema: v1Schema,
      fileSystem: {
        open: async (file, flags) =>
          flags === "wx"
            ? ({
                writeFile: async () => {
                  throw writeFailure;
                },
                close: async () => {
                  throw closeFailure;
                },
              } as unknown as Awaited<ReturnType<typeof open>>)
            : open(file, flags),
      },
    });

    const failure = await repository
      .save({ schemaVersion: 1, value: "not-saved" })
      .catch((error: unknown) => error);
    expect(failure).toMatchObject({
      name: "PersistenceError",
      message: expect.stringMatching(/原子写入/u),
      cause: expect.any(AggregateError),
    });
    expect(
      ((failure as PersistenceError).cause as AggregateError).errors,
    ).toEqual([writeFailure, closeFailure]);
  });

  it("rejects target and backup symlinks before following them", async () => {
    const root = await temporaryRoot();
    const target = path.join(root, "config.json");
    let followed = false;
    const repository = new JsonRepository({
      dataRoot: root,
      fileName: "config.json",
      schema: v1Schema,
      fileSystem: {
        lstat: async (file) =>
          file === target || file === `${target}.bak`
            ? {
                dev: 1,
                ino: 1,
                size: 32,
                mtimeMs: Date.now(),
                isFile: () => false,
                isSymbolicLink: () => true,
              }
            : lstat(file),
        open: async (file, flags) =>
          file === target
            ? ({
                stat: async () => ({
                  dev: 2,
                  ino: 2,
                  size: 32,
                  isFile: () => true,
                }),
                read: async () => {
                  followed = true;
                  return { bytesRead: 0, buffer: Buffer.alloc(0) };
                },
                close: async () => undefined,
              } as never)
            : open(file, flags),
      },
    });
    await expect(repository.load()).rejects.toBeInstanceOf(PersistenceError);
    await expect(
      repository.save({ schemaVersion: 1, value: "new" }),
    ).rejects.toBeInstanceOf(PersistenceError);
    expect(followed).toBe(false);
  });

  it("rejects an existing backup symlink even when the target is absent", async () => {
    const root = await temporaryRoot();
    const target = path.join(root, "config.json");
    const repository = new JsonRepository({
      dataRoot: root,
      fileName: "config.json",
      schema: v1Schema,
      fileSystem: {
        lstat: async (file) => {
          if (file === target || file === `${target}.lock`)
            throw Object.assign(new Error("missing"), { code: "ENOENT" });
          if (file === `${target}.bak`)
            return {
              size: 32,
              isSymbolicLink: () => true,
            };
          return lstat(file);
        },
      },
    });
    await expect(
      repository.save({ schemaVersion: 1, value: "new" }),
    ).rejects.toBeInstanceOf(PersistenceError);
    await expect(readFile(target, "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("rejects repository files over five MiB before reading JSON", async () => {
    const root = await temporaryRoot();
    await writeFile(
      path.join(root, "config.json"),
      Buffer.alloc(5 * 1024 * 1024 + 1, 0x20),
    );
    const repository = new JsonRepository({
      dataRoot: root,
      fileName: "config.json",
      schema: v1Schema,
    });
    await expect(repository.load()).rejects.toMatchObject({
      name: "PersistenceError",
      message: expect.stringContaining("config.json"),
      cause: expect.anything(),
    });
  });

  it("rejects a path/handle identity mismatch without reading the opened object", async () => {
    const root = await temporaryRoot();
    let handleReads = 0;
    const repository = new JsonRepository({
      dataRoot: root,
      fileName: "config.json",
      schema: v1Schema,
      fileSystem: {
        lstat: async () => ({
          dev: 1,
          ino: 10,
          size: 32,
          mtimeMs: Date.now(),
          isFile: () => true,
          isSymbolicLink: () => false,
        }),
        open: async () =>
          ({
            stat: async () => ({
              dev: 2,
              ino: 20,
              size: 32,
              mtimeMs: Date.now(),
              isFile: () => true,
              isSymbolicLink: () => false,
            }),
            read: async () => {
              handleReads += 1;
              return { bytesRead: 0, buffer: Buffer.alloc(0) };
            },
            close: async () => undefined,
          }) as never,
      },
    });
    await expect(repository.load()).rejects.toBeInstanceOf(PersistenceError);
    expect(handleReads).toBe(0);
  });

  it("preserves identity and read-handle close failures together", async () => {
    const root = await temporaryRoot();
    const closeFailure = new Error("close failed");
    const repository = new JsonRepository({
      dataRoot: root,
      fileName: "config.json",
      schema: v1Schema,
      fileSystem: {
        lstat: async () => ({
          dev: 1,
          ino: 10,
          size: 32,
          isFile: () => true,
          isSymbolicLink: () => false,
        }),
        open: async () =>
          ({
            stat: async () => ({
              dev: 2,
              ino: 20,
              size: 32,
              isFile: () => true,
              isSymbolicLink: () => false,
            }),
            close: async () => {
              throw closeFailure;
            },
          }) as never,
      },
    });

    const failure = await repository.load().catch((error: unknown) => error);
    expect(failure).toMatchObject({
      name: "PersistenceError",
      message: expect.stringMatching(/读取.*关闭读取句柄/u),
      cause: expect.any(AggregateError),
    });
    const causes = (failure as PersistenceError).cause as AggregateError;
    expect(causes.errors).toEqual([
      expect.objectContaining({
        cause: expect.objectContaining({ code: "FILE_IDENTITY_CHANGED" }),
      }),
      expect.objectContaining({ cause: closeFailure }),
    ]);
  });

  it("reports a read-handle close failure after a successful read", async () => {
    const root = await temporaryRoot();
    const closeFailure = new Error("close failed");
    const content = Buffer.from('{"schemaVersion":1,"value":"valid"}');
    let offset = 0;
    const identity = {
      dev: 1,
      ino: 10,
      size: content.length,
      isFile: () => true,
      isSymbolicLink: () => false,
    };
    const repository = new JsonRepository({
      dataRoot: root,
      fileName: "config.json",
      schema: v1Schema,
      fileSystem: {
        lstat: async () => identity,
        open: async () =>
          ({
            stat: async () => identity,
            read: async (buffer: Buffer) => {
              if (offset >= content.length) return { bytesRead: 0, buffer };
              content.copy(buffer, 0, offset);
              const bytesRead = content.length - offset;
              offset = content.length;
              return { bytesRead, buffer };
            },
            close: async () => {
              throw closeFailure;
            },
          }) as never,
      },
    });

    await expect(repository.load()).rejects.toMatchObject({
      name: "PersistenceError",
      message: expect.stringMatching(/关闭读取句柄/u),
      cause: closeFailure,
    });
  });

  it("bounds handle reads when a file grows after its initial stat", async () => {
    const root = await temporaryRoot();
    let requestedBytes = 0;
    const identity = {
      dev: 1,
      ino: 10,
      size: 32,
      mtimeMs: Date.now(),
      isFile: () => true,
      isSymbolicLink: () => false,
    };
    const repository = new JsonRepository({
      dataRoot: root,
      fileName: "config.json",
      schema: v1Schema,
      fileSystem: {
        lstat: async () => identity,
        open: async () =>
          ({
            stat: async () => identity,
            read: async (buffer: Buffer, _offset: number, length: number) => {
              requestedBytes += length;
              buffer.fill(0x20, 0, length);
              return { bytesRead: length, buffer };
            },
            close: async () => undefined,
          }) as never,
      },
    });
    await expect(repository.load()).rejects.toBeInstanceOf(PersistenceError);
    expect(requestedBytes).toBeLessThanOrEqual(MAX_REPOSITORY_BYTES + 1);
  });

  it("continues the process-wide queue after a failed save", async () => {
    const root = await temporaryRoot();
    const failing = new JsonRepository({
      dataRoot: root,
      fileName: "config.json",
      schema: v1Schema,
      hooks: {
        beforeRename: (_temporary, target) => {
          if (target.endsWith("config.json")) throw new Error("fail once");
        },
      },
    });
    const recovery = new JsonRepository({
      dataRoot: root,
      fileName: "config.json",
      schema: v1Schema,
    });
    await expect(
      failing.save({ schemaVersion: 1, value: "failed" }),
    ).rejects.toBeInstanceOf(PersistenceError);
    await recovery.save({ schemaVersion: 1, value: "recovered" });
    expect(await recovery.load()).toEqual({
      schemaVersion: 1,
      value: "recovered",
    });
  });

  it("reports a lock release failure after a successful transaction", async () => {
    const root = await temporaryRoot();
    const releaseFailure = new Error("release failed");
    const repository = new JsonRepository({
      dataRoot: root,
      fileName: "config.json",
      schema: v1Schema,
      crossProcessLock: async () => async () => {
        throw releaseFailure;
      },
    });

    await expect(
      repository.save({ schemaVersion: 1, value: "saved" }),
    ).rejects.toMatchObject({
      name: "PersistenceError",
      message: expect.stringMatching(/释放跨进程锁/u),
      cause: releaseFailure,
    });
    expect(await repository.load()).toEqual({
      schemaVersion: 1,
      value: "saved",
    });
  });

  it("preserves transaction and lock release failures together", async () => {
    const root = await temporaryRoot();
    const transactionFailure = new Error("transaction failed");
    const releaseFailure = new Error("release failed");
    const repository = new JsonRepository({
      dataRoot: root,
      fileName: "config.json",
      schema: v1Schema,
      hooks: {
        beforeRename: () => {
          throw transactionFailure;
        },
      },
      crossProcessLock: async () => async () => {
        throw releaseFailure;
      },
    });

    const failure = await repository
      .save({ schemaVersion: 1, value: "not-saved" })
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(PersistenceError);
    expect(failure).toMatchObject({
      message: expect.stringMatching(/释放跨进程锁/u),
      cause: expect.any(AggregateError),
    });
    const causes = (failure as PersistenceError).cause as AggregateError;
    expect(causes.errors).toEqual([
      expect.objectContaining({ cause: transactionFailure }),
      releaseFailure,
    ]);
  });

  it("preserves transaction, lock, and gate release failures together", async () => {
    const root = await temporaryRoot();
    const transactionFailure = new Error("transaction failed");
    const lockReleaseFailure = new Error("lock release failed");
    const gateReleaseFailure = new Error("gate release failed");
    const repository = new JsonRepository({
      dataRoot: root,
      fileName: "config.json",
      schema: v1Schema,
      hooks: {
        beforeRename: () => {
          throw transactionFailure;
        },
      },
      crossProcessLock: async () => async () => {
        throw lockReleaseFailure;
      },
      acquisitionGate: async () => async () => {
        throw gateReleaseFailure;
      },
    });

    const failure = await repository
      .save({ schemaVersion: 1, value: "not-saved" })
      .catch((error: unknown) => error);
    expect(failure).toMatchObject({
      name: "PersistenceError",
      message: expect.stringMatching(/释放跨进程锁和获取门/u),
      cause: expect.any(AggregateError),
    });
    expect(
      ((failure as PersistenceError).cause as AggregateError).errors,
    ).toEqual([
      expect.objectContaining({ cause: transactionFailure }),
      lockReleaseFailure,
      gateReleaseFailure,
    ]);
  });

  it("releases the acquisition gate when transaction lock acquisition fails", async () => {
    const root = await temporaryRoot();
    const lockFailure = new Error("lock failed");
    let gateReleases = 0;
    const repository = new JsonRepository({
      dataRoot: root,
      fileName: "config.json",
      schema: v1Schema,
      acquisitionGate: async () => async () => {
        gateReleases += 1;
      },
      crossProcessLock: async () => {
        throw lockFailure;
      },
    });

    await expect(
      repository.save({ schemaVersion: 1, value: "not-saved" }),
    ).rejects.toMatchObject({
      name: "PersistenceError",
      message: expect.stringMatching(/获取跨进程锁/u),
      cause: lockFailure,
    });
    expect(gateReleases).toBe(1);
  });

  it("releases an acquired transaction lock when acquisition gate release fails", async () => {
    const root = await temporaryRoot();
    const gateFailure = new Error("gate release failed");
    let lockReleases = 0;
    const repository = new JsonRepository({
      dataRoot: root,
      fileName: "config.json",
      schema: v1Schema,
      acquisitionGate: async () => async () => {
        throw gateFailure;
      },
      crossProcessLock: async () => async () => {
        lockReleases += 1;
      },
    });

    await expect(
      repository.save({ schemaVersion: 1, value: "not-saved" }),
    ).rejects.toMatchObject({
      name: "PersistenceError",
      message: expect.stringMatching(/释放跨进程锁获取门/u),
      cause: gateFailure,
    });
    expect(lockReleases).toBe(1);
  });

  it("holds the acquisition gate until the transaction lock is released", async () => {
    const root = await temporaryRoot();
    const events: string[] = [];
    const repository = new JsonRepository({
      dataRoot: root,
      fileName: "config.json",
      schema: v1Schema,
      acquisitionGate: async () => {
        events.push("gate acquired");
        return async () => {
          events.push("gate released");
        };
      },
      crossProcessLock: async () => {
        events.push("lock acquired");
        return async () => {
          events.push("lock released");
        };
      },
      hooks: {
        beforeRename: (_temporary, target) => {
          if (target.endsWith("config.json")) events.push("transaction");
        },
      },
    });

    await repository.save({ schemaVersion: 1, value: "saved" });
    expect(events).toEqual([
      "gate acquired",
      "lock acquired",
      "transaction",
      "lock released",
      "gate released",
    ]);
  });

  it("captures a named-pipe operational error until gate release", async () => {
    const root = await temporaryRoot();
    const operationalFailure = new Error("pipe failed while held");
    let closeCalls = 0;
    const server = Object.assign(new EventEmitter(), {
      listen: () => {
        queueMicrotask(() => server.emit("listening"));
        return server;
      },
      close: (callback: (error?: Error) => void) => {
        closeCalls += 1;
        queueMicrotask(() => callback());
        return server;
      },
    });
    const repository = new JsonRepository({
      dataRoot: root,
      fileName: "config.json",
      schema: v1Schema,
      platform: "win32",
      gateServerFactory: () => server as never,
      crossProcessLock: async () => async () => undefined,
      hooks: {
        beforeRename: (_temporary, target) => {
          if (target.endsWith("config.json"))
            server.emit("error", operationalFailure);
        },
      },
    });

    await expect(
      repository.save({ schemaVersion: 1, value: "saved" }),
    ).rejects.toMatchObject({
      name: "PersistenceError",
      message: expect.stringMatching(/释放跨进程锁获取门/u),
      cause: operationalFailure,
    });
    expect(closeCalls).toBe(1);
    expect(server.listenerCount("error")).toBe(0);
  });

  it("wraps serialization failures with a Chinese action, path, and cause", async () => {
    const root = await temporaryRoot();
    const repository = new JsonRepository({
      dataRoot: root,
      fileName: "config.json",
      schema: z.any(),
    });
    await expect(repository.save({ value: 1n })).rejects.toMatchObject({
      name: "PersistenceError",
      message: expect.stringMatching(/序列化.*config\.json/u),
      cause: expect.anything(),
    });
  });

  it("reports the latest migrated version and validation error", async () => {
    const root = await temporaryRoot();
    await writeFile(
      path.join(root, "config.json"),
      '{"schemaVersion":0,"legacy":"old"}',
    );
    const repository = new JsonRepository({
      dataRoot: root,
      fileName: "config.json",
      schema: z.object({
        schemaVersion: z.literal(2),
        value: z.string(),
      }),
      migrations: {
        0: () => ({ schemaVersion: 1, value: 123 }),
        1: (input) => ({ ...input, schemaVersion: 2 }),
      },
    });
    await expect(repository.load()).rejects.toMatchObject({
      name: "PersistenceError",
      message: expect.stringMatching(/0.*2|2.*0/u),
      cause: expect.objectContaining({
        issues: expect.arrayContaining([
          expect.objectContaining({ path: ["value"] }),
        ]),
      }),
    });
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
    "config.json:stream",
    'config".json',
    "config*.json",
    "config?.json",
    "config<.json",
    "config>.json",
    "config|.json",
    "config\0.json",
    "config\u001f.json",
    "CONIN$",
    "conout$.json",
    "COM¹",
    "com².txt",
    "COM³.json",
    "LPT¹",
    "lpt².txt",
    "LPT³.json",
  ])("rejects unsafe repository filename %j", async (fileName) => {
    const root = await temporaryRoot();
    expect(
      () => new JsonRepository({ dataRoot: root, fileName, schema: v1Schema }),
    ).toThrow();
  });
});

import { createHash, randomUUID } from "node:crypto";
import { constants, realpath as realpathCallback } from "node:fs";
import { lstat, mkdir, open, readdir, rename, rm } from "node:fs/promises";
import { createServer } from "node:net";
import type { Server, Socket } from "node:net";
import path from "node:path";
import { promisify } from "node:util";

import properLockfile from "proper-lockfile";
import type { LockOptions } from "proper-lockfile";
import type { z } from "zod";

export class PersistenceError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "PersistenceError";
  }
}

export const MAX_REPOSITORY_BYTES = 5 * 1024 * 1024;
const TEMP_OPEN_ATTEMPTS = 8;
const LOCK_STALE_MS = 5_000;
const LOCK_UPDATE_MS = 2_000;
const ACQUISITION_GATE_TIMEOUT_MS = 30_000;
const ACQUISITION_GATE_RETRY_MS = 25;
const ORPHAN_TEMP_AGE_MS = 4_000;
const READ_CHUNK_BYTES = 64 * 1024;
const realpathNative = promisify(realpathCallback.native);

type Release = () => Promise<void>;
type CrossProcessLock = (
  target: string,
  options: LockOptions,
) => Promise<Release>;
type AcquisitionGate = (target: string) => Promise<Release>;
type GateServerFactory = (listener: (socket: Socket) => void) => Server;

interface FileStats {
  readonly dev?: number | bigint;
  readonly ino?: number | bigint;
  readonly size: number;
  readonly mtimeMs?: number;
  isFile?(): boolean;
  isSymbolicLink(): boolean;
}

interface RepositoryFileSystem {
  mkdir(directory: string, options: { recursive: true }): Promise<unknown>;
  lstat(file: string): Promise<FileStats>;
  open(
    file: string,
    flags: Parameters<typeof open>[1],
  ): ReturnType<typeof open>;
  rename(source: string, target: string): Promise<void>;
  rm(file: string, options: { force: true }): Promise<void>;
}

const defaultFileSystem: RepositoryFileSystem = {
  mkdir,
  lstat,
  open,
  rename,
  rm,
};

const targetQueues = new Map<string, Promise<void>>();

export function normalizeTargetKey(
  target: string,
  platform: NodeJS.Platform,
): string {
  if (platform === "win32")
    return path.win32.normalize(target.replaceAll("/", "\\")).toLowerCase();
  return path.normalize(target);
}

function enqueueTarget(key: string, task: () => Promise<void>): Promise<void> {
  const previous = targetQueues.get(key) ?? Promise.resolve();
  const operation = previous.then(task);
  const tail = operation.catch(() => undefined);
  targetQueues.set(key, tail);
  void tail.then(() => {
    if (targetQueues.get(key) === tail) targetQueues.delete(key);
  });
  return operation;
}

function acquisitionGateName(target: string): string {
  const normalized = normalizeTargetKey(target, "win32");
  const digest = createHash("sha256").update(normalized, "utf8").digest("hex");
  return `\\\\.\\pipe\\ykc-json-repository-${digest}`;
}

async function acquireWindowsAcquisitionGate(
  target: string,
  serverFactory: GateServerFactory,
): Promise<Release> {
  const gate = acquisitionGateName(target);
  const deadline = Date.now() + ACQUISITION_GATE_TIMEOUT_MS;
  for (;;) {
    const server = serverFactory((socket) => socket.destroy());
    let operationalFailure: unknown;
    const onOperationalError = (error: Error): void => {
      operationalFailure ??= error;
    };
    const acquired = await new Promise<boolean>((resolve, reject) => {
      const onAcquisitionError = (error: Error): void => {
        server.off("listening", onListening);
        if (isNodeError(error) && error.code === "EADDRINUSE") resolve(false);
        else reject(error);
      };
      const onListening = (): void => {
        server.off("error", onAcquisitionError);
        server.on("error", onOperationalError);
        resolve(true);
      };
      server.once("error", onAcquisitionError);
      server.once("listening", onListening);
      try {
        server.listen({ path: gate, exclusive: true });
      } catch (error) {
        server.off("error", onAcquisitionError);
        server.off("listening", onListening);
        reject(error);
      }
    });
    if (acquired)
      return async () => {
        let closeFailure: unknown;
        try {
          await new Promise<void>((resolve, reject) => {
            server.close((error) => {
              if (error) reject(error);
              else resolve();
            });
          });
        } catch (error) {
          closeFailure = error;
        }
        server.off("error", onOperationalError);
        if (operationalFailure !== undefined && closeFailure !== undefined)
          throw new AggregateError(
            [operationalFailure, closeFailure],
            "命名管道运行和关闭均失败",
          );
        if (operationalFailure !== undefined) throw operationalFailure;
        if (closeFailure !== undefined) throw closeFailure;
      };
    if (Date.now() >= deadline)
      throw Object.assign(new Error(`等待跨进程锁获取门超时 ${gate}`), {
        code: "GATE_TIMEOUT",
        gate,
      });
    await new Promise<void>((resolve) =>
      setTimeout(resolve, ACQUISITION_GATE_RETRY_MS),
    );
  }
}

function noAcquisitionGate(): Promise<Release> {
  return Promise.resolve(async () => undefined);
}

export interface JsonRepositoryOptions<S extends z.ZodType> {
  dataRoot: string;
  fileName: string;
  schema: S;
  migrations?: Record<number, (input: Record<string, unknown>) => unknown>;
  hooks?: {
    beforeRename?: (temporary: string, target: string) => void | Promise<void>;
  };
  platform?: NodeJS.Platform;
  parentDirectorySync?: () => Promise<void>;
  temporaryTokenFactory?: () => string;
  crossProcessLock?: CrossProcessLock;
  acquisitionGate?: AcquisitionGate;
  gateServerFactory?: GateServerFactory;
  fileSystem?: Partial<RepositoryFileSystem>;
}

export interface JsonRepositorySaveOptions {
  readonly signal?: AbortSignal;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  throw signal.reason instanceof Error
    ? signal.reason
    : new Error("Repository save aborted");
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}

export class JsonRepository<S extends z.ZodType> {
  readonly #dataRoot: string;
  readonly #target: string;
  readonly #schema: S;
  readonly #migrations: Record<
    number,
    (input: Record<string, unknown>) => unknown
  >;
  readonly #beforeRename?: (
    temporary: string,
    target: string,
  ) => void | Promise<void>;
  readonly #platform: NodeJS.Platform;
  readonly #parentDirectorySync?: () => Promise<void>;
  readonly #temporaryTokenFactory: () => string;
  readonly #crossProcessLock: CrossProcessLock;
  readonly #acquisitionGate: AcquisitionGate;
  readonly #fileSystem: RepositoryFileSystem;

  constructor(options: JsonRepositoryOptions<S>) {
    if (!path.isAbsolute(options.dataRoot))
      throw new TypeError("dataRoot 必须是绝对路径");
    const trimmedName = options.fileName.replace(/[. ]+$/u, "");
    const reservedStem = trimmedName.split(".")[0]?.toUpperCase();
    const reserved =
      /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³])$/iu.test(
        reservedStem,
      );
    if (
      !options.fileName ||
      trimmedName !== options.fileName ||
      options.fileName === "." ||
      options.fileName === ".." ||
      reserved ||
      path.isAbsolute(options.fileName) ||
      path.win32.isAbsolute(options.fileName) ||
      path.basename(options.fileName) !== options.fileName ||
      options.fileName.includes("/") ||
      options.fileName.includes("\\") ||
      /[<>:"|?*]/u.test(options.fileName) ||
      [...options.fileName].some((character) => character.charCodeAt(0) <= 31)
    ) {
      throw new TypeError("fileName 只能是数据目录内的文件名");
    }
    this.#dataRoot = path.normalize(path.resolve(options.dataRoot));
    this.#target = path.resolve(this.#dataRoot, options.fileName);
    const relative = path.relative(this.#dataRoot, this.#target);
    if (
      !relative ||
      path.isAbsolute(relative) ||
      relative.startsWith(`..${path.sep}`) ||
      relative === ".." ||
      path.dirname(this.#target) !== this.#dataRoot
    )
      throw new TypeError("fileName 必须是数据目录内的直接子文件");
    this.#schema = options.schema;
    this.#migrations = options.migrations ?? {};
    this.#beforeRename = options.hooks?.beforeRename;
    this.#platform = options.platform ?? process.platform;
    this.#parentDirectorySync = options.parentDirectorySync;
    this.#temporaryTokenFactory = options.temporaryTokenFactory ?? randomUUID;
    this.#crossProcessLock = options.crossProcessLock ?? properLockfile.lock;
    this.#acquisitionGate =
      options.acquisitionGate ??
      (this.#platform === "win32"
        ? (target) =>
            acquireWindowsAcquisitionGate(
              target,
              options.gateServerFactory ?? createServer,
            )
        : noAcquisitionGate);
    this.#fileSystem = { ...defaultFileSystem, ...options.fileSystem };
  }

  async load(): Promise<z.output<S> | null> {
    const content = await this.#readExisting(this.#target, "读取");
    if (content === null) return null;
    return this.#parse(content);
  }

  save(value: z.input<S>, options: JsonRepositorySaveOptions = {}): Promise<void> {
    try {
      throwIfAborted(options.signal);
    } catch (error) {
      return Promise.reject(error);
    }
    let parsed: z.output<S>;
    try {
      parsed = this.#schema.parse(value);
    } catch (error) {
      return Promise.reject(this.#failure("校验待保存数据", error));
    }
    let serialized: string;
    try {
      const json = JSON.stringify(parsed, null, 2);
      if (json === undefined)
        throw new TypeError("schema 输出无法序列化为 JSON");
      serialized = `${json}\n`;
      if (Buffer.byteLength(serialized, "utf8") > MAX_REPOSITORY_BYTES)
        throw new RangeError("JSON 文件超过 5 MiB 限制");
    } catch (error) {
      return Promise.reject(this.#failure("序列化待保存数据", error));
    }
    return enqueueTarget(normalizeTargetKey(this.#target, this.#platform), () =>
      this.#saveNow(serialized, options.signal),
    );
  }

  async #saveNow(serialized: string, signal?: AbortSignal): Promise<void> {
    throwIfAborted(signal);
    try {
      await this.#fileSystem.mkdir(this.#dataRoot, { recursive: true });
    } catch (error) {
      throw this.#failure("创建数据目录", error);
    }

    let canonicalRoot: string;
    try {
      canonicalRoot = await realpathNative(this.#dataRoot);
    } catch (error) {
      throw this.#failure("解析数据目录真实路径", error);
    }
    throwIfAborted(signal);

    let compromised: unknown;
    const { releaseGate, releaseLock } = await this.#acquireTransactionLock(
      path.join(canonicalRoot, path.basename(this.#target)),
      {
        realpath: false,
        stale: LOCK_STALE_MS,
        update: LOCK_UPDATE_MS,
        retries: {
          retries: 100,
          factor: 1,
          minTimeout: 100,
          maxTimeout: 250,
          randomize: false,
        },
        onCompromised: (error) => {
          compromised = error;
        },
      },
    );

    let transactionFailure: unknown;
    try {
      throwIfAborted(signal);
      await this.#cleanupOrphanTemps();
      throwIfAborted(signal);
      if (compromised) throw this.#failure("维持跨进程锁", compromised);
      await this.#saveTransaction(serialized, signal);
      if (compromised) throw this.#failure("维持跨进程锁", compromised);
    } catch (error) {
      transactionFailure = error;
    }
    let lockReleaseFailure: unknown;
    try {
      await releaseLock();
    } catch (error) {
      lockReleaseFailure = error;
    }
    let gateReleaseFailure: unknown;
    try {
      await releaseGate();
    } catch (error) {
      gateReleaseFailure = error;
    }

    const releaseFailures = [lockReleaseFailure, gateReleaseFailure].filter(
      (failure) => failure !== undefined,
    );
    if (releaseFailures.length === 0) {
      if (transactionFailure !== undefined) throw transactionFailure;
      return;
    }
    const action =
      lockReleaseFailure !== undefined && gateReleaseFailure !== undefined
        ? "释放跨进程锁和获取门"
        : lockReleaseFailure !== undefined
          ? "释放跨进程锁"
          : "释放跨进程锁获取门";
    if (transactionFailure === undefined && releaseFailures.length === 1)
      throw this.#failure(action, releaseFailures[0]);
    throw this.#failure(
      action,
      new AggregateError(
        [transactionFailure, ...releaseFailures].filter(
          (failure) => failure !== undefined,
        ),
        "保存或释放跨进程锁资源失败",
      ),
    );
  }

  async #acquireTransactionLock(
    gateTarget: string,
    options: LockOptions,
  ): Promise<{ releaseGate: Release; releaseLock: Release }> {
    let releaseGate: Release;
    try {
      releaseGate = await this.#acquisitionGate(gateTarget);
    } catch (error) {
      throw this.#failure("获取跨进程锁获取门", error);
    }

    try {
      const releaseLock = await this.#crossProcessLock(this.#target, options);
      return { releaseGate, releaseLock };
    } catch (lockFailure) {
      let gateFailure: unknown;
      try {
        await releaseGate();
      } catch (error) {
        gateFailure = error;
      }
      if (gateFailure !== undefined)
        throw this.#failure(
          "获取跨进程锁",
          new AggregateError(
            [lockFailure, gateFailure],
            "获取跨进程锁和释放获取门均失败",
          ),
        );
      throw this.#failure("获取跨进程锁", lockFailure);
    }
  }

  async #saveTransaction(serialized: string, signal?: AbortSignal): Promise<void> {
    throwIfAborted(signal);
    const backup = `${this.#target}.bak`;
    await this.#assertWriteTarget(backup);
    const previous = await this.#readExisting(this.#target, "读取当前版本");
    if (previous !== null) {
      this.#parse(previous);
      await this.#atomicWrite(backup, previous, signal);
    }
    throwIfAborted(signal);
    await this.#atomicWrite(this.#target, serialized, signal);
  }

  async #cleanupOrphanTemps(): Promise<void> {
    let names: string[];
    try {
      names = await readdir(this.#dataRoot);
    } catch (error) {
      throw this.#failure("扫描遗留临时文件", error);
    }
    const base = path
      .basename(this.#target)
      .replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    const owned = new RegExp(
      `^(?:${base}|${base}\\.bak)\\.\\d+\\.[A-Za-z0-9-]+\\.tmp$`,
      "u",
    );
    const now = Date.now();
    for (const name of names) {
      if (!owned.test(name)) continue;
      const temporary = path.join(this.#dataRoot, name);
      let stats: FileStats;
      try {
        stats = await this.#fileSystem.lstat(temporary);
      } catch (error) {
        if (isNodeError(error) && error.code === "ENOENT") continue;
        throw this.#failure("检查遗留临时文件", error);
      }
      if (
        stats.isSymbolicLink() ||
        stats.isFile?.() !== true ||
        stats.mtimeMs === undefined ||
        now - stats.mtimeMs < ORPHAN_TEMP_AGE_MS
      )
        continue;
      try {
        await this.#fileSystem.rm(temporary, { force: true });
      } catch (error) {
        throw this.#failure("清理遗留临时文件", error);
      }
    }
  }

  async #readExisting(file: string, action: string): Promise<string | null> {
    return this.#readBoundedFile(file, action, MAX_REPOSITORY_BYTES);
  }

  async #readBoundedFile(
    file: string,
    action: string,
    maximumBytes: number,
  ): Promise<string | null> {
    let handle: Awaited<ReturnType<typeof open>>;
    try {
      const flags =
        constants.O_RDONLY |
        (this.#platform === "win32" ? 0 : constants.O_NOFOLLOW);
      handle = await this.#fileSystem.open(file, flags);
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") return null;
      throw this.#failure(`${action}时打开`, error);
    }
    let content: string | undefined;
    let readFailure: unknown;
    try {
      const handleStats = await handle.stat();
      if (!handleStats.isFile())
        throw Object.assign(new Error(`拒绝读取非普通文件 ${file}`), {
          code: "NOT_REGULAR_FILE",
        });
      if (handleStats.size > maximumBytes)
        throw Object.assign(new Error(`文件超过字节限制: ${file}`), {
          code: "INPUT_TOO_LARGE",
          size: handleStats.size,
        });

      const pathStats = await this.#fileSystem.lstat(file);
      if (pathStats.isSymbolicLink())
        throw Object.assign(new Error(`拒绝跟随符号链接 ${file}`), {
          code: "SYMLINK_REJECTED",
        });
      if (
        pathStats.dev === undefined ||
        pathStats.ino === undefined ||
        pathStats.dev !== handleStats.dev ||
        pathStats.ino !== handleStats.ino
      )
        throw Object.assign(new Error(`文件路径与已打开句柄不一致: ${file}`), {
          code: "FILE_IDENTITY_CHANGED",
        });

      const chunks: Buffer[] = [];
      let total = 0;
      while (total <= maximumBytes) {
        const length = Math.min(READ_CHUNK_BYTES, maximumBytes + 1 - total);
        const buffer = Buffer.allocUnsafe(length);
        const { bytesRead } = await handle.read(buffer, 0, length, total);
        if (bytesRead === 0) break;
        total += bytesRead;
        if (total > maximumBytes)
          throw Object.assign(new Error(`文件读取时增长并超过限制: ${file}`), {
            code: "INPUT_TOO_LARGE",
            size: total,
          });
        chunks.push(buffer.subarray(0, bytesRead));
      }
      content = Buffer.concat(chunks, total).toString("utf8");
    } catch (error) {
      readFailure =
        error instanceof PersistenceError
          ? error
          : this.#failure(action, error);
    }
    let closeFailure: unknown;
    try {
      await handle.close();
    } catch (error) {
      closeFailure = this.#failure("关闭读取句柄", error);
    }
    if (readFailure !== undefined && closeFailure !== undefined)
      throw this.#failure(
        `${action}并关闭读取句柄`,
        new AggregateError([readFailure, closeFailure], "读取和关闭句柄均失败"),
      );
    if (readFailure !== undefined) throw readFailure;
    if (closeFailure !== undefined) throw closeFailure;
    return content ?? "";
  }

  #parse(content: string): z.output<S> {
    try {
      let input: unknown = JSON.parse(content);
      const direct = this.#schema.safeParse(input);
      if (direct.success) return direct.data;

      const visited = new Set<number>();
      const initialVersion =
        input !== null &&
        typeof input === "object" &&
        !Array.isArray(input) &&
        Number.isInteger((input as Record<string, unknown>).schemaVersion)
          ? ((input as Record<string, unknown>).schemaVersion as number)
          : "未知";
      let latestVersion: number | "未知" = initialVersion;
      let latestError = direct.error;
      while (
        input !== null &&
        typeof input === "object" &&
        !Array.isArray(input)
      ) {
        const version = (input as Record<string, unknown>).schemaVersion;
        if (!Number.isInteger(version) || visited.has(version as number)) break;
        const migration = this.#migrations[version as number];
        if (!migration) break;
        visited.add(version as number);
        input = migration(input as Record<string, unknown>);
        const migratedVersion =
          input !== null && typeof input === "object" && !Array.isArray(input)
            ? (input as Record<string, unknown>).schemaVersion
            : undefined;
        latestVersion = Number.isInteger(migratedVersion)
          ? (migratedVersion as number)
          : "未知";
        const result = this.#schema.safeParse(input);
        if (result.success) return result.data;
        latestError = result.error;
      }
      if (visited.size > 0)
        throw new PersistenceError(
          `无法迁移配置文件 ${this.#target}：从版本 ${initialVersion} 到版本 ${latestVersion} 后仍未通过校验。原文件已保留。`,
          { cause: latestError },
        );
      throw latestError;
    } catch (error) {
      if (error instanceof PersistenceError) throw error;
      throw this.#failure("解析或校验", error);
    }
  }

  async #atomicWrite(target: string, content: string, signal?: AbortSignal): Promise<void> {
    throwIfAborted(signal);
    await this.#assertWriteTarget(target);
    let temporary: string | undefined;
    let handle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      for (let attempt = 0; attempt < TEMP_OPEN_ATTEMPTS; attempt += 1) {
        const token = this.#temporaryTokenFactory();
        if (!/^[A-Za-z0-9-]+$/u.test(token))
          throw new TypeError(
            "临时文件 token 只能包含 ASCII 字母、数字和连字符",
          );
        const candidate = `${target}.${process.pid}.${token}.tmp`;
        try {
          handle = await this.#fileSystem.open(candidate, "wx");
          temporary = candidate;
          break;
        } catch (error) {
          if (isNodeError(error) && error.code === "EEXIST") continue;
          throw error;
        }
      }
      if (!handle || !temporary)
        throw Object.assign(new Error("无法分配唯一临时文件"), {
          code: "EEXIST",
        });
      await handle.writeFile(content, "utf8");
      await handle.sync();
      const completedHandle = handle;
      handle = undefined;
      await completedHandle.close();
      throwIfAborted(signal);
      await this.#beforeRename?.(temporary, target);
      throwIfAborted(signal);
      await this.#assertWriteTarget(target);
      throwIfAborted(signal);
      await this.#fileSystem.rename(temporary, target);
      temporary = undefined;
      await this.#syncParentDirectory();
    } catch (error) {
      const cleanupFailures: unknown[] = [];
      if (handle)
        try {
          await handle.close();
        } catch (cleanupFailure) {
          cleanupFailures.push(cleanupFailure);
        }
      if (temporary)
        try {
          await this.#fileSystem.rm(temporary, { force: true });
        } catch (cleanupFailure) {
          cleanupFailures.push(cleanupFailure);
        }
      if (cleanupFailures.length === 0 && signal?.aborted) throwIfAborted(signal);
      throw this.#failure(
        "原子写入",
        cleanupFailures.length === 0
          ? error
          : new AggregateError(
              [error, ...cleanupFailures],
              "原子写入和临时资源清理均失败",
            ),
      );
    }
  }

  async #assertWriteTarget(target: string): Promise<void> {
    try {
      const stats = await this.#fileSystem.lstat(target);
      if (stats.isSymbolicLink())
        throw Object.assign(new Error(`拒绝替换符号链接 ${target}`), {
          code: "SYMLINK_REJECTED",
        });
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") return;
      if (error instanceof PersistenceError) throw error;
      throw this.#failure("检查写入目标", error);
    }
  }

  async #syncParentDirectory(): Promise<void> {
    if (this.#platform === "win32") return;
    if (this.#parentDirectorySync) {
      await this.#parentDirectorySync();
      return;
    }
    let directory: Awaited<ReturnType<typeof open>> | undefined;
    try {
      directory = await this.#fileSystem.open(this.#dataRoot, "r");
      await directory.sync();
    } catch (error) {
      const unsupported =
        isNodeError(error) &&
        ["EINVAL", "EISDIR", "ENOTSUP", "EBADF"].includes(error.code ?? "");
      if (!unsupported) throw error;
    } finally {
      await directory?.close().catch(() => undefined);
    }
  }

  #failure(action: string, cause: unknown): PersistenceError {
    return new PersistenceError(
      `无法${action}配置文件 ${this.#target}。请检查文件内容和磁盘状态，必要时从备份 ${this.#target}.bak 恢复；原文件已保留。`,
      { cause },
    );
  }
}

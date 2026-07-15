import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, rename, rm } from "node:fs/promises";
import path from "node:path";

import type { z } from "zod";

export class PersistenceError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "PersistenceError";
  }
}

export const MAX_REPOSITORY_BYTES = 5 * 1024 * 1024;
const TEMP_OPEN_ATTEMPTS = 8;
const DEFAULT_LOCK_TIMEOUT_MS = 10_000;
const DEFAULT_LOCK_POLL_MS = 25;
const DEFAULT_STALE_LOCK_MS = 30_000;
const MAX_LOCK_BYTES = 64 * 1024;
const READ_CHUNK_BYTES = 64 * 1024;

interface FileStats {
  readonly dev?: number | bigint;
  readonly ino?: number | bigint;
  readonly size: number;
  readonly mtimeMs?: number;
  isFile?(): boolean;
  isSymbolicLink(): boolean;
}

interface LockOwner {
  readonly lock: string;
  readonly token: string;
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

export interface JsonRepositoryOptions<S extends z.ZodType> {
  dataRoot: string;
  fileName: string;
  schema: S;
  migrations?: Record<number, (input: Record<string, unknown>) => unknown>;
  hooks?: {
    beforeRename?: (temporary: string, target: string) => void | Promise<void>;
    lockContended?: (lock: string) => void | Promise<void>;
  };
  platform?: NodeJS.Platform;
  parentDirectorySync?: () => Promise<void>;
  temporaryTokenFactory?: () => string;
  lockTokenFactory?: () => string;
  lockTimeoutMs?: number;
  lockPollMs?: number;
  staleLockMs?: number;
  fileSystem?: Partial<RepositoryFileSystem>;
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
  readonly #lockContended?: (lock: string) => void | Promise<void>;
  readonly #platform: NodeJS.Platform;
  readonly #parentDirectorySync?: () => Promise<void>;
  readonly #temporaryTokenFactory: () => string;
  readonly #lockTokenFactory: () => string;
  readonly #lockTimeoutMs: number;
  readonly #lockPollMs: number;
  readonly #staleLockMs: number;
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
    this.#lockContended = options.hooks?.lockContended;
    this.#platform = options.platform ?? process.platform;
    this.#parentDirectorySync = options.parentDirectorySync;
    this.#temporaryTokenFactory = options.temporaryTokenFactory ?? randomUUID;
    this.#lockTokenFactory = options.lockTokenFactory ?? randomUUID;
    this.#lockTimeoutMs = options.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
    this.#lockPollMs = options.lockPollMs ?? DEFAULT_LOCK_POLL_MS;
    this.#staleLockMs = options.staleLockMs ?? DEFAULT_STALE_LOCK_MS;
    for (const [name, value] of [
      ["lockTimeoutMs", this.#lockTimeoutMs],
      ["lockPollMs", this.#lockPollMs],
      ["staleLockMs", this.#staleLockMs],
    ] as const)
      if (!Number.isFinite(value) || value < 0)
        throw new TypeError(`${name} 必须是非负有限数`);
    this.#fileSystem = { ...defaultFileSystem, ...options.fileSystem };
  }

  async load(): Promise<z.output<S> | null> {
    const content = await this.#readExisting(this.#target, "读取");
    if (content === null) return null;
    return this.#parse(content);
  }

  save(value: z.input<S>): Promise<void> {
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
    } catch (error) {
      return Promise.reject(this.#failure("序列化待保存数据", error));
    }
    return enqueueTarget(normalizeTargetKey(this.#target, this.#platform), () =>
      this.#saveNow(serialized),
    );
  }

  async #saveNow(serialized: string): Promise<void> {
    try {
      await this.#fileSystem.mkdir(this.#dataRoot, { recursive: true });
    } catch (error) {
      throw this.#failure("创建数据目录", error);
    }

    const owner = await this.#acquireTransactionLock();
    try {
      await this.#saveTransaction(serialized);
    } finally {
      await this.#releaseTransactionLock(owner);
    }
  }

  async #saveTransaction(serialized: string): Promise<void> {
    const backup = `${this.#target}.bak`;
    await this.#assertWriteTarget(backup);
    const previous = await this.#readExisting(this.#target, "读取当前版本");
    if (previous !== null) {
      this.#parse(previous);
      await this.#atomicWrite(backup, previous);
    }
    await this.#atomicWrite(this.#target, serialized);
  }

  async #acquireTransactionLock(): Promise<LockOwner> {
    const lock = `${this.#target}.lock`;
    const token = this.#safeLockToken(this.#lockTokenFactory());
    const deadline = Date.now() + this.#lockTimeoutMs;
    let notified = false;
    for (;;) {
      let stats: FileStats | null = null;
      try {
        stats = await this.#fileSystem.lstat(lock);
      } catch (error) {
        if (!(isNodeError(error) && error.code === "ENOENT"))
          throw this.#failure("检查跨进程锁", error);
      }
      if (stats) {
        if (stats.isSymbolicLink())
          throw this.#failure(
            "检查跨进程锁",
            Object.assign(new Error(`拒绝跟随锁符号链接 ${lock}`), {
              code: "SYMLINK_REJECTED",
            }),
          );
        if (
          stats.mtimeMs !== undefined &&
          Date.now() - stats.mtimeMs > this.#staleLockMs &&
          !(await this.#lockOwnerIsAlive(lock))
        ) {
          await this.#recoverStaleLock(lock);
          continue;
        }
        if (!notified) {
          try {
            await this.#lockContended?.(lock);
          } catch (error) {
            throw this.#failure("报告跨进程锁竞争", error);
          }
          notified = true;
        }
        if (Date.now() >= deadline)
          throw this.#failure(
            "获取跨进程锁",
            Object.assign(new Error(`等待锁超时 ${lock}`), {
              code: "LOCK_TIMEOUT",
              lock,
            }),
          );
        await new Promise<void>((resolve) =>
          setTimeout(resolve, this.#lockPollMs),
        );
        continue;
      }

      let handle: Awaited<ReturnType<typeof open>> | undefined;
      try {
        handle = await this.#fileSystem.open(lock, "wx");
      } catch (error) {
        if (isNodeError(error) && error.code === "EEXIST") continue;
        throw this.#failure("创建跨进程锁", error);
      }
      try {
        await handle.writeFile(
          `${JSON.stringify({ token, pid: process.pid, createdAt: Date.now() })}\n`,
          "utf8",
        );
        await handle.sync();
        await handle.close();
        handle = undefined;
        return { lock, token };
      } catch (error) {
        await handle?.close().catch(() => undefined);
        await this.#fileSystem.rm(lock, { force: true }).catch(() => undefined);
        throw this.#failure("写入跨进程锁", error);
      }
    }
  }

  async #recoverStaleLock(lock: string): Promise<void> {
    const stale = `${lock}.${process.pid}.${this.#safeLockToken(
      this.#lockTokenFactory(),
    )}.stale`;
    try {
      await this.#fileSystem.rename(lock, stale);
    } catch (error) {
      if (isNodeError(error) && ["ENOENT", "EEXIST"].includes(error.code ?? ""))
        return;
      throw this.#failure("接管过期跨进程锁", error);
    }
    try {
      await this.#fileSystem.rm(stale, { force: true });
    } catch (error) {
      throw this.#failure("清理已接管的过期跨进程锁", error);
    }
  }

  async #releaseTransactionLock(owner: LockOwner): Promise<void> {
    const current = await this.#readBoundedFile(
      owner.lock,
      "读取跨进程锁",
      MAX_LOCK_BYTES,
    );
    if (this.#lockToken(current) !== owner.token) return;

    const released = `${owner.lock}.${process.pid}.${this.#safeLockToken(
      this.#lockTokenFactory(),
    )}.release`;
    try {
      await this.#fileSystem.rename(owner.lock, released);
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") return;
      throw this.#failure("释放跨进程锁", error);
    }
    const moved = await this.#readBoundedFile(
      released,
      "复核跨进程锁",
      MAX_LOCK_BYTES,
    );
    if (this.#lockToken(moved) === owner.token) {
      try {
        await this.#fileSystem.rm(released, { force: true });
      } catch (error) {
        throw this.#failure("删除已释放跨进程锁", error);
      }
      return;
    }
    try {
      await this.#fileSystem.rename(released, owner.lock);
    } catch (error) {
      throw this.#failure("恢复非本进程跨进程锁", error);
    }
  }

  #safeLockToken(token: string): string {
    if (!/^[A-Za-z0-9-]+$/u.test(token))
      throw this.#failure(
        "生成跨进程锁 token",
        new TypeError("锁 token 只能包含 ASCII 字母、数字和连字符"),
      );
    return token;
  }

  #lockToken(content: string | null): string | undefined {
    if (content === null) return undefined;
    try {
      const parsed = JSON.parse(content) as { token?: unknown };
      return typeof parsed.token === "string" ? parsed.token : undefined;
    } catch {
      return undefined;
    }
  }

  async #lockOwnerIsAlive(lock: string): Promise<boolean> {
    const content = await this.#readBoundedFile(
      lock,
      "检查跨进程锁所有者",
      MAX_LOCK_BYTES,
    );
    if (content === null) return false;
    try {
      const parsed = JSON.parse(content) as { pid?: unknown };
      if (!Number.isInteger(parsed.pid) || (parsed.pid as number) <= 0)
        return false;
      try {
        process.kill(parsed.pid as number, 0);
        return true;
      } catch (error) {
        return !(isNodeError(error) && error.code === "ESRCH");
      }
    } catch {
      return false;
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
      return Buffer.concat(chunks, total).toString("utf8");
    } catch (error) {
      if (error instanceof PersistenceError) throw error;
      throw this.#failure(action, error);
    } finally {
      await handle
        .close()
        .catch((error) => Promise.reject(this.#failure("关闭读取句柄", error)));
    }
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

  async #atomicWrite(target: string, content: string): Promise<void> {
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
      await handle.close();
      handle = undefined;
      await this.#beforeRename?.(temporary, target);
      await this.#assertWriteTarget(target);
      await this.#fileSystem.rename(temporary, target);
      temporary = undefined;
      await this.#syncParentDirectory();
    } catch (error) {
      if (handle) await handle.close().catch(() => undefined);
      if (temporary)
        await this.#fileSystem
          .rm(temporary, { force: true })
          .catch(() => undefined);
      throw this.#failure("原子写入", error);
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

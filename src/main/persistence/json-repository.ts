import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, rename, rm } from "node:fs/promises";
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

interface FileStats {
  readonly size: number;
  isSymbolicLink(): boolean;
}

interface RepositoryFileSystem {
  mkdir(directory: string, options: { recursive: true }): Promise<unknown>;
  lstat(file: string): Promise<FileStats>;
  readFile(file: string): Promise<string>;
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
  readFile: (file) => readFile(file, "utf8"),
  open,
  rename,
  rm,
};

const targetQueues = new Map<string, Promise<void>>();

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
  };
  platform?: NodeJS.Platform;
  parentDirectorySync?: () => Promise<void>;
  temporaryTokenFactory?: () => string;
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
  readonly #platform: NodeJS.Platform;
  readonly #parentDirectorySync?: () => Promise<void>;
  readonly #temporaryTokenFactory: () => string;
  readonly #fileSystem: RepositoryFileSystem;

  constructor(options: JsonRepositoryOptions<S>) {
    if (!path.isAbsolute(options.dataRoot))
      throw new TypeError("dataRoot 必须是绝对路径");
    const trimmedName = options.fileName.replace(/[. ]+$/u, "");
    const reservedStem = trimmedName.split(".")[0]?.toUpperCase();
    const reserved = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/.test(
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
    return enqueueTarget(this.#target, () => this.#saveNow(serialized));
  }

  async #saveNow(serialized: string): Promise<void> {
    try {
      await this.#fileSystem.mkdir(this.#dataRoot, { recursive: true });
    } catch (error) {
      throw this.#failure("创建数据目录", error);
    }

    const backup = `${this.#target}.bak`;
    await this.#assertWriteTarget(backup);
    const previous = await this.#readExisting(this.#target, "读取当前版本");
    if (previous !== null) {
      this.#parse(previous);
      await this.#atomicWrite(backup, previous);
    }
    await this.#atomicWrite(this.#target, serialized);
  }

  async #readExisting(file: string, action: string): Promise<string | null> {
    let stats: FileStats;
    try {
      stats = await this.#fileSystem.lstat(file);
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") return null;
      throw this.#failure(`${action}前检查`, error);
    }
    if (stats.isSymbolicLink())
      throw this.#failure(
        `${action}前检查`,
        Object.assign(new Error(`拒绝跟随符号链接 ${file}`), {
          code: "SYMLINK_REJECTED",
        }),
      );
    if (stats.size > MAX_REPOSITORY_BYTES)
      throw this.#failure(
        `${action}前检查`,
        Object.assign(new Error(`文件超过 5 MiB 限制: ${file}`), {
          code: "INPUT_TOO_LARGE",
          size: stats.size,
        }),
      );
    try {
      return await this.#fileSystem.readFile(file);
    } catch (error) {
      throw this.#failure(action, error);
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

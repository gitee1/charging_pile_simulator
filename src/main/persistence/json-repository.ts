import { open, mkdir, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";

import type { z } from "zod";

export class PersistenceError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "PersistenceError";
  }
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
  #saveQueue: Promise<void> = Promise.resolve();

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
      options.fileName.includes("\\")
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
  }

  async load(): Promise<z.output<S> | null> {
    let content: string;
    try {
      content = await readFile(this.#target, "utf8");
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") return null;
      throw this.#failure("读取", error);
    }
    return this.#parse(content);
  }

  async save(value: z.input<S>): Promise<void> {
    const operation = this.#saveQueue.then(() => this.#saveNow(value));
    this.#saveQueue = operation.catch(() => undefined);
    return operation;
  }

  async #saveNow(value: z.input<S>): Promise<void> {
    let parsed: z.output<S>;
    try {
      parsed = this.#schema.parse(value);
    } catch (error) {
      throw this.#failure("校验待保存数据", error);
    }
    await mkdir(this.#dataRoot, { recursive: true });

    let previous: string | null = null;
    try {
      previous = await readFile(this.#target, "utf8");
    } catch (error) {
      if (!(isNodeError(error) && error.code === "ENOENT"))
        throw this.#failure("读取当前版本", error);
    }
    if (previous !== null) {
      this.#parse(previous);
      await this.#atomicWrite(`${this.#target}.bak`, previous);
    }
    await this.#atomicWrite(
      this.#target,
      `${JSON.stringify(parsed, null, 2)}\n`,
    );
  }

  #parse(content: string): z.output<S> {
    try {
      let input: unknown = JSON.parse(content);
      const direct = this.#schema.safeParse(input);
      if (direct.success) return direct.data;

      const visited = new Set<number>();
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
        const result = this.#schema.safeParse(input);
        if (result.success) return result.data;
      }
      throw direct.error;
    } catch (error) {
      if (error instanceof PersistenceError) throw error;
      throw this.#failure("解析或校验", error);
    }
  }

  async #atomicWrite(target: string, content: string): Promise<void> {
    const temporary = `${target}.tmp`;
    let handle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      handle = await open(temporary, "w");
      await handle.writeFile(content, "utf8");
      await handle.sync();
      await handle.close();
      handle = undefined;
      await this.#beforeRename?.(temporary, target);
      await rename(temporary, target);
      await this.#syncParentDirectory();
    } catch (error) {
      if (handle) await handle.close().catch(() => undefined);
      await rm(temporary, { force: true }).catch(() => undefined);
      throw this.#failure("原子写入", error);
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
      directory = await open(this.#dataRoot, "r");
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

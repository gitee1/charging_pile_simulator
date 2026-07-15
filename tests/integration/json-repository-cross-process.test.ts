import { spawn } from "node:child_process";
import {
  access,
  mkdtemp,
  readFile,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { JsonRepository } from "../../src/main/persistence/json-repository";

const roots: string[] = [];
const fixture = path.resolve("tests/fixtures/json-repository-writer.ts");

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "ykc-cross-process-"));
  roots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

function startWriter(args: string[]) {
  const child = spawn(
    process.execPath,
    ["--experimental-strip-types", fixture, ...args],
    { cwd: process.cwd(), stdio: ["ignore", "ignore", "pipe"] },
  );
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  const completion = new Promise<number>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => resolve(code ?? -1));
  });
  return { child, completion, stderr: () => stderr };
}

async function waitForFile(file: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    try {
      await access(file);
      return;
    } catch {
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
    }
  }
  throw new Error(`timed out waiting for marker ${file}`);
}

describe("JsonRepository cross-process transaction lock", () => {
  it("serializes current-read, backup, and target replacement across processes", async () => {
    const root = await temporaryRoot();
    const schema = z.object({ schemaVersion: z.literal(1), value: z.string() });
    await new JsonRepository({
      dataRoot: root,
      fileName: "config.json",
      schema,
    }).save({ schemaVersion: 1, value: "seed" });
    const firstMarker = path.join(root, "first-before-rename");
    const firstRelease = path.join(root, "release-first");
    const secondWaiting = path.join(root, "second-lock-wait");
    const first = startWriter([
      root,
      "first",
      firstMarker,
      firstRelease,
      "-",
      "normal",
    ]);
    let second: ReturnType<typeof startWriter> | undefined;
    try {
      await waitForFile(firstMarker);
      second = startWriter([root, "second", "-", "-", secondWaiting, "normal"]);
      const outcome = await Promise.race([
        waitForFile(secondWaiting).then(() => "waiting" as const),
        second.completion.then(() => "exited" as const),
      ]);
      expect(outcome).toBe("waiting");
      await writeFile(firstRelease, "release");
      expect(await first.completion).toBe(0);
      expect(await second.completion).toBe(0);
      expect(
        JSON.parse(await readFile(path.join(root, "config.json"), "utf8")),
      ).toEqual({ schemaVersion: 1, value: "second" });
      expect(
        JSON.parse(await readFile(path.join(root, "config.json.bak"), "utf8")),
      ).toEqual({ schemaVersion: 1, value: "first" });
    } finally {
      await writeFile(firstRelease, "release").catch(() => undefined);
      first.child.kill();
      second?.child.kill();
    }
  });

  it("recovers a stale lock left by a crashed writer", async () => {
    const root = await temporaryRoot();
    const crashMarker = path.join(root, "crash-before-rename");
    const crashed = startWriter([
      root,
      "crashed",
      crashMarker,
      "-",
      "-",
      "crash",
    ]);
    await waitForFile(crashMarker);
    expect(await crashed.completion).toBe(17);
    const lock = path.join(root, "config.json.lock");
    const old = new Date(Date.now() - 60_000);
    await utimes(lock, old, old);
    const recovered = startWriter([root, "recovered", "-", "-", "-", "normal"]);
    expect(await recovered.completion).toBe(0);
    expect(
      JSON.parse(await readFile(path.join(root, "config.json"), "utf8")),
    ).toEqual({ schemaVersion: 1, value: "recovered" });
    await expect(access(lock)).rejects.toMatchObject({ code: "ENOENT" });
  });
});

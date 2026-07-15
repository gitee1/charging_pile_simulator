import { spawn } from "node:child_process";
import {
  access,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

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

describe("JsonRepository proper-lockfile transaction lock", () => {
  it("waits through a fresh crash, recovers in one save call, and cleans only old owned temps", async () => {
    const root = await temporaryRoot();
    const target = path.join(root, "config.json");
    const lock = `${target}.lock`;
    const crashMarker = path.join(root, "crash-before-rename");
    const legacy = `${target}.tmp`;
    const young = `${target}.999.young.tmp`;
    const unknown = `${target}.unknown`;
    const linked = `${target}.888.linked.tmp`;
    const linkedTarget = path.join(root, "linked-target");
    await Promise.all([
      writeFile(legacy, "legacy-evidence"),
      writeFile(young, "young-unrelated"),
      writeFile(unknown, "unknown-unrelated"),
      mkdir(linkedTarget),
    ]);
    await symlink(linkedTarget, linked, "junction");
    const old = new Date(Date.now() - 60_000);
    const future = new Date(Date.now() + 60_000);
    await Promise.all([
      utimes(legacy, old, old),
      utimes(young, future, future),
    ]);

    const crashed = startWriter([
      root,
      "crashed",
      crashMarker,
      "-",
      "crash",
      "-",
      "-",
    ]);
    await waitForFile(crashMarker);
    const crashMarkerObservedAt = Date.now();
    const orphan = await readFile(crashMarker, "utf8");
    expect(await crashed.completion).not.toBe(0);
    const crashedExitedAt = Date.now();
    expect(await readFile(orphan, "utf8")).toContain('"crashed"');

    const lockBeforeRefresh = await lstat(lock);
    const refreshRequestedAt = Date.now();
    const freshTime = new Date(refreshRequestedAt);
    await utimes(lock, freshTime, freshTime);
    const lockAfterRefresh = await lstat(lock);

    const startedAt = Date.now();
    expect(
      Math.abs(startedAt - lockAfterRefresh.mtimeMs),
      JSON.stringify({
        crashMarkerObservedAt,
        crashedExitedAt,
        lockBeforeRefreshMtime: lockBeforeRefresh.mtimeMs,
        refreshRequestedAt,
        lockAfterRefreshMtime: lockAfterRefresh.mtimeMs,
        startedAt,
      }),
    ).toBeLessThan(1_000);
    const recovered = startWriter([
      root,
      "recovered",
      "-",
      "-",
      "normal",
      "-",
      "-",
    ]);
    expect(await recovered.completion).toBe(0);
    const elapsed = Date.now() - startedAt;
    expect(elapsed).toBeGreaterThanOrEqual(4_500);
    expect(elapsed).toBeLessThan(15_000);
    expect(JSON.parse(await readFile(target, "utf8"))).toEqual({
      schemaVersion: 1,
      value: "recovered",
    });
    await expect(access(orphan)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(legacy, "utf8")).toBe("legacy-evidence");
    expect(await readFile(young, "utf8")).toBe("young-unrelated");
    expect(await readFile(unknown, "utf8")).toBe("unknown-unrelated");
    expect((await lstat(linked)).isSymbolicLink()).toBe(true);
    await expect(access(lock)).rejects.toMatchObject({
      code: "ENOENT",
    });
  }, 20_000);

  it("serializes two simultaneous stale-lock recoverers without losing a value", async () => {
    for (let round = 0; round < 3; round += 1) {
      const root = path.join(await temporaryRoot(), `round-${round}`);
      await mkdir(root);
      const target = path.join(root, "config.json");
      const lock = `${target}.lock`;
      await mkdir(lock);
      const old = new Date(Date.now() - 60_000);
      await utimes(lock, old, old);
      const release = path.join(root, "start-release");
      const firstReady = path.join(root, "first-ready");
      const secondReady = path.join(root, "second-ready");
      const firstObservation = path.join(root, "first-observation");
      const secondObservation = path.join(root, "second-observation");
      const firstValue = `first-${round}`;
      const secondValue = `second-${round}`;
      const first = startWriter([
        root,
        firstValue,
        firstObservation,
        "-",
        "normal",
        firstReady,
        release,
      ]);
      const second = startWriter([
        root,
        secondValue,
        secondObservation,
        "-",
        "normal",
        secondReady,
        release,
      ]);
      await Promise.all([waitForFile(firstReady), waitForFile(secondReady)]);
      await writeFile(release, "start");
      const [firstExit, secondExit] = await Promise.all([
        first.completion,
        second.completion,
      ]);
      expect(firstExit, first.stderr()).toBe(0);
      expect(secondExit, second.stderr()).toBe(0);
      const observations = await Promise.all(
        [firstObservation, secondObservation].map(async (file) =>
          JSON.parse(await readFile(file, "utf8")),
        ),
      );
      expect(observations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ targetValue: null }),
          expect.objectContaining({ targetValue: expect.any(String) }),
        ]),
      );
      const current = JSON.parse(await readFile(target, "utf8")).value;
      const backup = JSON.parse(await readFile(`${target}.bak`, "utf8")).value;
      expect(new Set([current, backup])).toEqual(
        new Set([firstValue, secondValue]),
      );
      await expect(access(lock)).rejects.toMatchObject({ code: "ENOENT" });
    }
  }, 20_000);
});

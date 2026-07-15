import { access, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

import { JsonRepository } from "../../src/main/persistence/json-repository.ts";

const [
  root,
  value,
  beforeRenameMarker,
  releaseMarker,
  mode,
  startReadyMarker,
  startReleaseMarker,
] = process.argv.slice(2);

if (!root || !value) throw new Error("writer requires root and value");

async function waitForFile(file: string): Promise<void> {
  for (;;) {
    try {
      await access(file);
      return;
    } catch {
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
    }
  }
}

const target = path.join(root, "config.json");
const schema = z.object({ schemaVersion: z.literal(1), value: z.string() });
if (startReadyMarker && startReadyMarker !== "-")
  await writeFile(startReadyMarker, value);
if (startReleaseMarker && startReleaseMarker !== "-")
  await waitForFile(startReleaseMarker);
const repository = new JsonRepository({
  dataRoot: root,
  fileName: "config.json",
  schema,
  hooks: {
    beforeRename: async (temporary, destination) => {
      if (destination !== target) return;
      if (beforeRenameMarker && beforeRenameMarker !== "-") {
        if (mode === "crash") {
          await writeFile(beforeRenameMarker, temporary);
        } else {
          let targetValue: string | null = null;
          try {
            targetValue = JSON.parse(await readFile(target, "utf8")).value;
          } catch (error) {
            if (!(
              error !== null &&
              typeof error === "object" &&
              "code" in error &&
              error.code === "ENOENT"
            ))
              throw error;
          }
          await writeFile(
            beforeRenameMarker,
            JSON.stringify({ writer: value, targetValue }),
          );
        }
      }
      if (mode === "crash") process.kill(process.pid, "SIGKILL");
      if (releaseMarker && releaseMarker !== "-")
        await waitForFile(releaseMarker);
    },
  },
});

await repository.save({ schemaVersion: 1, value });

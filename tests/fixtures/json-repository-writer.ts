import { access, writeFile } from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

import { JsonRepository } from "../../src/main/persistence/json-repository.ts";

const [root, value, beforeRenameMarker, releaseMarker, lockWaitMarker, mode] =
  process.argv.slice(2);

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
const repository = new JsonRepository({
  dataRoot: root,
  fileName: "config.json",
  schema,
  hooks: {
    beforeRename: async (_temporary, destination) => {
      if (destination !== target) return;
      if (beforeRenameMarker && beforeRenameMarker !== "-")
        await writeFile(beforeRenameMarker, value);
      if (mode === "crash") process.exit(17);
      if (releaseMarker && releaseMarker !== "-")
        await waitForFile(releaseMarker);
    },
    lockContended:
      lockWaitMarker && lockWaitMarker !== "-"
        ? async () => writeFile(lockWaitMarker, value)
        : undefined,
  },
});

await repository.save({ schemaVersion: 1, value });

// Builds the compendium packs (LevelDB) from the JSON sources in packs-src/.
// Usage: npm install --no-save @foundryvtt/foundryvtt-cli && node tools/build-packs.mjs
import { compilePack } from "@foundryvtt/foundryvtt-cli";
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

for (const name of readdirSync("packs-src")) {
  const dest = join("packs", name);
  rmSync(dest, { recursive: true, force: true });
  await compilePack(join("packs-src", name), dest, { log: true });
}

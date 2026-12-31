// Reads the built mod for the tests of its files.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

export const BUILT_MOD = path.join(import.meta.dirname, "../../dist/squirrel_madness");
assert.ok(
  fs.existsSync(BUILT_MOD),
  "There is no built mod. Run `pnpm run test:node`, or `pnpm run build` before a single test file.",
);

export const readBuilt = (file: string): string => fs.readFileSync(path.join(BUILT_MOD, file), "utf8");

// Returns the names of all prototypes of the type in the file. They can be in one line, or each field in its own.
export function findNames(file: string, type: string): string[] {
  const code = readBuilt(file);
  const names = [...code.matchAll(new RegExp(`\\btype = "${type}",\\s*name = "([^"]+)"`, "g"))].map(
    (match) => match[1]!,
  );
  assert.ok(names.length > 0, `No ${type} found in ${file}`);
  // Otherwise a prototype that is written in another way would be missing silently.
  assert.equal(
    names.length,
    code.split(`"${type}"`).length - 1,
    `A ${type} in ${file} does not have its name directly after its type`,
  );
  return names;
}

// Reads the built mod for the tests of its files. The source of a file can be Lua or TypeScript, but the built mod always has Lua.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const BUILT_MOD = path.join(__dirname, "../../dist/squirrel_madness");
assert.ok(fs.existsSync(BUILT_MOD), "There is no built mod. Run `pnpm run test:node`, or `pnpm run build` before a single test file.");

const readBuilt = (file) => fs.readFileSync(path.join(BUILT_MOD, file), "utf8");

// Returns the names of all prototypes of the type in the file. They can be in one line, or each field in its own.
function findNames(file, type) {
  const code = readBuilt(file);
  const names = [...code.matchAll(new RegExp(`\\btype = "${type}",\\s*name = "([^"]+)"`, "g"))].map((match) => match[1]);
  assert.ok(names.length > 0, `No ${type} found in ${file}`);
  // Otherwise a prototype that is written in another way would be missing silently.
  assert.equal(names.length, code.split(`"${type}"`).length - 1, `A ${type} in ${file} does not have its name directly after its type`);
  return names;
}

module.exports = { BUILT_MOD, findNames, readBuilt };

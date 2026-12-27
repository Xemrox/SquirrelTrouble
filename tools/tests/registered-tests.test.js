const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const MOD = path.join(__dirname, "../../squirrel_madness");

// FactorioTest runs only what scripts/tests.lua requires. It cannot report a file that it does not know.
test("scripts/tests.lua requires every test file", () => {
  const source = fs.readFileSync(path.join(MOD, "scripts/tests.lua"), "utf8");
  const required = new Set([...source.matchAll(/^require\("(tests\.[\w.]+)"\)/gm)].map(([, name]) => name));
  const files = fs
    .readdirSync(path.join(MOD, "tests"), { recursive: true })
    .filter((name) => name.endsWith("_test.lua"))
    .map((name) => `tests.${name.slice(0, -".lua".length).replace(/[\\/]/g, ".")}`);

  assert.ok(files.length > 0);
  assert.deepEqual(files.filter((name) => !required.has(name)), []);
});

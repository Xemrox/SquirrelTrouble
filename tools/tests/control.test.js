// The runtime tests always run with FactorioTest, so they cannot see what a game without it loads.
const test = require("node:test");
const assert = require("node:assert/strict");
const luaparse = require("luaparse");
const { readBuilt } = require("./built-mod.js");

// Returns each require of a file of another mod, with the condition of the `if` around it.
function findForeignRequires(code) {
  const found = [];
  const textOf = (node) => code.slice(...node.range);
  function visit(node, condition) {
    if (node.type === "CallExpression" && node.base.name === "require" && /^["']__/.test(textOf(node.arguments[0]))) {
      found.push({ module: textOf(node.arguments[0]).slice(1, -1), condition });
    }
    const inner = node.type === "IfClause" ? textOf(node.condition) : condition;
    for (const child of Object.values(node)) if (child && typeof child === "object") visit(child, inner);
  }
  visit(luaparse.parse(code, { luaVersion: "5.2", ranges: true, comments: false }));
  return found;
}

test("control.lua loads FactorioTest only in a game that has this mod", () => {
  assert.deepEqual(findForeignRequires(readBuilt("control.lua")), [
    { module: "__factorio-test__/init", condition: 'script.active_mods["factorio-test"] ~= nil' },
  ]);
});

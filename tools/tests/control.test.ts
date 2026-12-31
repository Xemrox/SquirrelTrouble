// The runtime tests always run with FactorioTest, so they cannot see what a game without it loads.
import test from "node:test";
import assert from "node:assert/strict";
import luaparse, { type Node } from "luaparse";
import { readBuilt } from "./built-mod.ts";

// The types of luaparse leave out this field. With the option `ranges`, each node has it.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion
const rangeOf = (node: Node) => (node as Node & { range: [start: number, end: number] }).range;
const isNode = (value: object): value is Node => "type" in value;

interface ForeignRequire {
  module: string;
  condition: string | undefined;
}

// Returns each require of a file of another mod, with the condition of the `if` around it.
function findForeignRequires(code: string): ForeignRequire[] {
  const found: ForeignRequire[] = [];
  const textOf = (node: Node) => code.slice(...rangeOf(node));
  // Also visits the lists of nodes.
  function visit(value: object, condition?: string): void {
    let inner = condition;
    if (isNode(value)) {
      if (value.type === "CallExpression" && value.base.type === "Identifier" && value.base.name === "require") {
        const argument = textOf(value.arguments[0]!);
        if (/^["']__/.test(argument)) found.push({ module: argument.slice(1, -1), condition });
      }
      if (value.type === "IfClause") inner = textOf(value.condition);
    }
    const children: unknown[] = Object.values(value);
    for (const child of children) if (typeof child === "object" && child !== null) visit(child, inner);
  }
  visit(luaparse.parse(code, { luaVersion: "5.2", ranges: true, comments: false }));
  return found;
}

test("control.lua loads FactorioTest only in a game that has this mod", () => {
  assert.deepEqual(findForeignRequires(readBuilt("control.lua")), [
    { module: "__factorio-test__/init", condition: 'script.active_mods["factorio-test"] ~= nil' },
  ]);
});

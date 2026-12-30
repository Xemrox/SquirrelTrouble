import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import luaparse from "luaparse";
import { compile } from "../build-mod.ts";

const TSTL = path.join(import.meta.dirname, "../../node_modules/typescript-to-lua/dist/tstl.js");
const TSCONFIG = `{
  "compilerOptions": { "target": "esnext", "strict": true, "sourceMap": true, "rootDir": ".", "types": [] },
  "tstl": { "luaTarget": "5.2", "luaLibImport": "none", "noImplicitSelf": true, "noHeader": true }
}`;
const CODE = `declare function never(this: void): boolean;
export function chain(a: number) {
  return a === 1
    ? "one"
    : a === 2
      ? "two"
      : "many";
}
export function condition(a: number, b: number) {
  if (
    a > 1 &&
    b > 1 &&
    never()
  ) return 1;
  return 2;
}
export function short(a: boolean, b: boolean) {
  return a && b || never();
}
export function nested(a: boolean, b: boolean, c: boolean) {
  while ((a ||
    b) &&
    (c && (b &&
      a))) never();
  const table = { not: !(a &&
    b), or: a && (b ||
    c) };
  const fn = a ||
    (() => 1);
  return [table, fn, a ||
    { x: 1 }, (a ||
      b) === c];
}
`;

const root = fs.mkdtempSync(path.join(os.tmpdir(), "line-printer-"));
after(() => fs.rmSync(root, { recursive: true }));
fs.writeFileSync(path.join(root, "tsconfig.json"), TSCONFIG);
fs.writeFileSync(path.join(root, "a.ts"), CODE);
assert.equal(compile({ source: root, mod: "", output: path.join(root, "ours") }), 0);
assert.equal(spawnSync(process.execPath, [TSTL, "-p", root, "--outDir", path.join(root, "plain")]).status, 0);
const [ours = "", plain = ""] = ["ours", "plain"].map((name) =>
  fs.readFileSync(path.join(root, name, "a.lua"), "utf8"),
);

const parse = (code: string) => luaparse.parse(code, { luaVersion: "5.2", comments: false });

/** Returns the Lua code of a function without the first line and the last one. */
const bodyOf = (name: string) => {
  const [, body = ""] = new RegExp(`function ____exports\\.${name}\\([^\\n]*\\n(.*?)\\nend\\n`, "s").exec(ours) ?? [];
  return body.replaceAll(/^ {4}/gm, "");
};

test("each operand from another TypeScript line starts a Lua line", () => {
  assert.equal(
    bodyOf("condition"),
    `if (a > 1 and
    b > 1 and
    never()
) then
    return 1
end
return 2`,
  );
  assert.equal(
    bodyOf("chain"),
    `return (a == 1 and
    "one" or
    (a == 2 and
    "two" or
    "many")
)`,
  );
});

test("operands in one TypeScript line stay in one Lua line", () => {
  assert.equal(bodyOf("short"), "return a and b or never()");
});

test("the Lua code means the same as without the plugin", () => {
  assert.notEqual(ours, plain);
  assert.deepEqual(parse(ours), parse(plain));
});

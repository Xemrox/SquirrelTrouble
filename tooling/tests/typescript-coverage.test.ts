import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { compile } from "../build-mod.ts";
import { findLuaFunctions } from "../lua-functions.ts";
import { hashCode, measureModule, measureModules, parseLuaCoverage, readModules } from "../typescript-coverage.ts";

const FILE = "src/scripts/known.ts";
// The tests name these lines by their number.
const CODE = `import { log } from "./log";
export const limit = 3;
export function early(a: number) {
  if (a > 1) return a;
  return { x: a, y: a };
}
export function choose(a: boolean, b?: { c: number }) {
  const value = a ? b?.c : undefined;
  return value ?? 7;
}
export function filter(list: number[]) {
  return list.filter((item) => item > 1).length;
}
export function defaults(a: number, b = 5) {
  return a + b;
}
export function loop(max: number) {
  for (let i = 1; i <= max; i++) {
    if (i > 2) return i;
  }
  return undefined;
}
export const several = (a: number) => (b: number) => a + b;
export function outer() {
  const inner = () => {
    log("inner");
  };
  return inner;
}
export function caught() {
  try {
    log("tried");
  } catch {
    return 8;
  }
  return 9;
}
export const lastLine = (a: boolean, b: () => void) =>
  a && b();
export function chain(a: number) {
  return a === 1
    ? "one"
    : a === 2
      ? "two"
      : "many";
}
`;

const root = fs.mkdtempSync(path.join(os.tmpdir(), "typescript-coverage-"));
after(() => fs.rmSync(root, { recursive: true }));
const BUILT = "dist/mod";
const FILES = {
  "src/tsconfig.json": `{
    "compilerOptions": { "target": "esnext", "strict": true, "sourceMap": true, "rootDir": ".", "types": [] },
    "tstl": { "luaTarget": "5.2", "luaLibImport": "require-minimal", "noImplicitSelf": true, "noHeader": true }
  }`,
  "src/scripts/log.ts":
    "declare const print: (this: void, text: string) => void;\nexport const log = (text: string) => print(text);\n",
  "src/scripts/values.ts": "export const one = 1;\n",
  "src/prototypes/data.ts": "export const run = () => 1;\n",
  [FILE]: CODE,
};
for (const [file, content] of Object.entries(FILES)) {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), content);
}
assert.equal(compile({ source: path.join(root, "src"), mod: "", output: path.join(root, BUILT) }, true), 0);
const LUA = fs.readFileSync(path.join(root, BUILT, "scripts/known.lua"), "utf8");
const MAP = fs.readFileSync(path.join(root, BUILT, "scripts/known.lua.map"), "utf8");

interface Run {
  /** Texts in Lua lines that did not run. Each one must be in the code. */
  missed?: string[];
  /** Texts in the first line of functions that did not run. */
  uncalled?: string[];
  /** Texts in Lua lines without an instruction. */
  empty?: string[];
}

/** Measures the known file after a run of everything except the given parts of the Lua code. */
function measure({ missed = [], uncalled = [], empty = [] }: Run = {}) {
  for (const text of [...missed, ...uncalled, ...empty]) assert.ok(LUA.includes(text), `${text} is not in\n${LUA}`);
  const luaLines = LUA.split("\n");
  const has = (texts: string[], line: number) => texts.some((text) => luaLines[line - 1]!.includes(text));
  const hits = new Map(
    luaLines
      .map((_, index): [number, number] => [index + 1, has(missed, index + 1) ? 0 : 3])
      .filter(([line]) => !has(empty, line)),
  );
  const called = findLuaFunctions(LUA)
    .map(({ key }) => key)
    .filter((key) => !has(uncalled, Number.parseInt(key, 10)));
  const { functions, lcov } = measureModule(
    { file: FILE, code: CODE, lua: LUA, map: MAP },
    { hits, called: new Set(called) },
  );
  const { hits: covered = new Map<number, number>() } = parseLuaCoverage(lcov).get(FILE) ?? {};
  return {
    uncovered: [...covered].filter(([, count]) => count === 0).map(([line]) => line),
    lines: [...covered.keys()],
    of: (name: string) => {
      const found = functions.filter((fn) => fn.name === name);
      assert.equal(found.length, 1, name);
      return [found[0]!.hit, found[0]!.lines];
    },
    functions,
  };
}

test("only lines of functions count, and neither imports nor code that TypeScriptToLua adds", () => {
  const { lines, uncovered, of } = measure();
  assert.deepEqual(lines, [4, 5, 8, 9, 12, 14, 15, 18, 19, 21, 23, 25, 26, 28, 31, 32, 34, 36, 39, 41, 42, 43, 44, 45]);
  // The game cannot tell apart the two functions in line 23, see below.
  assert.deepEqual(uncovered, [23]);
  assert.deepEqual(of("early"), [2, 2]);
  assert.deepEqual(of("caught"), [4, 4]);
});

test("an `if` with its `return` in one line is covered only when both ran", () => {
  const { uncovered, of } = measure({ missed: ["        return a"] });
  assert.deepEqual(uncovered, [4, 23]);
  assert.deepEqual(of("early"), [1, 2]);
});

test("a condition in one line is covered only when each part with its own Lua line ran", () => {
  assert.deepEqual(measure({ missed: ["____a_2 = nil"] }).of("choose"), [1, 2]);
});

test("an arrow function that no test calls is not covered, although the code around it in the same line ran", () => {
  const { functions, of, uncovered } = measure({ uncalled: ["function(____, item)"] });
  const arrow = functions.find(({ start, name }) => start === 12 && name === "(anonymous)")!;
  assert.deepEqual([arrow.hit, arrow.lines], [0, 1]);
  assert.deepEqual(of("filter"), [0, 1]);
  assert.deepEqual(uncovered, [12, 23]);
});

test("a default value belongs to the function, also in its first line", () => {
  assert.deepEqual(measure().of("defaults"), [2, 2]);
  assert.deepEqual(measure({ missed: ["b = 5"] }).of("defaults"), [1, 2]);
});

test("operands of a condition over several lines that did not run are not covered", () => {
  const { of, uncovered } = measure({ missed: ["(a == 2 and", '"two" or', '"many"'] });
  assert.deepEqual(uncovered, [23, 43, 44, 45]);
  assert.deepEqual(of("chain"), [2, 5]);
});

test("a loop line is covered only when the step to the next round ran", () => {
  assert.deepEqual(measure({ missed: ["i = i + 1"] }).uncovered, [18, 23]);
});

test("functions in the same Lua line count as not called, because the game cannot tell them apart", () => {
  const { functions } = measure();
  const inLine = functions.filter(({ start }) => start === 23);
  assert.deepEqual(
    inLine.map(({ name, hit, lines, shared }) => [name, hit, lines, shared]),
    [
      ["several", 0, 1, true],
      ["(anonymous)", 0, 1, true],
    ],
  );
  assert.ok(functions.every(({ start, shared }) => shared === (start === 23)));
  const { functions: withoutCalls } = measure({ uncalled: ["several = function"] });
  assert.ok(withoutCalls.every(({ shared }) => !shared));
});

test("the first line of an inner function counts for the outer one, and only the body for the inner one", () => {
  const { of } = measure({ uncalled: ["local function inner"] });
  assert.deepEqual(of("outer"), [2, 2]);
  assert.deepEqual(of("inner"), [0, 1]);
});

test("a function that TypeScriptToLua adds around our code must run too", () => {
  assert.deepEqual(measure({ uncalled: ["local function ____catch"] }).uncovered, [23, 34]);
});

test("the last line counts when it has code", () => {
  assert.deepEqual(measure({ uncalled: ["lastLine = function"] }).of("lastLine"), [0, 1]);
  assert.deepEqual(measure({ missed: ["return a and b()"] }).of("lastLine"), [0, 1]);
});

test("a Lua line without an instruction does not count in a function that ran, but in one that did not", () => {
  assert.deepEqual(measure({ empty: ["    return a + b"] }).of("defaults"), [1, 1]);
  assert.deepEqual(measure({ empty: ["return a + b"], uncalled: ["defaults(a, b)"] }).of("defaults"), [0, 2]);
});

const RECORDED = "SF:squirrel_madness/scripts/log.lua\nFN:7,7-9\nFNDA:1,7-9\nDA:8,2\nDA:9,2\nend_of_record\n";

test("a module that no test loads counts as not covered, and only src/scripts/ counts", () => {
  const key = findLuaFunctions(fs.readFileSync(path.join(root, BUILT, "scripts/log.lua"), "utf8"))[0]!.key;
  const modules = readModules(root, BUILT);
  const { coverage, lcov } = measureModules(modules, RECORDED.replaceAll("7-9", key));
  assert.deepEqual([...new Set(coverage.functions.map(({ file }) => file))], [FILE, "src/scripts/log.ts"]);
  // values.ts has no functions, so no test can run one.
  assert.deepEqual(coverage.unused, [FILE]);
  const known = coverage.functions.filter(({ file }) => file === FILE);
  assert.ok(known.length > 10);
  assert.ok(known.every(({ hit, lines }) => hit === 0 && lines > 0));
  assert.match(lcov, /^SF:src\/scripts\/known\.ts\nDA:4,0\nDA:5,0\n/);
  assert.doesNotMatch(lcov, /values|prototypes/);
});

test("the hashes are those of the measured code, and change with it", () => {
  const { hashes } = measureModules(readModules(root, BUILT), "").coverage;
  assert.deepEqual(hashes, hashCode(root));
  assert.deepEqual(Object.keys(hashes), [FILE, "src/scripts/log.ts", "src/scripts/values.ts"]);
  const [known, ...others] = readModules(root, BUILT);
  const changed = measureModules([{ ...known!, code: CODE.replace("a > 1", "a > 2") }, ...others], "").coverage;
  assert.notEqual(changed.hashes[FILE], hashes[FILE]);
  assert.equal(changed.hashes["src/scripts/log.ts"], hashes["src/scripts/log.ts"]);
});

test("a module without its generated Lua code is an error", () => {
  assert.throws(() => readModules(root, "dist/other"), /ENOENT.*known\.lua/);
});

test("reads the lines and the functions that ran from the report of the game", () => {
  const files = parseLuaCoverage(`${RECORDED}SF:b.lua\nDA:1,0\nend_of_record\n`);
  assert.deepEqual([...files.keys()], ["squirrel_madness/scripts/log.lua", "b.lua"]);
  assert.deepEqual(files.get("squirrel_madness/scripts/log.lua"), {
    hits: new Map([
      [8, 2],
      [9, 2],
    ]),
    called: new Set(["7-9"]),
  });
  assert.deepEqual(files.get("b.lua"), { hits: new Map([[1, 0]]), called: new Set() });
});

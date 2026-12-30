const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { collect, summarize } = require("../../scripts/collect-mutation-metrics.js");

const A = "squirrel_madness/scripts/a.lua";
const B = "squirrel_madness/scripts/b/module.lua";
const COMMIT = "1".repeat(40);
const SURVIVOR = { line: 2, column: 8, code: "if a == nil then", operator: "op", original: "==", replacement: "<=" };

function results(...list) {
  return new Map(list.map(([file, noticed, mutants, commit = COMMIT]) => [
    file,
    { file, commit, score: 0, mutants, noticed, timedOut: 2, survivors: [SURVIVOR] },
  ]));
}

test("the total score counts every change once and is rounded down", () => {
  const metrics = summarize(results([A, 1, 1], [B, 1998, 2499]), [A, B]);
  assert.equal(metrics.sha, COMMIT);
  assert.equal(metrics.noticed, 1999);
  assert.equal(metrics.mutants, 2500);
  assert.equal(metrics.score, 79.9);
  assert.equal(metrics.timedOut, 4);
});

test("the details name the scripts like the details of the functions do", () => {
  const { details } = summarize(results([A, 1, 2], [B, 3, 4]), [A, B]);
  assert.deepEqual(details.map(({ file }) => file), ["a.lua", "b/module.lua"]);
  assert.deepEqual(details[0].survivors, [SURVIVOR]);
});

test("the results of the TypeScript modules do not change the numbers of the Lua scripts", () => {
  const lua = summarize(results([A, 1, 2], [B, 3, 4]), [A, B]);
  assert.deepEqual(summarize(results([A, 1, 2], ["src/scripts/c.ts", 0, 9], [B, 3, 4]), [A, B]), lua);
});

test("a folder can also hold results of TypeScript modules, but of no unknown script", (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "metrics-"));
  t.after(() => fs.rmSync(folder, { recursive: true }));
  const all = results([A, 1, 2], ["src/scripts/c.ts", 0, 9]);
  for (const [file, result] of all) fs.writeFileSync(path.join(folder, `${path.basename(file)}.json`), JSON.stringify(result));
  assert.deepEqual(collect(folder, [A], [A, "src/scripts/c.ts"]), summarize(results([A, 1, 2]), [A]));
  assert.throws(() => collect(folder, [A], [A]), /c\.ts does not belong/);
});

test("a night in which every module is TypeScript gives empty numbers, because no Lua script is left", (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "metrics-"));
  t.after(() => fs.rmSync(folder, { recursive: true }));
  const [result] = results(["src/scripts/util/position.ts", 1, 2]).values();
  fs.writeFileSync(path.join(folder, "position.json"), JSON.stringify(result));
  const { mutants, noticed, details } = collect(folder);
  assert.deepEqual([mutants, noticed, details], [0, 0, []]);
});

test("a night without results for every script is refused", () => {
  assert.throws(() => summarize(results([A, 1, 2]), [A, B, "c.lua"]), /No results for squirrel_madness\/scripts\/b\/module\.lua, c\.lua$/);
});

test("results of different commits are refused", () => {
  assert.throws(() => summarize(results([A, 1, 2], [B, 3, 4, "2".repeat(40)]), [A, B]), /different commits: 1{40}, 2{40}$/);
});

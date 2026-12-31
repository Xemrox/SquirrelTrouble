import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { collect, summarize } from "../collect-mutation-metrics.ts";

const A = "src/scripts/a.ts";
const B = "src/scripts/b/module.ts";
const COMMIT = "1".repeat(40);
const SURVIVOR = {
  line: 2,
  column: 8,
  code: "if (a === undefined) {",
  operator: "op",
  original: "===",
  replacement: "!==",
};

function results(...list: [file: string, noticed: number, mutants: number, commit?: string][]) {
  return new Map(
    list.map(([file, noticed, mutants, commit = COMMIT]) => [
      file,
      { file, commit, score: 0, mutants, noticed, timedOut: 2, survivors: [SURVIVOR] },
    ]),
  );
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
  assert.deepEqual(
    details.map(({ file }) => file),
    ["a.ts", "b/module.ts"],
  );
  assert.deepEqual(details[0]?.survivors, [SURVIVOR]);
});

test("a command without a folder says how to use it", () => {
  assert.throws(() => collect(undefined, [A]), /^Error: Usage: .* <folder with the results>$/);
});

test("a night without results for every script is refused", () => {
  assert.throws(
    () => summarize(results([A, 1, 2]), [A, B, "c.ts"]),
    /No results for src\/scripts\/b\/module\.ts, c\.ts$/,
  );
});

test("results of different commits are refused", () => {
  assert.throws(
    () => summarize(results([A, 1, 2], [B, 3, 4, "2".repeat(40)]), [A, B]),
    /different commits: 1{40}, 2{40}$/,
  );
});

test("the metrics come from all results in the folder, with the date of the commit that they measured", (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "mutation-metrics-"));
  t.after(() => fs.rmSync(folder, { recursive: true }));
  for (const [index, result] of [...results([A, 1, 2], [B, 3, 4]).values()].entries()) {
    fs.writeFileSync(path.join(folder, `${index}.json`), JSON.stringify(result));
  }
  const metrics = collect(folder, [A, B], (sha = "") => ({ sha, date: `date of ${sha}` }));
  assert.deepEqual([metrics.sha, metrics.date, metrics.score], [COMMIT, `date of ${COMMIT}`, 66.6]);
  assert.throws(() => collect(folder, [A, B, "src/scripts/c.ts"]), /No results for src\/scripts\/c\.ts$/);
});

test("the started tool fails without its argument", () => {
  const tool = path.join(import.meta.dirname, "../collect-mutation-metrics.ts");
  const { status, stderr } = spawnSync(process.execPath, [tool], { encoding: "utf8" });
  assert.equal(status, 1);
  assert.match(stderr, /Error: Usage: node tooling\/collect-mutation-metrics\.ts/);
});

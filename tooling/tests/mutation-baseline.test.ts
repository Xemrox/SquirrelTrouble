import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findHarmless, listModScripts, main, updateBaseline, type Entry } from "../mutation-baseline.ts";
import type { Results } from "../mutation-results.ts";

const A = "src/scripts/a.ts";
const B = "src/scripts/b/module.ts";
const TOOL_A = "tooling/a.ts";
const TOOL_B = "tooling/b.ts";
const COMMIT = "1".repeat(40);
const LATER = "2".repeat(40);
const SURVIVOR = { line: 2, column: 8, code: "if a == nil then", operator: "op", original: "==", replacement: "<=" };

function results(file: string, score: number, more?: Partial<Results>) {
  return {
    file,
    commit: COMMIT,
    score,
    mutants: 1000,
    noticed: score * 10,
    timedOut: 0,
    survivors: [SURVIVOR],
    ...more,
  };
}

// `update` stores the results the way `gh run download` does, one folder for each script.
function inFolder(t: TestContext) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "mutation-"));
  t.after(() => fs.rmSync(folder, { recursive: true }));
  const baselineFile = path.join(folder, "baseline.json");
  let runs = 0;
  return {
    baselineFile,
    read: () => JSON.parse<Record<string, Entry>>(fs.readFileSync(baselineFile, "utf8")),
    update: (list: Partial<Results>[], scripts = [A, B], tools: string[] = []) => {
      const run = path.join(folder, `run-${(runs += 1)}`);
      fs.mkdirSync(run);
      list.forEach((result, index) => {
        fs.mkdirSync(path.join(run, `mutation-${index}`));
        fs.writeFileSync(path.join(run, `mutation-${index}`, "script.json"), JSON.stringify(result));
        fs.writeFileSync(path.join(run, `mutation-${index}`, "script.html"), "<html>");
      });
      return updateBaseline(baselineFile, scripts, [run], tools).join("\n");
    },
  };
}

test("the first run creates the baseline with the score, the survivors, and the commit of each script", (t) => {
  const { update, read } = inFolder(t);
  update([results(B, 90), results(A, 85)]);

  assert.deepEqual(read(), {
    [A]: { commit: COMMIT, score: 85, mutants: 1000, noticed: 850, timedOut: 0, survivors: [SURVIVOR] },
    [B]: { commit: COMMIT, score: 90, mutants: 1000, noticed: 900, timedOut: 0, survivors: [SURVIVOR] },
  });
  assert.deepEqual(Object.keys(read()), [A, B]);
});

test("the entries are sorted by the name of the script, whatever order the results have", (t) => {
  for (const list of [
    [results(A, 85), results(B, 90)],
    [results(B, 90), results(A, 85)],
  ]) {
    const { update, read } = inFolder(t);
    update(list);
    assert.deepEqual(Object.keys(read()), [A, B]);
  }
});

test("a new run keeps why a survivor is harmless, also when its line moved, but not for another change", (t) => {
  const { baselineFile, update, read } = inFolder(t);
  update([results(A, 90)]);
  const baseline = read();
  baseline[A]!.survivors[0]!.harmless = "It is never nil.";
  fs.writeFileSync(baselineFile, JSON.stringify(baseline));

  const moved = { ...SURVIVOR, line: 9 };
  const others = [{ replacement: ">" }, { code: "if b == nil then" }, { column: 20 }, { original: "~=" }].map(
    (change) => ({ ...moved, ...change }),
  );
  update([results(A, 90, { commit: LATER, survivors: [moved, ...others] })]);
  assert.deepEqual(read()[A]!.survivors, [{ ...moved, harmless: "It is never nil." }, ...others]);
});

test("the baseline does not hold the lines of a change over several lines", (t) => {
  const { update, read } = inFolder(t);
  update([results(A, 90, { survivors: [{ ...SURVIVOR, lines: [2, 3] }], changeLines: [[2, 3]] })]);
  assert.deepEqual(read()[A], {
    commit: COMMIT,
    score: 90,
    mutants: 1000,
    noticed: 900,
    timedOut: 0,
    survivors: [SURVIVOR],
  });
});

test("the results of a single script change only the entry of that script", (t) => {
  const { baselineFile, update, read } = inFolder(t);
  update([results(A, 85), results(B, 90)]);
  const before = read();

  const file = path.join(path.dirname(baselineFile), "a.json");
  fs.writeFileSync(file, JSON.stringify(results(A, 95, { commit: LATER, survivors: [] })));
  updateBaseline(baselineFile, [A, B], [file], []);

  assert.deepEqual(read()[A], { commit: LATER, score: 95, mutants: 1000, noticed: 950, timedOut: 0, survivors: [] });
  assert.deepEqual(read()[B], before[B]);
});

test("a written reason stays while the score is below the target, and goes away when the script reaches it", (t) => {
  const { baselineFile, update, read } = inFolder(t);
  update([results(A, 70), results(B, 90)]);
  const baseline = read();
  baseline[A]!.reason = "Only the look of an effect changes.";
  fs.writeFileSync(baselineFile, JSON.stringify(baseline));

  assert.doesNotMatch(update([results(A, 79.9)]), /without a reason/);
  assert.equal(read()[A]!.reason, "Only the look of an effect changes.");

  assert.match(update([results(A, 80)]), /Only the look of an effect changes\./);
  assert.equal("reason" in read()[A]!, false);
});

test("the output names each script below the target that has no reason", (t) => {
  const output = inFolder(t).update([results(A, 79.9), results(B, 80)]);

  assert.match(output, new RegExp(`without a reason:\n  79\\.9 % +${A}`));
  assert.doesNotMatch(output, new RegExp(B));
});

test("the output shows how low the score can be when changes only ran into the time limit", (t) => {
  const { update, read } = inFolder(t);
  const output = update([results(TOOL_A, 85, { timedOut: 60 }), results(TOOL_B, 90)], [TOOL_A, TOOL_B]);

  assert.equal(read()[TOOL_A]!.timedOut, 60);
  assert.match(output, new RegExp(`time limit.*\n  60 of 1000 changes, score between 79 % and 85 %  ${TOOL_A}`));
  assert.doesNotMatch(output, new RegExp(TOOL_B));
});

test("the output names each script that the baseline does not hold yet", (t) => {
  assert.match(inFolder(t).update([results(A, 85)]), new RegExp(`Not in the baseline.*\n  ${B}`));
});

test("a script that no longer exists leaves the baseline", (t) => {
  const { update, read } = inFolder(t);
  update([results(A, 85), results(B, 90)]);

  assert.match(update([results(B, 90)], [B]), new RegExp(`Removed.*${A}`));
  assert.deepEqual(Object.keys(read()), [B]);
});

test("a tool gets an entry only from its own results, and a later update of modules keeps its excuses", (t) => {
  const { baselineFile, update, read } = inFolder(t);
  const tools = [TOOL_A, TOOL_B];
  assert.equal(update([results(A, 85), results(B, 90)], [A, B], tools), "Updated 2 of 2 scripts");

  assert.match(
    update([results(TOOL_A, 70)], [A, B], tools),
    /^Updated 1 of 3 scripts\nBelow 80 % without a reason:\n  70\.0 %  tooling\/a\.ts$/,
  );
  const baseline = read();
  baseline[TOOL_A]!.reason = "Harmless.";
  fs.writeFileSync(baselineFile, JSON.stringify(baseline));

  assert.equal(update([results(A, 95)], [A, B], tools), "Updated 1 of 2 scripts");
  assert.deepEqual(read()[TOOL_A], baseline[TOOL_A]);
  assert.match(update([results(A, 95)], [A, B], [TOOL_B]), /Removed.*tooling\/a\.ts/);
});

test("each survivor has its own line in the file, so that a diff shows which ones came and went", (t) => {
  const { baselineFile, update } = inFolder(t);
  update([results(A, 85, { survivors: [SURVIVOR, { ...SURVIVOR, line: 3 }] })]);

  assert.equal(
    fs.readFileSync(baselineFile, "utf8"),
    [
      "{",
      `  "${A}": {`,
      `    "commit": "${COMMIT}",`,
      '    "score": 85,',
      '    "mutants": 1000,',
      '    "noticed": 850,',
      '    "timedOut": 0,',
      '    "survivors": [',
      `      ${JSON.stringify(SURVIVOR)},`,
      `      ${JSON.stringify({ ...SURVIVOR, line: 3 })}`,
      "    ]",
      "  }",
      "}",
      "",
    ].join("\n"),
  );
});

test("results that do not fit into the baseline are an error and change nothing", (t) => {
  const { baselineFile, update } = inFolder(t);
  update([results(A, 85)]);
  const before = fs.readFileSync(baselineFile, "utf8");
  const { timedOut: _, ...oldResults } = results(A, 90);

  assert.throws(() => update([results(A, 90, { commit: `${COMMIT}-dirty` })]), /uncommitted changes/);
  assert.throws(() => update([oldResults]), /old version/);
  assert.throws(() => update([results(A, 90), results(A, 91)]), /two results/);
  assert.throws(() => update([results("src/scripts/old.ts", 90)]), /old\.ts/);
  assert.throws(() => update([]), /No results/);
  assert.equal(fs.readFileSync(baselineFile, "utf8"), before);
});

test("every TypeScript module is measured, except the constants, because the tests calculate with them", () => {
  const modules = listModScripts();

  assert.deepEqual(
    modules.filter((file) => !/^src\/scripts\/.+\.ts$/.test(file) || file.endsWith(".d.ts")),
    [],
  );
  assert.ok(modules.includes("src/scripts/storage.ts"));
  assert.ok(modules.includes("src/scripts/util/nearest.ts"));
  assert.ok(!modules.includes("src/scripts/constants.ts"));
});

test("a TypeScript module keeps its excuses like a Lua script, and a ported Lua script leaves the baseline", (t) => {
  const { baselineFile, update, read } = inFolder(t);
  const T = "src/scripts/t.ts";
  const OLD = "squirrel_madness/scripts/a.lua";
  const block = {
    line: 2,
    column: 8,
    code: "if (a) {",
    operator: "BlockStatement",
    original: "{ … } #1a2b3c4d",
    replacement: "{}",
  };
  update([results(OLD, 85), results(T, 70, { survivors: [block] })], [OLD, T]);
  const baseline = read();
  baseline[T]!.survivors[0]!.harmless = "It only saves time.";
  baseline[T]!.reason = "Harmless.";
  fs.writeFileSync(baselineFile, JSON.stringify(baseline));

  const other = { ...block, original: "{ … } #99999999" };
  const output = update([results(T, 75, { survivors: [{ ...block, line: 9 }, other] })], [B, T]);
  assert.match(output, new RegExp(`Removed.*${OLD}\n(.*\n)*Not in the baseline yet:\n  ${B}$`));
  assert.equal(read()[T]!.reason, "Harmless.");
  assert.deepEqual(read()[T]!.survivors, [{ ...block, line: 9, harmless: "It only saves time." }, other]);
  assert.equal(findHarmless(read()[T], other), undefined);
});

test("an entry without a list of survivors excuses nothing", () => {
  assert.equal(findHarmless({ score: 85 }, SURVIVOR), undefined);
});

test("an endless loop in a TypeScript module does not make its score uncertain", (t) => {
  const T = "src/scripts/a.ts";
  assert.equal(inFolder(t).update([results(T, 85, { timedOut: 60 })], [T]), "Updated 1 of 1 scripts");
});

test("a tool keeps its excuses, and its timeouts make its score uncertain", (t) => {
  const { baselineFile, update, read } = inFolder(t);
  const tool = "tooling/a.ts";
  update([results(A, 85), results(tool, 70)], [A], [tool]);
  const baseline = read();
  baseline[tool]!.survivors[0]!.harmless = "It only saves time.";
  baseline[tool]!.reason = "Harmless.";
  fs.writeFileSync(baselineFile, JSON.stringify(baseline));

  const output = update([results(tool, 75, { timedOut: 60 })], [A], [tool]);
  assert.match(output, /time limit.*\n  60 of 1000 changes, score between 69 % and 75 %  tooling\/a\.ts/);
  assert.deepEqual([read()[tool]!.reason, read()[tool]!.survivors], ["Harmless.", baseline[tool]!.survivors]);
});

test("the output holds only the number of scripts when nothing else is to do", (t) => {
  assert.equal(inFolder(t).update([results(A, 90), results(B, 80)]), "Updated 2 of 2 scripts");
});

test("the weakest script comes first, and so does the one with the largest share of timeouts", (t) => {
  const C = "tooling/c.ts";
  const list = [
    results(TOOL_A, 70, { timedOut: 20 }),
    results(TOOL_B, 9, { timedOut: 5, mutants: 100, noticed: 9 }),
    results(C, 75, { timedOut: 30 }),
  ];
  assert.equal(
    inFolder(t).update(list, [TOOL_A, TOOL_B, C]),
    [
      "Updated 3 of 3 scripts",
      "Below 80 % without a reason:",
      `   9.0 %  ${TOOL_B}`,
      `  70.0 %  ${TOOL_A}`,
      `  75.0 %  ${C}`,
      "Changes that only ran into the time limit, so the real score can be lower:",
      `  5 of 100 changes, score between 4 % and 9 %  ${TOOL_B}`,
      `  30 of 1000 changes, score between 72 % and 75 %  ${C}`,
      `  20 of 1000 changes, score between 68 % and 70 %  ${TOOL_A}`,
    ].join("\n"),
  );
});

test("the command stores the results and prints one line for each message, lists the modules, or explains its use", (t) => {
  const { baselineFile, read } = inFolder(t);
  const file = path.join(path.dirname(baselineFile), "result.json");
  fs.writeFileSync(file, JSON.stringify(results(TOOL_A, 70)));
  const log: string[] = [];
  const errors: string[] = [];
  const out = { log: (text: string) => log.push(text), error: (text: string) => errors.push(text) };
  const run = (...args: string[]) => main(args, { baseline: baselineFile, scripts: [A], tools: [TOOL_A], out });

  assert.equal(run("--list"), 0);
  assert.equal(run(), 1);
  assert.equal(fs.existsSync(baselineFile), false);
  assert.equal(run(file), 0);
  assert.deepEqual(Object.keys(read()), [TOOL_A]);
  assert.deepEqual(log, [
    JSON.stringify([A]),
    `Updated 1 of 2 scripts\nNot in the baseline yet:\n  ${A}\nBelow 80 % without a reason:\n  70.0 %  ${TOOL_A}`,
  ]);
  assert.deepEqual(errors, ["Usage: node tooling/mutation-baseline.ts <JSON file or folder>... | --list"]);
});

test("the started tool reads its arguments", () => {
  const tool = path.join(import.meta.dirname, "../mutation-baseline.ts");
  const { status, stdout } = spawnSync(process.execPath, [tool, "--list"], { encoding: "utf8" });
  assert.deepEqual([status, stdout], [0, `${JSON.stringify(listModScripts())}\n`]);
});

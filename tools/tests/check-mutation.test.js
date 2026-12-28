const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { findChanges, judge, main, measureLuaScript, parseChangedLines, scriptsToTest } = require("../../scripts/check-mutation.js");

const A = "squirrel_madness/scripts/a.lua";
const B = "squirrel_madness/scripts/b/module.lua";
const survivor = { line: 7, code: "if a == nil then", original: "==", replacement: "<=" };
const result = (score) => ({ file: A, score, mutants: 100, noticed: score, timedOut: 0, survivors: [survivor], mutantLines: [3, 7, 7, 7, 7, 8] });

test("a changed script and a changed test file both select the script, but only once", () => {
  const changed = ["squirrel_madness/tests/b/module_test.lua", A, "squirrel_madness/tests/a_test.lua"];
  assert.deepEqual(scriptsToTest(changed, [A, B]), [A, B]);
});

test("files without a mutation score select nothing", () => {
  const changed = ["squirrel_madness/scripts/constants.lua", "squirrel_madness/tests/scene.lua", "squirrel_madness/tests/other_test.lua", "README.md"];
  assert.deepEqual(scriptsToTest(changed, [A, B]), []);
});

test("a script passes from 80 % on", () => {
  assert.equal(judge(result(80)).passed, true);
  assert.equal(judge(result(79.9)).passed, false);
});

test("a script below 80 % passes only with a reason in the baseline, and only when it did not get worse", () => {
  const entry = { score: 70, reason: "The others are harmless." };
  assert.equal(judge(result(70), entry).passed, true);
  assert.equal(judge(result(69.9), entry).passed, false);
  assert.equal(judge(result(70), { score: 70 }).passed, false);
});

test("a failed script names each change that no test notices", () => {
  assert.match(judge(result(50)).lines.join("\n"), /a\.lua:7 +if a == nil then +"==" -> "<="/);
});

test("new code without tests fails also in a script with a high score, and only its own survivors are named", () => {
  const old = { ...survivor, line: 3, code: "old code" };
  const { passed, lines } = judge({ ...result(95), survivors: [old, survivor], mutantLines: [3, 7, 7, 8] }, undefined, [7, 8]);
  assert.equal(passed, false);
  assert.match(lines.join("\n"), /changed lines: 66\.6 % \(2 of 3\)/);
  assert.match(lines.join("\n"), /a\.lua:7/);
  assert.doesNotMatch(lines.join("\n"), /old code/);
});

test("changed lines pass from 80 % on, and also when the mutation tests change nothing in them", () => {
  assert.equal(judge(result(95), undefined, [7, 8]).passed, true);
  assert.equal(judge(result(95), undefined, [1, 2]).passed, true);
});

test("well tested changed lines do not hide a script below 80 %, and a reason for the script does not excuse them", () => {
  assert.equal(judge(result(70), undefined, [8]).passed, false);
  assert.equal(judge(result(70), { score: 70, reason: "Harmless." }, [8]).passed, true);
  assert.equal(judge({ ...result(70), mutantLines: [7] }, { score: 70, reason: "Harmless." }, [7]).passed, false);
});

test("a survivor in the changed lines does not count when the baseline says why it is harmless", () => {
  const measured = { ...result(95), survivors: [{ ...survivor, column: 6 }], mutantLines: [7, 8] };
  const known = { ...survivor, column: 6, line: 2 };
  assert.equal(judge(measured, { score: 95, survivors: [known] }, [7, 8]).passed, false);
  const { passed, lines } = judge(measured, { score: 95, survivors: [{ ...known, harmless: "It is never nil." }] }, [7, 8]);
  assert.equal(passed, true);
  assert.match(lines.join("\n"), /changed lines: 100 % \(1 of 1\)/);
  assert.match(lines.join("\n"), /a\.lua:7 .*harmless: It is never nil\./);
});

test("a harmless survivor excuses no other change in the same line, and not the score of the whole script", () => {
  const harmless = { ...survivor, column: 6, harmless: "It is never nil." };
  const other = { ...survivor, column: 6, replacement: ">" };
  assert.equal(judge({ ...result(95), survivors: [other], mutantLines: [7] }, { score: 95, survivors: [harmless] }, [7]).passed, false);
  assert.equal(judge({ ...result(70), survivors: [harmless] }, { score: 70, survivors: [harmless] }, [7]).passed, false);
});

test("the changed lines come from the new side of the diff, and removed lines count for nothing", () => {
  const diff = [
    `diff --git a/${A} b/${A}`, `--- a/${A}`, `+++ b/${A}`, "@@ -5 +5,2 @@ local x", "-old", "+new", "+new", "@@ -9,2 +10,0 @@", "-gone", "-gone",
    `diff --git a/${B} b/${B}`, `--- a/${B}`, `+++ b/${B}`, "@@ -0,0 +3 @@", "+new",
  ].join("\n");
  assert.deepEqual(parseChangedLines(diff), { [A]: [5, 6], [B]: [3] });
});

test("the changed lines are found in long files, and in files with a space in the name", () => {
  // Git puts a tab after such a name. The added line only looks like a hunk.
  const diff = ["+++ b/a b.lua\t", "@@ -98,0 +120,11 @@", "+-- @@ -1 +1 @@"].join("\n");
  assert.deepEqual(parseChangedLines(diff), { "a b.lua": [120, 121, 122, 123, 124, 125, 126, 127, 128, 129, 130] });
});

test("changes count since the branch left main, also in files that are not committed yet", () => {
  // Answers like Git, and any other call is an error.
  const answers = {
    "merge-base HEAD origin/main": "abc\n",
    "diff --unified=0 --find-renames --no-color --no-ext-diff --src-prefix=a/ --dst-prefix=b/ abc": `+++ b/${A}\n@@ -5 +5 @@\n-old\n+new\n`,
    "ls-files --others --exclude-standard": `${B}\nnotes.txt\n`,
  };
  const git = (...args) => answers[args.join(" ")] ?? assert.fail(`Unknown call: git ${args.join(" ")}`);
  const read = (file) => ({ [B]: "local M = {}\nreturn M" })[file] ?? assert.fail(`Must not read ${file}`);
  assert.deepEqual(findChanges(git, read), { [A]: [5], [B]: [1, 2], "notes.txt": [] });
});

test("a passed script gets one line, and more only when there is something to know", () => {
  const passed = `PASS 95 % (95 of 100 changes noticed) ${A}`;
  assert.deepEqual(judge(result(95)).lines, [passed]);
  assert.deepEqual(judge({ ...result(95), timedOut: 3 }).lines, [passed, "  3 changes only ran into the time limit, so the real score can be lower"]);
  assert.deepEqual(judge(result(80), { score: 70, reason: "Harmless." }).lines, [`PASS 80 % (80 of 100 changes noticed) ${A}`]);
  assert.deepEqual(judge(result(70), { score: 70, reason: "Harmless." }).lines, [
    `PASS 70 % (70 of 100 changes noticed) ${A}`, "  Below 80 %, but the baseline has a reason: Harmless.",
  ]);
});

test("a failed script names removed code as removed", () => {
  assert.deepEqual(judge({ ...result(50), survivors: [{ ...survivor, replacement: "" }] }).lines, [
    `FAIL 50 % (50 of 100 changes noticed) ${A}`, "  No test notices these changes:", `  ${A}:7  if a == nil then  "==" -> removed`,
  ]);
});

// Runs the check without a real measurement. `results` holds the results of each script.
function runCheck(named, changes, results = {}, baseline = {}) {
  const log = [];
  const measured = [];
  const measure = (file) => {
    measured.push(file);
    return results[file];
  };
  const exitCode = main(named, { changes, scripts: [A, B], readBaseline: () => baseline, measure, out: { log: (text) => log.push(text) } });
  return { exitCode, measured, output: log.join("\n") };
}

test("the check measures the changed scripts and passes when all of them pass", () => {
  const { exitCode, measured, output } = runCheck([], { [A]: [8], [B]: [] }, { [A]: result(95), [B]: { ...result(80), file: B } });
  assert.equal(exitCode, 0);
  assert.deepEqual(measured, [A, B]);
  assert.equal(output, [
    "Mutation check of 2 scripts:", `  ${A}`, `  ${B}`,
    `PASS 95 % (95 of 100 changes noticed) ${A}`, "  Your changed lines: 100 % (1 of 1)",
    `PASS 80 % (80 of 100 changes noticed) ${B}`,
    "Mutation check: 2 scripts, 0 failed (target: 80 %)",
  ].join("\n"));
});

test("a run without a result fails the check, and the other scripts are still measured", () => {
  const { exitCode, measured, output } = runCheck([], { [A]: [], [B]: [] }, { [B]: { ...result(95), file: B } });
  assert.equal(exitCode, 1);
  assert.deepEqual(measured, [A, B]);
  assert.match(output, new RegExp(`\nERROR no result, see the output above: ${A}\nPASS .*\nMutation check: 2 scripts, 1 failed`));
});

test("one weak script or one weak change fails the check", () => {
  assert.equal(runCheck([], { [A]: [] }, { [A]: result(79.9) }).exitCode, 1);
  assert.equal(runCheck([], { [A]: [7] }, { [A]: { ...result(95), mutantLines: [7] } }).exitCode, 1);
});

test("the check uses the reason in the baseline", () => {
  assert.equal(runCheck([], { [A]: [] }, { [A]: result(70) }, { [A]: { score: 70, reason: "Harmless." } }).exitCode, 0);
});

test("without a changed script the check passes and measures nothing", () => {
  assert.deepEqual(runCheck([], { "README.md": [1] }), { exitCode: 0, measured: [], output: "Mutation check: no script changed" });
});

test("with files as arguments the check measures only those", () => {
  assert.deepEqual(runCheck([B], { [A]: [8] }, { [B]: { ...result(95), file: B } }).measured, [B]);
});

test("--list prints the changed scripts as JSON and measures nothing", () => {
  assert.deepEqual(runCheck(["--list"], { [B]: [1], "README.md": [1] }), { exitCode: 0, measured: [], output: JSON.stringify([B]) });
});

test("a Lua script is measured in bash, and an old result does not count when the run fails", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "check-mutation-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const calls = [];
  const spawnWith = (status) => (...call) => {
    calls.push(call);
    fs.mkdirSync(path.join(root, "mutation-reports"), { recursive: true });
    fs.writeFileSync(path.join(root, "mutation-reports", "b-c-module.json"), JSON.stringify(result(95)));
    return { status };
  };
  const file = "squirrel_madness/scripts/b/c/module.lua";
  assert.deepEqual(measureLuaScript(file, { root, spawn: spawnWith(0) }), result(95));
  assert.deepEqual(calls, [["bash", ["scripts/test-mutation.sh", file], { cwd: root, stdio: "inherit" }]]);
  assert.equal(measureLuaScript(file, { root, spawn: spawnWith(1) }), undefined);
  // Without bash, there is no exit code.
  assert.equal(measureLuaScript(file, { root, spawn: spawnWith(null) }), undefined);
});

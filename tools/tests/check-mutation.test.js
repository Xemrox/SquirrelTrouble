const test = require("node:test");
const assert = require("node:assert/strict");
const { judge, parseChangedLines, scriptsToTest } = require("../../scripts/check-mutation.js");

const A = "squirrel_madness/scripts/a.lua";
const B = "squirrel_madness/scripts/b/module.lua";
const survivor = { line: 7, code: "if a == nil then", original: "==", replacement: "<=" };
const result = (score) => ({ file: A, score, mutants: 100, noticed: score, timedOut: 0, survivors: [survivor], mutantLines: [3, 7, 7, 7, 7, 8] });

test("a changed script and a changed test file both select the script, but only once", () => {
  const changed = [B, "squirrel_madness/tests/b/module_test.lua", "squirrel_madness/tests/a_test.lua"];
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

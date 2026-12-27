const test = require("node:test");
const assert = require("node:assert/strict");
const { judge, scriptsToTest } = require("../../scripts/check-mutation.js");

const A = "squirrel_madness/scripts/a.lua";
const B = "squirrel_madness/scripts/b/module.lua";
const survivor = { line: 7, code: "if a == nil then", original: "==", replacement: "<=" };
const result = (score) => ({ file: A, score, mutants: 100, noticed: score, timedOut: 0, survivors: [survivor] });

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

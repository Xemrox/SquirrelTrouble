const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { findChanges, judge, main, measureModScript, parseChangedLines, scriptsToTest } = require("../../scripts/check-mutation.js");

const A = "squirrel_madness/scripts/a.lua";
const B = "squirrel_madness/scripts/b/module.lua";
const A_TEST = "squirrel_madness/tests/a_test.lua";
const T = "src/scripts/util/c.ts";
const NODE_A = "scripts/a.js";
const NODE_B = "scripts/b.js";
const survivor = { line: 7, code: "if a == nil then", original: "==", replacement: "<=" };
const result = (score) => ({ file: A, score, mutants: 100, noticed: score, timedOut: 0, survivors: [survivor], mutantLines: [3, 7, 7, 7, 7, 8] });

test("a changed script and a changed test file both select the script, but only once", () => {
  const changed = ["squirrel_madness/tests/b/module_test.lua", A, "squirrel_madness/tests/a_test.lua"];
  assert.deepEqual(scriptsToTest(changed, [A, B]), [A, B]);
});

test("a changed TypeScript module and a changed test of it both select the module, but only once", () => {
  assert.deepEqual(scriptsToTest([T], [A, T]), [T]);
  assert.deepEqual(scriptsToTest(["src/tests/util/c_test.ts"], [A, T]), [T]);
  assert.deepEqual(scriptsToTest(["src/tests/util/c_test.ts", T], [A, T]), [T]);
});

test("a test selects its script also when only one of the two is ported", () => {
  assert.deepEqual(scriptsToTest(["squirrel_madness/tests/util/c_test.lua"], [A, T]), [T]);
  assert.deepEqual(scriptsToTest(["src/tests/a_test.ts"], [A, T]), [A]);
});

test("files without a mutation score select nothing", () => {
  const changed = ["src/scripts/constants.ts", "squirrel_madness/tests/scene.lua", "squirrel_madness/tests/other_test.lua", "README.md",
    "src/tests/scene.ts", "src/tests/prototypes/a_test.ts", "src/prototypes/a.ts", "old/src/tests/util/c_test.ts", "src/tests/util/c_test.ts.md"];
  assert.deepEqual(scriptsToTest(changed, [A, B, T]), []);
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
  const diff = "diff --unified=0 --find-renames --no-color --no-ext-diff --src-prefix=a/ --dst-prefix=b/ abc --";
  const answers = {
    "merge-base HEAD origin/main": "abc\n",
    [`${diff} *.ts`]: `+++ b/${T}\n@@ -3 +3 @@\n-old\n+new\n`,
    [`${diff} :(exclude)*.ts`]: `+++ b/${A}\n@@ -5 +5 @@\n-old\n+new\n+++ b/${NODE_A}\n@@ -2 +2 @@\n-old\n+new\n`,
    "diff --name-only --no-renames abc": `${NODE_A}\n${A_TEST}\ntools/tests/deleted.test.js\n`,
    "ls-files --others --exclude-standard": `${B}\n${NODE_B}\nsrc/scripts/new.ts\nnotes.json\n`,
  };
  const git = (...args) => answers[args.join(" ")] ?? assert.fail(`Unknown call: git ${args.join(" ")}`);
  const read = (file) => ({ [B]: "local M = {}\nreturn M", [NODE_B]: "a();\nb();\nc();", "src/scripts/new.ts": "a();" })[file] ?? assert.fail(`Must not read ${file}`);
  assert.deepEqual(findChanges(undefined, git, read), {
    [T]: [3], [A]: [5], [B]: [1, 2], [NODE_A]: [2], [NODE_B]: [1, 2, 3], "src/scripts/new.ts": [1],
    [A_TEST]: [], "tools/tests/deleted.test.js": [], "notes.json": [],
  });
});

// A repository with one commit that holds the given files. `commit` replaces files, or deletes those without a text, and returns the new commit.
function createRepository(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "changes-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: "pipe" });
  const write = (changed) => {
    for (const [file, text] of Object.entries(changed)) {
      fs.rmSync(path.join(root, file), { force: true });
      if (text === undefined) continue;
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), text);
    }
  };
  const commit = (changed) => {
    write(changed);
    git("add", ".");
    git("-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "--quiet", "--allow-empty", "--message", "change");
    return git("rev-parse", "HEAD").trim();
  };
  git("init", "--quiet");
  git("config", "core.autocrlf", "false");
  const first = commit(files);
  return { git, write, commit, first, find: (since) => findChanges(since, git, (file) => fs.readFileSync(path.join(root, file), "utf8")) };
}

const LINES = "one();\ntwo();\nthree();\nfour();\nfive();\n";

test("with a commit, all later changes count, also pushed ones, and none from before it", (t) => {
  const { git, write, commit, find } = createRepository(t, { [T]: LINES, "src/scripts/old.ts": LINES });
  const before = commit({ "src/scripts/old.ts": LINES.replace("one", "1") });
  commit({ [T]: LINES.replace("two", "2") });
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  assert.deepEqual(find(), {});

  write({ [T]: LINES.replace("two", "2").replace("five", "5") });
  assert.deepEqual(find(before), { [T]: [2, 5] });
  assert.deepEqual(find(before.slice(0, 10)), { [T]: [2, 5] });
  assert.deepEqual(find(), { [T]: [5] });
});

test("a commit that does not exist, or that is not part of the work, is an error", (t) => {
  const { git, commit, first, find } = createRepository(t, { [T]: LINES });
  const later = commit({ [T]: LINES.replace("two", "2") });
  for (const since of ["", "nope", "1".repeat(40), `${first}..HEAD`, "HEAD~9"]) {
    assert.throws(() => find(since), { message: `--since ${since}: this repository has no such commit` });
  }
  git("checkout", "--quiet", first);
  assert.throws(() => find(later), /^Error: --since \w+: HEAD does not contain this commit\. After a rebase, look up its new hash with git log$/);
});

test("a deleted module selects nothing, a renamed one is selected with its changed lines, and so is a module with a deleted or renamed test", (t) => {
  const { commit, first, find } = createRepository(t, {
    "src/scripts/gone.ts": "gone();\n", "src/scripts/old.ts": LINES, [T]: "c();\n", "src/tests/util/c_test.ts": "test_c();\n",
    "src/scripts/d.ts": "d();\n", "src/tests/d_test.ts": "test_d1();\ntest_d2();\n",
  });
  commit({
    "src/scripts/gone.ts": undefined, "src/scripts/old.ts": undefined, "src/scripts/new.ts": LINES.replace("two", "2"),
    "src/tests/util/c_test.ts": undefined, "src/tests/d_test.ts": undefined, "src/tests/e_test.ts": "test_d1();\ntest_d2();\n",
  });
  const changes = find(first);
  assert.deepEqual(changes["src/scripts/new.ts"], [2]);
  assert.deepEqual(scriptsToTest(Object.keys(changes), ["src/scripts/d.ts", "src/scripts/new.ts", T, "src/scripts/same.ts"]), ["src/scripts/d.ts", "src/scripts/new.ts", T]);
});

test("all lines of a ported module are new, also when it looks like its Lua script", (t) => {
  const { commit, first, find } = createRepository(t, { "squirrel_madness/scripts/util/c.lua": LINES, "squirrel_madness/tests/util/c_test.lua": "test();\n" });
  commit({
    "squirrel_madness/scripts/util/c.lua": undefined, [T]: LINES,
    "squirrel_madness/tests/util/c_test.lua": undefined, "src/tests/util/c_test.ts": "test();\n",
  });
  const changes = find(first);
  assert.deepEqual(changes[T], [1, 2, 3, 4, 5]);
  assert.deepEqual(scriptsToTest(Object.keys(changes), [A, T]), [T]);
});

test("a passed script gets one line, and more only when there is something to know", () => {
  const passed = `PASS 95 % (95 of 100 changes noticed) ${A}`;
  assert.deepEqual(judge(result(95)).lines, [passed]);
  assert.deepEqual(judge({ ...result(95), timedOut: 3 }).lines, [passed, "  3 changes only ran into the time limit, so the real score can be lower"]);
  // Here, each of them is a proven endless loop.
  assert.deepEqual(judge({ ...result(95), file: T, timedOut: 3 }).lines, [`PASS 95 % (95 of 100 changes noticed) ${T}`]);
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
// Like the real ones, the run of a Lua script has no result when it fails, and the run of the Node scripts throws an error.
function runCheck(args, changes, results = {}, baseline = {}) {
  const log = [];
  const measured = [];
  const measure = (file) => {
    measured.push(file);
    return results[file];
  };
  const measureNode = (files) => {
    measured.push(files);
    if (!files.every((file) => results[file])) throw new Error("Stryker failed");
    return files.map((file) => results[file]);
  };
  const find = (since) => {
    if (since === "wrong") throw new Error("no such commit");
    return since === undefined ? changes : { ...changes, [T]: [7] };
  };
  const write = (text) => log.push(text);
  const exitCode = main(args, {
    find, modScripts: [A, B, T], nodeScripts: [NODE_A, NODE_B], readBaseline: () => baseline, measure, measureNode, out: { log: write, error: write },
  });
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

const moduleResult = { ...result(95), file: T, mutantLines: [7, 8] };

test("a TypeScript module fails with the survivors in its changed lines, and passes with an excuse for them", () => {
  const weak = runCheck([], { [T]: [7], [A]: [8] }, { [T]: moduleResult, [A]: result(95) });
  assert.equal(weak.exitCode, 1);
  assert.deepEqual(weak.measured, [A, T]);
  assert.match(weak.output, /FAIL 95 % .* src\/scripts\/util\/c\.ts\n  Your changed lines: 0 % \(0 of 1\)\n.*\n  src\/scripts\/util\/c\.ts:7 /);

  const baseline = { [T]: { score: 95, survivors: [{ ...survivor, harmless: "It is never nil." }] } };
  assert.equal(runCheck([], { [T]: [7] }, { [T]: moduleResult }, baseline).exitCode, 0);
  assert.equal(runCheck([], { [T]: [] }, { [T]: { ...moduleResult, score: 79.9 } }).exitCode, 1);
});

test("--since selects the changes after the commit, also for --list and for named scripts, whose changed lines are judged", () => {
  const { exitCode, measured, output } = runCheck(["--since", "abc"], {}, { [T]: moduleResult });
  assert.deepEqual([exitCode, measured], [1, [T]]);
  assert.match(output, /^Changes after the commit abc count\nMutation check of 1 scripts:/);

  assert.deepEqual(runCheck(["--since", "abc", "--list"], {}), { exitCode: 0, measured: [], output: JSON.stringify([T]) });
  assert.deepEqual(runCheck(["--list-node", "--since", "abc"], {}), { exitCode: 0, measured: [], output: "[]" });

  const named = runCheck([T, "--since", "abc"], { [A]: [8] }, { [T]: moduleResult });
  assert.deepEqual([named.exitCode, named.measured], [1, [T]]);
  assert.match(named.output, /Your changed lines: 0 % \(0 of 1\)/);
});

test("a wrong or missing commit and an unknown option are errors, and nothing is measured", () => {
  const cases = [[["--since", "wrong"], /^Error: no such commit$/], [["--since", "wrong", "--list"], /^Error: no such commit$/],
    [["--since"], /^Error: .*--since.* missing/], [["--sinse", "abc"], /^Error: Unknown option '--sinse'/]];
  for (const [args, message] of cases) {
    const { exitCode, measured, output } = runCheck(args, { [A]: [8] }, { [A]: result(95) });
    assert.deepEqual([exitCode, measured], [1, []], args.join(" "));
    assert.match(output, message);
  }
});

test("an error in the run of one script does not hide the results of the others", () => {
  const { exitCode, output } = runCheck([], { [A]: [], [T]: [] }, {
    get [A]() { throw new Error("The report is broken"); }, [T]: moduleResult,
  });
  assert.equal(exitCode, 1);
  assert.match(output, new RegExp(`The report is broken\nERROR no result, .*: ${A}\nPASS .* ${T}\nMutation check: 2 scripts, 1 failed`));
});

const nodeResults = { [NODE_A]: { ...result(95), file: NODE_A }, [NODE_B]: { ...result(85), file: NODE_B } };

test("a changed Node script or Node test selects all Node scripts, and one run measures them", () => {
  for (const file of [NODE_A, "scripts/deleted.js", "tools/tests/any.test.js", "tools/tests/data/example.json"]) {
    const { exitCode, measured } = runCheck([], { [file]: [] }, nodeResults);
    assert.deepEqual([exitCode, measured], [0, [[NODE_A, NODE_B]]], file);
  }
});

test("other changed files select no Node script", () => {
  const changes = { "scripts/test-mutation.sh": [1], "tools/dashboard/a.js": [1], "docs/scripts/a.js": [1], "docs/tools/tests/a.js": [1], "scripts/a.json": [1], "package.json": [1] };
  assert.deepEqual(runCheck([], changes).measured, []);
});

test("a changed Lua script measures no Node script", () => {
  assert.deepEqual(runCheck([], { [A]: [8] }, { [A]: result(95) }).measured, [A]);
});

test("a weak Node script or a weak change in it fails the check and names the survivors", () => {
  const weakScript = runCheck([], { [NODE_A]: [] }, { ...nodeResults, [NODE_A]: { ...result(79.9), file: NODE_A } });
  assert.equal(weakScript.exitCode, 1);
  assert.match(weakScript.output, /FAIL 79\.9 % .* scripts\/a\.js\n.*\n  scripts\/a\.js:7 .*"==" -> "<="\nPASS .* scripts\/b\.js/);

  const weakChange = runCheck([], { [NODE_A]: [7] }, { ...nodeResults, [NODE_A]: { ...result(95), file: NODE_A, mutantLines: [7] } });
  assert.equal(weakChange.exitCode, 1);
  assert.match(weakChange.output, /changed lines: 0 % \(0 of 1\)\n.*\n  scripts\/a\.js:7 /);
});

test("the baseline can excuse a Node script too", () => {
  const results = { [NODE_A]: { ...result(70), file: NODE_A } };
  assert.equal(runCheck([NODE_A], {}, results).exitCode, 1);
  assert.equal(runCheck([NODE_A], {}, results, { [NODE_A]: { score: 70, reason: "Harmless." } }).exitCode, 0);
});

test("a single Node script can be checked by name, also with a path as Windows completes it", () => {
  for (const name of [NODE_A, "./scripts/a.js", ".\\scripts\\a.js"]) {
    const { exitCode, measured } = runCheck([name], { [NODE_B]: [1] }, nodeResults);
    assert.deepEqual([exitCode, measured], [0, [[NODE_A]]], name);
  }
});

test("where no Lua script can be measured, the check still judges the Node scripts, but fails", () => {
  const { exitCode, output } = runCheck([], { [A]: [], [NODE_A]: [] }, nodeResults);
  assert.equal(exitCode, 1);
  assert.match(output, /\nERROR no result, see the output above: .*a\.lua\nPASS .* scripts\/a\.js\nPASS .* scripts\/b\.js\nMutation check: 3 scripts, 1 failed/);
});

test("when the run of the Node scripts fails, each of them has no result, and the Lua scripts are still judged", () => {
  const { exitCode, output } = runCheck([], { [A]: [], [NODE_A]: [] }, { [A]: result(95) });
  assert.equal(exitCode, 1);
  assert.match(output, /Stryker failed\nPASS .*a\.lua\nERROR no result, .*: scripts\/a\.js\nERROR no result, .*: scripts\/b\.js\nMutation check: 3 scripts, 2 failed/);
});

test("--list leaves out the Node scripts, because CI starts a job with Factorio for each script in the list", () => {
  assert.equal(runCheck(["--list"], { [A]: [1], [NODE_A]: [1] }).output, JSON.stringify([A]));
});

test("--list-node prints all Node scripts as JSON when one of them or a Node test changed, and measures nothing", () => {
  for (const file of [NODE_A, "scripts/deleted.js", "tools/tests/any.test.js"]) {
    assert.deepEqual(runCheck(["--list-node"], { [A]: [1], [file]: [] }), { exitCode: 0, measured: [], output: JSON.stringify([NODE_A, NODE_B]) }, file);
  }
});

test("--list-node prints an empty list when only other files changed, so that CI starts no job", () => {
  assert.deepEqual(runCheck(["--list-node"], { [A]: [1], "package.json": [1] }), { exitCode: 0, measured: [], output: "[]" });
});

test("the Node scripts from the list are measured in one run, and their changed lines are judged", () => {
  const { exitCode, measured, output } = runCheck([NODE_A, NODE_B], { [A]: [8], [NODE_A]: [7] }, nodeResults);
  assert.equal(exitCode, 1);
  assert.deepEqual(measured, [[NODE_A, NODE_B]]);
  assert.match(output, /FAIL 95 % .*\n  Your changed lines: 75 % \(3 of 4\)/);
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
  assert.deepEqual(measureModScript(file, { root, spawn: spawnWith(0) }), result(95));
  assert.deepEqual(calls, [["bash", ["scripts/test-mutation.sh", file], { cwd: root, stdio: "inherit" }]]);
  assert.equal(measureModScript(file, { root, spawn: spawnWith(1) }), undefined);
  // Without bash, there is no exit code.
  assert.equal(measureModScript(file, { root, spawn: spawnWith(null) }), undefined);
});

test("a TypeScript module is measured in a Node process, and the results of an older run never count", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "check-mutation-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const report = path.join(root, "mutation-reports", "util-c.ts.json");
  const calls = [];
  const measureWith = (status, text) => measureModScript(T, {
    root,
    spawn: (...call) => {
      calls.push(call);
      fs.mkdirSync(path.dirname(report), { recursive: true });
      if (text) fs.writeFileSync(report, text);
      return { status };
    },
  });
  assert.deepEqual(measureWith(0, JSON.stringify(moduleResult)), moduleResult);
  assert.deepEqual(calls, [[process.execPath, ["scripts/test-mutation.js", T], { cwd: root, stdio: "inherit" }]]);
  assert.throws(() => measureWith(0), /ENOENT/, "the report of the run before is gone");

  measureWith(0, JSON.stringify(moduleResult));
  assert.equal(measureWith(1), undefined);
  // After a signal, there is no exit code.
  assert.equal(measureWith(null), undefined);
});

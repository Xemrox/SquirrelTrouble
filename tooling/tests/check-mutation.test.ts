import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  findChanges,
  hashSources,
  judge,
  main,
  parseChangedLines,
  scriptsToTest,
  toolsToTest,
  type Changes,
  type Excuses,
  type Measured,
  type Options,
} from "../check-mutation.ts";

const A = "src/scripts/a.ts";
const B = "src/scripts/b/module.ts";
const A_TEST = "src/tests/a_test.ts";
const T = "src/scripts/util/c.ts";
const U = "src/scripts/d.ts";
const NODE_A = "scripts/a.js";
const NODE_B = "scripts/b.js";
const TOOL_A = "tooling/a.ts";
const TOOL_B = "tooling/mutation/b.ts";
const survivor = { line: 7, column: 5, operator: "op", code: "if a == nil then", original: "==", replacement: "<=" };
/** Changes that each count only for their first line. */
const linesOf = (...lines: number[]) => ({ mutantLines: lines, changeLines: lines.map((line) => [line]) });
const result = (score: number): Measured => ({
  commit: "abc",
  file: A,
  score,
  mutants: 100,
  noticed: score,
  timedOut: 0,
  survivors: [survivor],
  ...linesOf(3, 7, 7, 7, 7, 8),
});

test("a changed script and a changed test file both select the script, but only once", () => {
  const changed = ["src/tests/b/module_test.ts", A, A_TEST];
  assert.deepEqual(scriptsToTest(changed, [A, B]), [A, B]);
});

test("a changed TypeScript module and a changed test of it both select the module, but only once", () => {
  assert.deepEqual(scriptsToTest([T], [A, T]), [T]);
  assert.deepEqual(scriptsToTest(["src/tests/util/c_test.ts"], [A, T]), [T]);
  assert.deepEqual(scriptsToTest(["src/tests/util/c_test.ts", T], [A, T]), [T]);
});

test("a changed tool and a changed, deleted or renamed test of it both select the tool, but only once", () => {
  assert.deepEqual(toolsToTest([TOOL_A], [TOOL_A, TOOL_B]).selected, [TOOL_A]);
  assert.deepEqual(toolsToTest(["tooling/tests/mutation-b.test.ts", TOOL_B], [TOOL_A, TOOL_B]).selected, [TOOL_B]);
  assert.deepEqual(
    toolsToTest([NODE_A, T, "tooling/busy-save/a.lua", "tooling/tsconfig.json", "docs/tooling/a.ts"], [TOOL_A, TOOL_B]),
    { selected: [], notes: [] },
  );
});

test("a deleted tool and a test without a tool of its name select nothing, and the check says so", () => {
  assert.deepEqual(
    toolsToTest(
      ["tooling/gone.ts", "tooling/tests/stages.test.ts", "tooling/tests/helpers.ts", "tooling/tests/a.test.ts"],
      [TOOL_A],
    ),
    {
      selected: [TOOL_A],
      notes: [
        "Not measured, because the tool is deleted: tooling/gone.ts",
        "Not measured, because no tool has the name of this test: tooling/tests/stages.test.ts",
        "Not measured, because no tool has the name of this test: tooling/tests/helpers.ts",
      ],
    },
  );
});

test("files without a mutation score select nothing", () => {
  const changed = [
    "src/scripts/constants.ts",
    "squirrel_madness/tests/scene.lua",
    "squirrel_madness/tests/other_test.lua",
    "README.md",
    "src/tests/scene.ts",
    "src/tests/prototypes/a_test.ts",
    "src/prototypes/a.ts",
    "old/src/tests/util/c_test.ts",
    "src/tests/util/c_test.ts.md",
  ];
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
  assert.match(judge(result(50)).lines.join("\n"), /a\.ts:7 +if a == nil then +"==" -> "<="/);
});

test("new code without tests fails also in a script with a high score, and only its own survivors are named", () => {
  const old = { ...survivor, line: 3, code: "old code" };
  const { passed, lines } = judge(
    { ...result(95), survivors: [old, survivor], ...linesOf(3, 7, 7, 8) },
    undefined,
    [7, 8],
  );
  assert.equal(passed, false);
  assert.match(lines.join("\n"), /changed lines: 66\.6 % \(2 of 3\)/);
  assert.match(lines.join("\n"), /a\.ts:7/);
  assert.doesNotMatch(lines.join("\n"), /old code/);
});

test("changed lines pass from 80 % on, and also when the mutation tests change nothing in them", () => {
  assert.equal(judge(result(95), undefined, [7, 8]).passed, true);
  assert.equal(judge(result(95), undefined, [1, 2]).passed, true);
});

test("well tested changed lines do not hide a script below 80 %, and a reason for the script does not excuse them", () => {
  assert.equal(judge(result(70), undefined, [8]).passed, false);
  assert.equal(judge(result(70), { score: 70, reason: "Harmless." }, [8]).passed, true);
  assert.equal(judge({ ...result(70), ...linesOf(7) }, { score: 70, reason: "Harmless." }, [7]).passed, false);
});

test("a survivor in the changed lines does not count when the baseline says why it is harmless", () => {
  const measured = { ...result(95), survivors: [{ ...survivor, column: 6 }], ...linesOf(7, 8) };
  const known = { ...survivor, column: 6, line: 2 };
  assert.equal(judge(measured, { score: 95, survivors: [known] }, [7, 8]).passed, false);
  const { passed, lines } = judge(
    measured,
    { score: 95, survivors: [{ ...known, harmless: "It is never nil." }] },
    [7, 8],
  );
  assert.equal(passed, true);
  assert.match(lines.join("\n"), /changed lines: 100 % \(1 of 1\)/);
  assert.match(lines.join("\n"), /a\.ts:7 .*harmless: It is never nil\./);
});

test("a harmless survivor excuses no other change in the same line, and not the score of the whole script", () => {
  const harmless = { ...survivor, column: 6, harmless: "It is never nil." };
  const other = { ...survivor, column: 6, replacement: ">" };
  assert.equal(
    judge({ ...result(95), survivors: [other], ...linesOf(7) }, { score: 95, survivors: [harmless] }, [7]).passed,
    false,
  );
  assert.equal(
    judge({ ...result(70), survivors: [harmless] }, { score: 70, survivors: [harmless] }, [7]).passed,
    false,
  );
});

test("a change over several lines counts for each of its own lines, and only the second score looks at the first line", () => {
  const long = { ...survivor, lines: [7, 8, 12] };
  const measured = { ...result(95), survivors: [long], ...linesOf(7, 9), changeLines: [[7, 8, 12], [9]] };
  for (const line of [7, 8, 12]) assert.equal(judge(measured, undefined, [line]).passed, false, String(line));
  assert.equal(judge(measured, undefined, [10]).passed, true);
  assert.deepEqual(judge(measured, undefined, [8, 9]).lines.slice(1, 3), [
    "  Your changed lines: 50 % (1 of 2)",
    "  Only changes that start in them: 100 % (1 of 1)",
  ]);
});

test("a new line without tests fails also inside of a long expression with many noticed changes", () => {
  const lines = [6, 7, 8, 9];
  const around = Array.from({ length: 15 }, () => lines);
  const measured = {
    ...result(95),
    survivors: [survivor, survivor, survivor],
    mutantLines: [...around.map(() => 6), 7, 7, 7],
    changeLines: [...around, [7], [7], [7]],
  };
  const { passed, lines: output } = judge(measured, undefined, [7]);
  assert.equal(passed, false);
  assert.deepEqual(output.slice(1, 3), [
    "  Your changed lines: 83.3 % (15 of 18)",
    "  Only changes that start in them: 0 % (0 of 3)",
  ]);
  assert.equal(output.length, 7);

  const known = { score: 95, survivors: [{ ...survivor, harmless: "It is never nil." }] };
  const excused = judge(measured, known, [7]);
  assert.equal(excused.passed, true);
  assert.equal(excused.lines[1], "  Your changed lines: 100 % (15 of 15)");
  assert.doesNotMatch(excused.lines.join("\n"), /Only changes/);
});

test("the changed lines come from the new side of the diff, and removed lines count for nothing", () => {
  const diff = [
    `diff --git a/${A} b/${A}`,
    `--- a/${A}`,
    `+++ b/${A}`,
    "@@ -5 +5,2 @@ local x",
    "-old",
    "+new",
    "+new",
    "@@ -9,2 +10,0 @@",
    "-gone",
    "-gone",
    `diff --git a/${B} b/${B}`,
    `--- a/${B}`,
    `+++ b/${B}`,
    "@@ -0,0 +3 @@",
    "+new",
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
  const diff =
    "-c core.quotePath=false diff --unified=0 --inter-hunk-context=0 --find-renames --no-color --no-ext-diff --src-prefix=a/ --dst-prefix=b/ abc --";
  const answers: Record<string, string> = {
    "merge-base HEAD origin/main": "abc\n",
    [`${diff} *.ts`]: `+++ b/${T}\n@@ -3 +3 @@\n-old\n+new\n`,
    [`${diff} :(exclude)*.ts`]: `+++ b/docs/a.md\n@@ -5 +5 @@\n-old\n+new\n+++ b/${NODE_A}\n@@ -2 +2 @@\n-old\n+new\n`,
    "diff --name-only --no-renames -z abc": `${NODE_A}\0${A_TEST}\0tools/tests/deleted.test.js\0`,
    "ls-files --others --exclude-standard -z": `${B}\0${NODE_B}\0src/scripts/new.ts\0notes.json\0`,
  };
  const git = (...args: string[]) => answers[args.join(" ")] ?? assert.fail(`Unknown call: git ${args.join(" ")}`);
  const texts: Record<string, string> = {
    [B]: "local M = {}\nreturn M",
    [NODE_B]: "a();\nb();\nc();",
    "src/scripts/new.ts": "a();",
  };
  const read = (file: string) => texts[file] ?? assert.fail(`Must not read ${file}`);
  assert.deepEqual(findChanges(undefined, git, read), {
    [T]: [3],
    "docs/a.md": [5],
    [B]: [1, 2],
    [NODE_A]: [2],
    [NODE_B]: [1, 2, 3],
    "src/scripts/new.ts": [1],
    [A_TEST]: [],
    "tools/tests/deleted.test.js": [],
    "notes.json": [],
  });
});

type Files = Record<string, string | undefined>;

// A repository with one commit that holds the given files. `commit` replaces files, or deletes those without a text, and returns the new commit.
function createRepository(t: TestContext, files: Files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "changes-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: "pipe" });
  const write = (changed: Files) => {
    for (const [file, text] of Object.entries(changed)) {
      fs.rmSync(path.join(root, file), { force: true });
      if (text === undefined) continue;
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), text);
    }
  };
  const commit = (changed: Files) => {
    write(changed);
    git("add", ".");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--quiet",
      "--allow-empty",
      "--message",
      "change",
    );
    return git("rev-parse", "HEAD").trim();
  };
  git("init", "--quiet");
  git("config", "core.autocrlf", "false");
  const first = commit(files);
  return {
    git,
    write,
    commit,
    first,
    find: (since?: string) => findChanges(since, git, (file) => fs.readFileSync(path.join(root, file), "utf8")),
  };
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
  assert.throws(
    () => find(later),
    /^Error: --since \w+: HEAD does not contain this commit\. After a rebase, look up its new hash with git log$/,
  );
});

test("the settings of the user change no line numbers, and a name with special letters is found", (t) => {
  const file = "src/scripts/größe.ts";
  const { git, write, commit, find } = createRepository(t, { [file]: LINES });
  git("config", "diff.interHunkContext", "10");
  git("config", "diff.noprefix", "true");
  const before = commit({});
  commit({ [file]: LINES.replace("one", "1").replace("five", "5") });
  write({ "src/tests/größe_test.ts": "a();\n" });
  assert.deepEqual(find(before), { [file]: [1, 5], "src/tests/größe_test.ts": [1, 2] });
});

test("a deleted module selects nothing, a renamed one is selected with its changed lines, and so is a module with a deleted or renamed test", (t) => {
  const { commit, first, find } = createRepository(t, {
    "src/scripts/gone.ts": "gone();\n",
    "src/scripts/old.ts": LINES,
    [T]: "c();\n",
    "src/tests/util/c_test.ts": "test_c();\n",
    "src/scripts/d.ts": "d();\n",
    "src/tests/d_test.ts": "test_d1();\ntest_d2();\n",
  });
  commit({
    "src/scripts/gone.ts": undefined,
    "src/scripts/old.ts": undefined,
    "src/scripts/new.ts": LINES.replace("two", "2"),
    "src/tests/util/c_test.ts": undefined,
    "src/tests/d_test.ts": undefined,
    "src/tests/e_test.ts": "test_d1();\ntest_d2();\n",
  });
  const changes = find(first);
  assert.deepEqual(changes["src/scripts/new.ts"], [2]);
  assert.deepEqual(
    scriptsToTest(Object.keys(changes), ["src/scripts/d.ts", "src/scripts/new.ts", T, "src/scripts/same.ts"]),
    ["src/scripts/d.ts", "src/scripts/new.ts", T],
  );
});

test("all lines of a ported module are new, also when it looks like its Lua script", (t) => {
  const { commit, first, find } = createRepository(t, {
    "squirrel_madness/scripts/util/c.lua": LINES,
    "squirrel_madness/tests/util/c_test.lua": "test();\n",
  });
  commit({
    "squirrel_madness/scripts/util/c.lua": undefined,
    [T]: LINES,
    "squirrel_madness/tests/util/c_test.lua": undefined,
    "src/tests/util/c_test.ts": "test();\n",
  });
  const changes = find(first);
  assert.deepEqual(changes[T], [1, 2, 3, 4, 5]);
  assert.deepEqual(scriptsToTest(Object.keys(changes), [A, T]), [T]);
});

test("a passed script gets one line, and more only when there is something to know", () => {
  const passed = `PASS 95 % (95 of 100 changes noticed) ${NODE_A}`;
  assert.deepEqual(judge({ ...result(95), file: NODE_A }).lines, [passed]);
  assert.deepEqual(judge({ ...result(95), file: NODE_A, timedOut: 3 }).lines, [
    passed,
    "  3 changes only ran into the time limit, so the real score can be lower",
  ]);
  assert.equal(judge({ ...result(95), file: TOOL_A, timedOut: 3 }).lines.length, 2);
  // Here, a second run has already checked them.
  assert.deepEqual(judge({ ...result(95), file: T, timedOut: 3 }).lines, [
    `PASS 95 % (95 of 100 changes noticed) ${T}`,
  ]);
  assert.deepEqual(judge({ ...result(95), file: T, untranslatable: [{ line: 3 }, { line: 12 }] }).lines, [
    `PASS 95 % (95 of 100 changes noticed) ${T}`,
    "  2 changes do not count, because TypeScriptToLua cannot translate them. They are in line 3, 12",
  ]);
  assert.equal(judge({ ...result(95), file: T, untranslatable: [] }).lines.length, 1);
  assert.deepEqual(judge(result(80), { score: 70, reason: "Harmless." }).lines, [
    `PASS 80 % (80 of 100 changes noticed) ${A}`,
  ]);
  assert.deepEqual(judge(result(70), { score: 70, reason: "Harmless." }).lines, [
    `PASS 70 % (70 of 100 changes noticed) ${A}`,
    "  Below 80 %, but the baseline has a reason: Harmless.",
  ]);
});

test("a failed script names removed code as removed", async () => {
  assert.deepEqual(judge({ ...result(50), survivors: [{ ...survivor, replacement: "" }] }).lines, [
    `FAIL 50 % (50 of 100 changes noticed) ${A}`,
    "  No test notices these changes:",
    `  ${A}:7  if a == nil then  "==" -> removed`,
  ]);
});

// Runs the check without a real measurement. `results` holds the results of each script.
// Like the real ones, the run of the TypeScript modules returns only the results that it has, and the run of the Node scripts throws an
// error.
async function runCheck(
  args: string[],
  changes: Changes,
  results: Record<string, Measured | undefined> = {},
  baseline: Record<string, Excuses> = {},
  options: Options = {},
) {
  const log: unknown[] = [];
  const measured: (string | string[])[] = [];
  const found = (files: string[]) => files.flatMap((file) => results[file] ?? []);
  const measureTs = async (files: string[]) => {
    measured.push(files);
    return found(files);
  };
  const measureNode = async (files: string[]) => {
    measured.push(files);
    if (!files.every((file) => results[file])) throw new Error("Stryker failed");
    return found(files);
  };
  const measureTool = async ([file = ""]: string[]) => {
    measured.push(["tool", file]);
    const [measurement] = found([file]);
    if (!measurement) throw new Error("The tool has no test");
    return [measurement];
  };
  const find = (since?: string) => {
    if (since === "wrong") throw new Error("no such commit");
    return since === undefined ? changes : { ...changes, [T]: [7] };
  };
  const write = (text: unknown) => log.push(text);
  const exitCode = await main(args, {
    find,
    modScripts: [A, B, T, U],
    nodeScripts: [NODE_A, NODE_B],
    tools: [TOOL_A, TOOL_B],
    readBaseline: () => baseline,
    measureTs,
    measureNode,
    measureTool,
    hash: () => "same",
    out: { log: write, error: write },
    ...options,
  });
  return { exitCode, measured, output: log.join("\n") };
}

test("the check measures the changed scripts and passes when all of them pass", async () => {
  const { exitCode, measured, output } = await runCheck(
    [],
    { [A]: [8], [B]: [] },
    { [A]: result(95), [B]: { ...result(80), file: B } },
  );
  assert.equal(exitCode, 0);
  assert.deepEqual(measured, [[A, B]]);
  assert.equal(
    output,
    [
      "Mutation check of 2 scripts:",
      `  ${A}`,
      `  ${B}`,
      `PASS 95 % (95 of 100 changes noticed) ${A}`,
      "  Your changed lines: 100 % (1 of 1)",
      `PASS 80 % (80 of 100 changes noticed) ${B}`,
      "Mutation check: 2 scripts, 0 failed (target: 80 %)",
    ].join("\n"),
  );
});

test("a run without a result fails the check, and the other scripts are still measured", async () => {
  const { exitCode, measured, output } = await runCheck([], { [A]: [], [B]: [] }, { [B]: { ...result(95), file: B } });
  assert.equal(exitCode, 1);
  assert.deepEqual(measured, [[A, B]]);
  assert.match(
    output,
    new RegExp(`\nERROR no result, see the output above: ${A}\nPASS .*\nMutation check: 2 scripts, 1 failed`),
  );
});

test("one weak script or one weak change fails the check", async () => {
  assert.equal((await runCheck([], { [A]: [] }, { [A]: result(79.9) })).exitCode, 1);
  assert.equal((await runCheck([], { [A]: [7] }, { [A]: { ...result(95), ...linesOf(7) } })).exitCode, 1);
});

test("the check uses the reason in the baseline", async () => {
  assert.equal(
    (await runCheck([], { [A]: [] }, { [A]: result(70) }, { [A]: { score: 70, reason: "Harmless." } })).exitCode,
    0,
  );
});

test("without a changed script the check passes and measures nothing", async () => {
  assert.deepEqual(await runCheck([], { "README.md": [1] }), {
    exitCode: 0,
    measured: [],
    output: "Mutation check: no script changed",
  });
});

test("with files as arguments the check measures only those", async () => {
  assert.deepEqual((await runCheck([B], { [A]: [8] }, { [B]: { ...result(95), file: B } })).measured, [[B]]);
});

test("--list prints the changed scripts as JSON and measures nothing", async () => {
  assert.deepEqual(await runCheck(["--list"], { [B]: [1], "README.md": [1] }), {
    exitCode: 0,
    measured: [],
    output: JSON.stringify([B]),
  });
});

const moduleResult = { ...result(95), file: T, ...linesOf(7, 8) };

test("a TypeScript module fails with the survivors in its changed lines, and passes with an excuse for them", async () => {
  const weak = await runCheck(
    [],
    { [T]: [7], [TOOL_A]: [8] },
    { [T]: moduleResult, [TOOL_A]: { ...result(95), file: TOOL_A } },
  );
  assert.equal(weak.exitCode, 1);
  assert.deepEqual(weak.measured, [["tool", TOOL_A], [T]]);
  assert.match(
    weak.output,
    /FAIL 95 % .* src\/scripts\/util\/c\.ts\n  Your changed lines: 0 % \(0 of 1\)\n.*\n  src\/scripts\/util\/c\.ts:7 /,
  );

  const baseline = { [T]: { score: 95, survivors: [{ ...survivor, harmless: "It is never nil." }] } };
  assert.equal((await runCheck([], { [T]: [7] }, { [T]: moduleResult }, baseline)).exitCode, 0);
  assert.equal((await runCheck([], { [T]: [] }, { [T]: { ...moduleResult, score: 79.9 } })).exitCode, 1);
});

test("--since selects the changes after the commit, also for --list and for named scripts, whose changed lines are judged", async () => {
  const { exitCode, measured, output } = await runCheck(["--since", "abc"], {}, { [T]: moduleResult });
  assert.deepEqual([exitCode, measured], [1, [[T]]]);
  assert.match(output, /^Changes after the commit abc count\nMutation check of 1 scripts:/);

  assert.deepEqual(await runCheck(["--since", "abc", "--list"], {}), {
    exitCode: 0,
    measured: [],
    output: JSON.stringify([T]),
  });
  assert.deepEqual(await runCheck(["--list-node", "--since", "abc"], {}), { exitCode: 0, measured: [], output: "[]" });

  const named = await runCheck([T, "--since", "abc"], { [A]: [8] }, { [T]: moduleResult });
  assert.deepEqual([named.exitCode, named.measured], [1, [[T]]]);
  assert.match(named.output, /Your changed lines: 0 % \(0 of 1\)/);
});

test("a wrong or missing commit and an unknown option are errors, and nothing is measured", async () => {
  const cases: [string[], RegExp][] = [
    [["--since", "wrong"], /^Error: no such commit$/],
    [["--since", "wrong", "--list"], /^Error: no such commit$/],
    [["--since"], /^Error: .*--since.* missing/],
    [["--sinse", "abc"], /^Error: Unknown option '--sinse'/],
    [["--since", "abc", "--since", "abc"], /^Error: Give --since only once$/],
    [["--list", "--list-node"], /^Error: Give only one of --list and --list-node$/],
    [["--list", A], /^Error: --list and --list-node take no script$/],
    [["--list-node", A], /take no script$/],
    [["--", "--since", "abc"], /^Error: --since is not the path of a script\./],
  ];
  for (const [args, message] of cases) {
    const { exitCode, measured, output } = await runCheck(args, { [A]: [8] }, { [A]: result(95) });
    assert.deepEqual([exitCode, measured], [1, []], args.join(" "));
    assert.match(output, message);
  }
});

test("an error in the run of one script does not hide the results of the others", async () => {
  const { exitCode, output } = await runCheck(
    [TOOL_A, T],
    {},
    {
      get [TOOL_A](): Measured {
        throw new Error("The report is broken");
      },
      [T]: moduleResult,
    },
  );
  assert.equal(exitCode, 1);
  assert.match(
    output,
    new RegExp(
      `The report is broken\nERROR no result, .*: ${TOOL_A}\nPASS .* ${T}\nMutation check: 2 scripts, 1 failed`,
    ),
  );
});

test("a script that changes while the check runs fails, because its changed lines are no longer known", async () => {
  for (const file of [T, NODE_A]) {
    const contents: Record<string, string> = { [TOOL_A]: "old", [file]: "old" };
    const results = {
      [TOOL_A]: { ...result(95), file: TOOL_A },
      get [file]() {
        contents[file] = "new";
        return { ...result(95), file };
      },
    };
    const { exitCode, output } = await runCheck(
      [TOOL_A, file],
      {},
      results,
      {},
      { hash: (source) => contents[source]! },
    );
    assert.equal(exitCode, 1);
    assert.match(
      output,
      new RegExp(
        `\nPASS .* ${TOOL_A}\nERROR the script or a test changed during the check, so run it again: ${file}\n`,
      ),
    );
  }
});

test("a script that changes after its own run fails too", async () => {
  const contents: Record<string, string> = { [TOOL_A]: "old", [TOOL_B]: "old", [T]: "old" };
  const results = {
    [TOOL_A]: { ...result(95), file: TOOL_A },
    get [TOOL_B]() {
      contents[TOOL_A] = "new";
      contents[T] = "new";
      return { ...result(95), file: TOOL_B };
    },
    get [T]() {
      contents[T] = "old";
      return { ...result(95), file: T };
    },
  };
  const { exitCode, output } = await runCheck(
    [TOOL_A, TOOL_B, T],
    {},
    results,
    {},
    { hash: (source) => contents[source]! },
  );
  assert.equal(exitCode, 1);
  assert.match(
    output,
    new RegExp(
      `\nERROR .* run it again: ${TOOL_A}\nPASS .* ${TOOL_B}\nERROR .* run it again: ${T}\nMutation check: 3 scripts, 2 failed`,
    ),
  );
});

test("the hash of a script changes with the script and its tests, and for a Node script with each Node test", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hash-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  };
  write("tools/tests/data/a.json", "1");
  const cases: [string, string[]][] = [
    [T, ["src/tests/util/c_test.ts"]],
    [A, [A_TEST]],
    [NODE_A, ["tools/tests/a.test.js", "tools/tests/data/a.json"]],
    [TOOL_B, ["tooling/tests/mutation-b.test.ts"]],
  ];
  for (const [script, others] of cases) {
    write(script, "1");
    const seen = new Set([hashSources(script, root)]);
    assert.ok(seen.has(hashSources(script, root)));
    for (const file of [script, ...others]) {
      write(file, "2");
      seen.add(hashSources(script, root));
    }
    assert.equal(seen.size, 2 + others.length);
    write("README.md", script);
    assert.ok(seen.has(hashSources(script, root)));
  }
});

test("after a signal the check starts no other run, and judges nothing", async () => {
  const stop = new AbortController();
  const results = {
    get [TOOL_A]() {
      stop.abort();
      return { ...result(95), file: TOOL_A };
    },
    [TOOL_B]: { ...result(95), file: TOOL_B },
    ...nodeResults,
  };
  const { exitCode, measured, output } = await runCheck(
    [TOOL_A, TOOL_B, NODE_A],
    {},
    results,
    {},
    { signal: stop.signal },
  );
  assert.deepEqual([exitCode, measured], [1, [["tool", TOOL_A]]]);
  assert.doesNotMatch(output, /PASS|failed/);
});

test("the runs get the signal, so that it can stop them", async () => {
  const { signal } = new AbortController();
  const signals: AbortSignal[] = [];
  const run = async (_: string[], options: { signal: AbortSignal }) => {
    signals.push(options.signal);
    return [];
  };
  const runs = { measureTs: run, measureNode: run, measureTool: run };
  await runCheck([T, NODE_A, TOOL_A], {}, {}, {}, { ...runs, signal });
  assert.deepEqual(signals, [signal, signal, signal]);
});

const nodeResults = { [NODE_A]: { ...result(95), file: NODE_A }, [NODE_B]: { ...result(85), file: NODE_B } };

test("a changed Node script or Node test selects all Node scripts, and one run measures them", async () => {
  for (const file of [NODE_A, "scripts/deleted.js", "tools/tests/any.test.js", "tools/tests/data/example.json"]) {
    const { exitCode, measured } = await runCheck([], { [file]: [] }, nodeResults);
    assert.deepEqual([exitCode, measured], [0, [[NODE_A, NODE_B]]], file);
  }
});

test("other changed files select no Node script", async () => {
  const changes = {
    "scripts/a.sh": [1],
    "tools/dashboard/a.js": [1],
    "docs/scripts/a.js": [1],
    "docs/tools/tests/a.js": [1],
    "scripts/a.json": [1],
    "package.json": [1],
  };
  assert.deepEqual((await runCheck([], changes)).measured, []);
});

test("a changed module measures no Node script", async () => {
  assert.deepEqual((await runCheck([], { [A]: [8] }, { [A]: result(95) })).measured, [[A]]);
});

test("a weak Node script or a weak change in it fails the check and names the survivors", async () => {
  const weakScript = await runCheck(
    [],
    { [NODE_A]: [] },
    { ...nodeResults, [NODE_A]: { ...result(79.9), file: NODE_A } },
  );
  assert.equal(weakScript.exitCode, 1);
  assert.match(
    weakScript.output,
    /FAIL 79\.9 % .* scripts\/a\.js\n.*\n  scripts\/a\.js:7 .*"==" -> "<="\nPASS .* scripts\/b\.js/,
  );

  const weakChange = await runCheck(
    [],
    { [NODE_A]: [7] },
    { ...nodeResults, [NODE_A]: { ...result(95), file: NODE_A, ...linesOf(7) } },
  );
  assert.equal(weakChange.exitCode, 1);
  assert.match(weakChange.output, /changed lines: 0 % \(0 of 1\)\n.*\n  scripts\/a\.js:7 /);
});

test("the baseline can excuse a Node script too", async () => {
  const results = { [NODE_A]: { ...result(70), file: NODE_A } };
  assert.equal((await runCheck([NODE_A], {}, results)).exitCode, 1);
  assert.equal((await runCheck([NODE_A], {}, results, { [NODE_A]: { score: 70, reason: "Harmless." } })).exitCode, 0);
});

test("a single Node script can be checked by name, also with a path as Windows completes it", async () => {
  for (const name of [NODE_A, "./scripts/a.js", ".\\scripts\\a.js"]) {
    const { exitCode, measured } = await runCheck([name], { [NODE_B]: [1] }, nodeResults);
    assert.deepEqual([exitCode, measured], [0, [[NODE_A]]], name);
  }
});

test("where no module can be measured, the check still judges the Node scripts, but fails", async () => {
  const { exitCode, output } = await runCheck([], { [A]: [], [NODE_A]: [] }, nodeResults);
  assert.equal(exitCode, 1);
  assert.match(
    output,
    /\nERROR no result, see the output above: .*a\.ts\nPASS .* scripts\/a\.js\nPASS .* scripts\/b\.js\nMutation check: 3 scripts, 1 failed/,
  );
});

test("when the run of the Node scripts fails, each of them has no result, and the modules are still judged", async () => {
  const { exitCode, output } = await runCheck([], { [A]: [], [NODE_A]: [] }, { [A]: result(95) });
  assert.equal(exitCode, 1);
  assert.match(
    output,
    /Stryker failed\nPASS .*a\.ts\nERROR no result, .*: scripts\/a\.js\nERROR no result, .*: scripts\/b\.js\nMutation check: 3 scripts, 2 failed/,
  );
});

const toolResults = { [TOOL_A]: { ...result(95), file: TOOL_A }, [TOOL_B]: { ...result(85), file: TOOL_B } };

test("each changed tool has its own run, and no other tool or Node script is measured", async () => {
  const one = await runCheck([], { [TOOL_B]: [1] }, toolResults);
  assert.deepEqual([one.exitCode, one.measured], [0, [["tool", TOOL_B]]]);
  const both = await runCheck(
    [],
    { "tooling/tests/a.test.ts": [], [TOOL_B]: [1], [A]: [] },
    { ...toolResults, [A]: result(95) },
  );
  assert.deepEqual([both.exitCode, both.measured], [0, [["tool", TOOL_A], ["tool", TOOL_B], [A]]]);
  assert.match(both.output, /\nMutation check: 3 scripts, 0 failed \(target: 80 %\)$/);
});

test("a weak tool or a weak change in it fails the check, and the baseline can excuse it", async () => {
  const weak = { [TOOL_A]: { ...toolResults[TOOL_A], score: 79.9 } };
  assert.match(
    (await runCheck([], { [TOOL_A]: [] }, weak)).output,
    /FAIL 79\.9 % .* tooling\/a\.ts\n.*\n  tooling\/a\.ts:7 .*\nMutation check: 1 scripts, 1 failed/,
  );
  assert.equal(
    (await runCheck([], { [TOOL_A]: [] }, weak, { [TOOL_A]: { score: 79.9, reason: "Harmless." } })).exitCode,
    0,
  );

  const change = { [TOOL_A]: { ...toolResults[TOOL_A], ...linesOf(7) } };
  assert.equal((await runCheck([], { [TOOL_A]: [7] }, change)).exitCode, 1);
  const baseline = { [TOOL_A]: { score: 95, survivors: [{ ...survivor, harmless: "It is never nil." }] } };
  assert.equal((await runCheck([], { [TOOL_A]: [7] }, change, baseline)).exitCode, 0);
});

test("a tool without a result fails the check, and the other tools are still measured", async () => {
  const { exitCode, measured, output } = await runCheck(
    [],
    { [TOOL_A]: [], [TOOL_B]: [] },
    { [TOOL_B]: toolResults[TOOL_B] },
  );
  assert.deepEqual(
    [exitCode, measured],
    [
      1,
      [
        ["tool", TOOL_A],
        ["tool", TOOL_B],
      ],
    ],
  );
  assert.match(
    output,
    /The tool has no test\nERROR no result, .*: tooling\/a\.ts\nPASS .* tooling\/mutation\/b\.ts\nMutation check: 2 scripts, 1 failed/,
  );
});

test("a tool can be checked by name, also with a path as Windows completes it", async () => {
  const { exitCode, measured } = await runCheck([".\\tooling\\mutation\\b.ts"], { [TOOL_A]: [1] }, toolResults);
  assert.deepEqual([exitCode, measured], [0, [["tool", TOOL_B]]]);
});

test("the check prints which changed files of the tools it does not measure, but not when the scripts are named", async () => {
  const changes = { "tooling/gone.ts": [] };
  const { exitCode, output } = await runCheck([], changes);
  assert.deepEqual(
    [exitCode, output],
    [0, "Not measured, because the tool is deleted: tooling/gone.ts\nMutation check: no script changed"],
  );
  assert.doesNotMatch((await runCheck([TOOL_A], changes, toolResults)).output, /Not measured/);
});

test("--list-node also prints the changed tools, because they need no Factorio either", async () => {
  assert.equal(
    (await runCheck(["--list-node"], { [TOOL_B]: [1], "tooling/gone.ts": [] })).output,
    JSON.stringify([TOOL_B]),
  );
  assert.equal(
    (await runCheck(["--list-node"], { [TOOL_B]: [1], [NODE_A]: [1] })).output,
    JSON.stringify([NODE_A, NODE_B, TOOL_B]),
  );
  assert.equal((await runCheck(["--list"], { [TOOL_B]: [1] })).output, "[]");
});

test("--list leaves out the Node scripts, because CI starts a job with Factorio for each script in the list", async () => {
  assert.equal((await runCheck(["--list"], { [A]: [1], [NODE_A]: [1] })).output, JSON.stringify([A]));
});

test("--list-node prints all Node scripts as JSON when one of them or a Node test changed, and measures nothing", async () => {
  for (const file of [NODE_A, "scripts/deleted.js", "tools/tests/any.test.js"]) {
    assert.deepEqual(
      await runCheck(["--list-node"], { [A]: [1], [file]: [] }),
      { exitCode: 0, measured: [], output: JSON.stringify([NODE_A, NODE_B]) },
      file,
    );
  }
});

test("--list-node prints an empty list when only other files changed, so that CI starts no job", async () => {
  assert.deepEqual(await runCheck(["--list-node"], { [A]: [1], "package.json": [1] }), {
    exitCode: 0,
    measured: [],
    output: "[]",
  });
});

test("the Node scripts from the list are measured in one run, and their changed lines are judged", async () => {
  const { exitCode, measured, output } = await runCheck([NODE_A, NODE_B], { [A]: [8], [NODE_A]: [7] }, nodeResults);
  assert.equal(exitCode, 1);
  assert.deepEqual(measured, [[NODE_A, NODE_B]]);
  assert.match(output, /FAIL 95 % .*\n  Your changed lines: 75 % \(3 of 4\)/);
});

test("one run measures all changed TypeScript modules, and one without a result does not hide the others", async () => {
  const both = { [T]: moduleResult, [U]: { ...result(85), file: U } };
  const good = await runCheck(
    [],
    { [TOOL_A]: [], [T]: [], "src/tests/d_test.ts": [1] },
    { ...both, [TOOL_A]: { ...result(95), file: TOOL_A } },
  );
  assert.deepEqual(
    [good.exitCode, good.measured],
    [
      0,
      [
        ["tool", TOOL_A],
        [T, U],
      ],
    ],
  );

  const { exitCode, output } = await runCheck([T, U], {}, { [U]: both[U] });
  assert.equal(exitCode, 1);
  assert.match(output, new RegExp(`\nERROR no result, .*: ${T}\nPASS .* ${U}\nMutation check: 2 scripts, 1 failed`));
});

test("a file that no run can measure fails the check, and the output says why", async () => {
  const { exitCode, measured, output } = await runCheck(["scripts/a.sh", T], {}, { [T]: moduleResult });
  assert.deepEqual([exitCode, measured], [1, [[T]]]);
  assert.match(
    output,
    /\nscripts\/a\.sh is no TypeScript module, Node script, or tool\nERROR no result, .*: scripts\/a\.sh\nPASS /,
  );
});

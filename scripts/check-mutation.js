// Runs the mutation tests of each script that changed since the branch left main, and fails when the score of the
// whole script, or of only its changed lines, is below the target: `check-mutation.js [option]... [script]...`.
// Changes that are not committed yet count too, and so do changed test files. With files as arguments, it tests only those.
//
//   --since <commit>  Changes after this commit count, also when they are pushed already.
//   --list            Only prints the changed scripts of the mod as JSON, in Lua and TypeScript, for GitHub Actions.
//   --list-node       Only prints what needs no Factorio as JSON: all Node scripts, or none when the change does not need them,
//                     and the changed tools in tooling/.
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { parseArgs } = require("node:util");
const { BASELINE, TARGET, findHarmless, listModScripts } = require("./mutation-baseline.js");
const { listNodeScripts, listTools, measureNodeScripts, measureTools, measureTypeScript, normalize, runGit, testOf } = require("./test-mutation.js");
const { runChild, runStoppable } = require("../tooling/stoppable.ts");

const ROOT = path.join(__dirname, "..");
// A change to one of these files selects all Node scripts, because the name of a Node test does not always say which scripts it tests.
const NODE_CODE = /^(scripts\/[^/]+\.js$|tools\/tests\/)/;

// The names of the tests of a script. While the mod is mixed, its test can be in the other language.
const TEST = /^(?:squirrel_madness|src)\/tests\/(.*)_test\.(?:lua|ts)$/;

function scriptsToTest(changed, scripts) {
  const names = changed.flatMap((file) => {
    const test = TEST.exec(file);
    return test ? [`squirrel_madness/scripts/${test[1]}.lua`, `src/scripts/${test[1]}.ts`] : [file];
  });
  return scripts.filter((file) => names.includes(file));
}

// Returns the tools that changed, or whose own test changed, and a note for each other changed TypeScript file in tooling/, so that
// no such file is left out silently. Files in other languages have no mutation tests.
function toolsToTest(changed, tools) {
  const files = changed.filter((file) => /^tooling\/.+(?<!\.d)\.ts$/.test(file));
  const isOfTool = (file) => tools.some((tool) => file === tool || file === testOf(tool));
  return {
    selected: tools.filter((tool) => files.includes(tool) || files.includes(testOf(tool))),
    notes: files.filter((file) => !isOfTool(file)).map((file) =>
      `Not measured, because ${file.startsWith("tooling/tests/") ? "no tool has the name of this test" : "the tool is deleted"}: ${file}`),
  };
}

// Returns the numbers of the new and changed lines of each file, from the output of `git diff --unified=0`.
function parseChangedLines(diff) {
  const changed = {};
  let file;
  for (const row of diff.split("\n")) {
    if (row.startsWith("+++ ")) file = row.slice("+++ b/".length).trimEnd();
    const hunk = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/.exec(row);
    if (!hunk) continue;
    changed[file] ??= [];
    for (let i = 0; i < Number(hunk[2] ?? 1); i += 1) changed[file].push(Number(hunk[1]) + i);
  }
  return changed;
}

const readFile = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");

// Returns the commit after which the changes count. A wrong commit must never look like a branch without changes.
function findBase(since, git) {
  if (since === undefined) return git("merge-base", "HEAD", "origin/main").trim();
  let commit;
  try {
    commit = git("rev-parse", "--quiet", "--verify", `${since}^{commit}`).trim();
  } catch (cause) {
    throw new Error(`--since ${since}: this repository has no such commit`, { cause });
  }
  try {
    git("merge-base", "--is-ancestor", commit, "HEAD");
  } catch (cause) {
    throw new Error(`--since ${since}: HEAD does not contain this commit. After a rebase, look up its new hash with git log`, { cause });
  }
  return commit;
}

// Returns the changed files, each with the numbers of its changed lines.
function findChanges(since, git = runGit, read = readFile) {
  const base = findBase(since, git);
  const changes = {};
  // One diff for each language, because all lines of a module are new after its port, also when it looks like a renamed Lua script.
  for (const files of ["*.ts", ":(exclude)*.ts"]) {
    // With fixed options, because the settings of the user can change the format.
    const diff = git("-c", "core.quotePath=false", "diff", "--unified=0", "--inter-hunk-context=0", "--find-renames", "--no-color", "--no-ext-diff", "--src-prefix=a/", "--dst-prefix=b/", base, "--", files);
    Object.assign(changes, parseChangedLines(diff));
  }
  // The diff has no new lines for a deleted or only renamed file, but the scripts that a deleted test covered can be weaker without it.
  for (const file of git("diff", "--name-only", "--no-renames", "-z", base).split("\0").filter(Boolean)) {
    changes[file] ??= [];
  }
  for (const file of git("ls-files", "--others", "--exclude-standard", "-z").split("\0").filter(Boolean)) {
    changes[file] = /\.(lua|ts|js)$/.test(file) ? read(file).split("\n").map((_, i) => i + 1) : [];
  }
  return changes;
}

function describe(file, { line, code, original, replacement }) {
  return `${file}:${line}  ${code}  ${JSON.stringify(original)} -> ${replacement === "" ? "removed" : JSON.stringify(replacement)}`;
}

// Scores a part of the changes. Survivors that the baseline calls harmless do not count.
function scorePart(survivors, total, entry) {
  const harmless = survivors.filter((survivor) => findHarmless(entry, survivor));
  const missed = survivors.filter((survivor) => !harmless.includes(survivor));
  const mutants = total - harmless.length;
  const noticed = mutants - missed.length;
  return { harmless, missed, mutants, noticed, score: mutants === 0 ? 100 : Math.floor((noticed * 1000) / mutants) / 10 };
}

// Scores the changes that touch a changed line, and those that start in one. Without the second score, well tested changes of a long
// expression could hide a new line in it that no test checks.
// A result of a Lua script holds only the first line of each change, because all its changes are short.
function scoreChange({ survivors, mutantLines, changeLines = mutantLines.map((line) => [line]) }, entry, changedLines) {
  const isChanged = (lines) => lines.some((line) => changedLines.includes(line));
  const touching = scorePart(survivors.filter(({ line, lines = [line] }) => isChanged(lines)), changeLines.filter(isChanged).length, entry);
  const starting = scorePart(survivors.filter(({ line }) => isChanged([line])), mutantLines.filter((line) => isChanged([line])).length, entry);
  const lines = [];
  if (touching.mutants > 0) lines.push(`  Your changed lines: ${touching.score} % (${touching.noticed} of ${touching.mutants})`);
  if (starting.mutants > 0 && starting.mutants < touching.mutants) {
    lines.push(`  Only changes that start in them: ${starting.score} % (${starting.noticed} of ${starting.mutants})`);
  }
  return { passed: touching.score >= TARGET && starting.score >= TARGET, lines, harmless: touching.harmless, missed: touching.missed };
}

// Returns why the score can say too little.
function listDoubts({ file, timedOut, untranslatable = [] }) {
  const lines = [];
  // For a TypeScript module of the mod, a second run with more time has already checked them.
  if (timedOut > 0 && !file.startsWith("src/")) lines.push(`  ${timedOut} changes only ran into the time limit, so the real score can be lower`);
  if (untranslatable.length > 0) {
    lines.push(`  ${untranslatable.length} changes do not count, because TypeScriptToLua cannot translate them. They are in line ${untranslatable.map(({ line }) => line).join(", ")}`);
  }
  return lines;
}

// `entry` is the entry of the script in the baseline.
function judge(result, entry, changedLines = []) {
  const { file, score, mutants, noticed, survivors } = result;
  const excused = Boolean(entry?.reason) && score >= entry.score;
  const scriptPassed = score >= TARGET || excused;
  const change = scoreChange(result, entry, changedLines);
  const passed = scriptPassed && change.passed;
  const lines = [`${passed ? "PASS" : "FAIL"} ${score} % (${noticed} of ${mutants} changes noticed) ${file}`, ...change.lines];
  for (const survivor of change.harmless) lines.push(`  ${describe(file, survivor)}  harmless: ${findHarmless(entry, survivor)}`);
  if (excused && score < TARGET) lines.push(`  Below ${TARGET} %, but the baseline has a reason: ${entry.reason}`);
  lines.push(...listDoubts(result));
  if (!passed) {
    lines.push("  No test notices these changes:");
    // When only the changed lines are too weak, the other survivors are not part of the problem.
    for (const survivor of scriptPassed ? change.missed : survivors) lines.push(`  ${describe(file, survivor)}`);
  }
  return { passed, lines };
}

// Runs the mutation tests of a Lua script and returns its results, or undefined when the run failed.
async function measureLuaScript(file, { root = ROOT, spawn = runChild, signal } = {}) {
  const name = file.replace(/^squirrel_madness\/scripts\//, "").replace(/\.lua$/, "").replaceAll("/", "-");
  const { status } = await spawn("bash", ["scripts/test-mutation.sh", file], { cwd: root, stdio: "inherit" }, signal);
  // After a failed run, the file can hold older results.
  return status === 0 ? JSON.parse(fs.readFileSync(path.join(root, "mutation-reports", `${name}.json`), "utf8")) : undefined;
}

// Returns the tests of a script. For a Node script, these are all Node tests.
function listTests(file, root) {
  if (file.startsWith("tooling/")) return [testOf(file)];
  const name = /^(?:squirrel_madness|src)\/scripts\/(.*)\.(?:lua|ts)$/.exec(file)?.[1];
  if (name !== undefined) return [`squirrel_madness/tests/${name}_test.lua`, `src/tests/${name}_test.ts`];
  return fs.readdirSync(path.join(root, "tools/tests"), { recursive: true }).map((test) => `tools/tests/${test}`);
}

// Returns a hash of a script and of its tests.
function hashSources(file, root = ROOT) {
  const hash = createHash("sha256");
  for (const source of [file, ...listTests(file, root)]) {
    const isFile = fs.statSync(path.join(root, source), { throwIfNoEntry: false })?.isFile();
    hash.update(`${source} ${isFile}\n`);
    if (isFile) hash.update(fs.readFileSync(path.join(root, source)));
  }
  return hash.digest("hex");
}

// Returns the verdict of each script. One run measures all TypeScript modules, and one all Node scripts, because this is faster than
// one run for each. Each tool in tooling/ has its own run, because each has its own tests.
async function judgeScripts(files, changes, baseline, { nodeScripts, tools, measureLua, measureTs, measureNode, measureTool, hash, signal, out }) {
  const nodeFiles = files.filter((file) => nodeScripts.includes(file));
  const modules = files.filter((file) => /^src\/.+\.ts$/.test(file));
  const runs = files.filter((file) => !nodeFiles.includes(file) && !modules.includes(file)).map((file) =>
    tools.includes(file) ? () => measureTool([file], { signal }) : async () => [await measureLua(file, { signal })]);
  if (modules.length > 0) runs.push(() => measureTs(modules, { signal }));
  if (nodeFiles.length > 0) runs.push(() => measureNode(nodeFiles, { signal }));

  const hashes = new Map(files.map((file) => [file, hash(file)]));
  const changed = new Set();
  const results = new Map();
  for (const run of runs) {
    if (signal?.aborted) break;
    try {
      for (const result of await run()) if (result) results.set(result.file, result);
    } catch (error) {
      // The other scripts still get their results.
      out.log(error);
    }
    // All of them each time, because somebody can also change a script before or after its own run.
    for (const file of files) if (hash(file) !== hashes.get(file)) changed.add(file);
  }
  return files.map((file) => {
    if (!results.has(file)) return { passed: false, lines: [`ERROR no result, see the output above: ${file}`] };
    // The numbers of the changed lines come from the start of the check.
    if (changed.has(file)) return { passed: false, lines: [`ERROR the script or a test changed during the check, so run it again: ${file}`] };
    return judge(results.get(file), baseline[file], changes[file]);
  });
}

// Returns the exit code.
async function check(files, changes, baseline, options) {
  const { out, signal } = options;
  out.log(files.length === 0 ? "Mutation check: no script changed" : `Mutation check of ${files.length} scripts:\n  ${files.join("\n  ")}`);

  const verdicts = await judgeScripts(files, changes, baseline, options);
  if (signal?.aborted) return 1;
  // At the end, because the output of the runs is long.
  for (const { lines } of verdicts) out.log(lines.join("\n"));
  const failed = verdicts.filter(({ passed }) => !passed).length;
  if (files.length > 0) out.log(`Mutation check: ${files.length} scripts, ${failed} failed (target: ${TARGET} %)`);
  return failed > 0 ? 1 : 0;
}

const loadBaseline = () => JSON.parse(fs.readFileSync(BASELINE, "utf8"));

const OPTIONS = { since: { type: "string", multiple: true }, list: { type: "boolean" }, "list-node": { type: "boolean" } };

function readArguments(args) {
  const { values, positionals: named } = parseArgs({ args, options: OPTIONS, allowPositionals: true });
  const { since = [], list = false, "list-node": listNode = false } = values;
  if (since.length > 1) throw new Error("Give --since only once");
  if (list && listNode) throw new Error("Give only one of --list and --list-node");
  if ((list || listNode) && named.length > 0) throw new Error("--list and --list-node take no script");
  const option = named.find((name) => name.startsWith("-"));
  if (option !== undefined) throw new Error(`${option} is not the path of a script. Give the options without -- before them`);
  return { since: since[0], list, listNode, named: named.map(normalize) };
}

// Returns the exit code. The signal stops the check.
async function main(args, {
  find = findChanges, modScripts = listModScripts(), nodeScripts = listNodeScripts(), tools = listTools(), readBaseline = loadBaseline,
  measureLua = measureLuaScript, measureTs = measureTypeScript, measureNode = measureNodeScripts, measureTool = measureTools,
  hash = hashSources, signal, out = console,
} = {}) {
  let options, changes;
  try {
    options = readArguments(args);
    changes = find(options.since);
  } catch (error) {
    out.error(`Error: ${error.message}`);
    return 1;
  }
  const { since, list, listNode, named } = options;
  const changedMod = scriptsToTest(Object.keys(changes), modScripts);
  const changedNode = Object.keys(changes).some((file) => NODE_CODE.test(file)) ? nodeScripts : [];
  const changedTools = toolsToTest(Object.keys(changes), tools);
  const withoutGame = [...changedNode, ...changedTools.selected];
  if (list || listNode) {
    out.log(JSON.stringify(list ? changedMod : withoutGame));
    return 0;
  }
  if (since !== undefined) out.log(`Changes after the commit ${since} count`);
  if (named.length === 0) for (const note of changedTools.notes) out.log(note);
  const files = named.length > 0 ? named : [...changedMod, ...withoutGame];
  return check(files, changes, readBaseline(), { nodeScripts, tools, measureLua, measureTs, measureNode, measureTool, hash, signal, out });
}

module.exports = { findChanges, hashSources, judge, main, measureLuaScript, parseChangedLines, scriptsToTest, toolsToTest };

if (require.main === module) runStoppable((signal) => main(process.argv.slice(2), { signal }), "Mutation check: stopped, no result");

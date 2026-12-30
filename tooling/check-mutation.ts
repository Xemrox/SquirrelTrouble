// Runs the mutation tests of each script that changed since the branch left main, and fails when the score of the
// whole script, or of only its changed lines, is below the target: `pnpm run check:mutation [option]... [script]...`.
// Changes that are not committed yet count too, and so do changed test files. With files as arguments, it tests only those.
//
//   --since <commit>  Changes after this commit count, also when they are pushed already.
//   --list            Only prints the changed modules of the mod as JSON, for GitHub Actions.
//   --list-node       Only prints what needs no Factorio as JSON: all Node scripts, or none when the change does not need them,
//                     and the changed tools in tooling/.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { BASELINE, TARGET, findHarmless, listModScripts, type Entry } from "./mutation-baseline.ts";
import type { Results, Survivor } from "./mutation-results.ts";
import { runStoppable } from "./stoppable.ts";
import {
  listNodeScripts,
  listTools,
  measureNodeScripts,
  measureTools,
  measureTypeScript,
  normalize,
  runGit,
  testOf,
} from "./test-mutation.ts";

/** The results of a script. Only those of a TypeScript module of the mod say which changes nobody could translate. */
export type Measured = Results & { untranslatable?: { line: number }[] };

type MeasureAll = (files: string[], options: { signal: AbortSignal }) => Promise<Measured[]>;

/** The part of an entry in the baseline that can excuse a script. */
export type Excuses = Partial<Entry> & Pick<Entry, "score">;

/** The numbers of the changed lines of each changed file. */
export type Changes = Record<string, number[]>;

const ROOT = path.join(import.meta.dirname, "..");
// A change to one of these files selects all Node scripts, because the name of a Node test does not always say which scripts it tests.
const NODE_CODE = /^(scripts\/[^/]+\.js$|tools\/tests\/)/;

const TEST = /^src\/tests\/(.*)_test\.ts$/;

export function scriptsToTest(changed: string[], scripts: string[]): string[] {
  const names = changed.map((file) => {
    const test = TEST.exec(file);
    return test ? `src/scripts/${test[1]}.ts` : file;
  });
  return scripts.filter((file) => names.includes(file));
}

/**
 * Returns the tools that changed, or whose own test changed, and a note for each other changed TypeScript file in tooling/, so that
 * no such file is left out silently. Files in other languages have no mutation tests.
 */
export function toolsToTest(changed: string[], tools: string[]): { selected: string[]; notes: string[] } {
  const files = changed.filter((file) => /^tooling\/.+(?<!\.d)\.ts$/.test(file));
  const isOfTool = (file: string) => tools.some((tool) => file === tool || file === testOf(tool));
  return {
    selected: tools.filter((tool) => files.includes(tool) || files.includes(testOf(tool))),
    notes: files
      .filter((file) => !isOfTool(file))
      .map((file) => {
        const reason = file.startsWith("tooling/tests/") ? "no tool has the name of this test" : "the tool is deleted";
        return `Not measured, because ${reason}: ${file}`;
      }),
  };
}

/** Returns the numbers of the new and changed lines of each file, from the output of `git diff --unified=0`. */
export function parseChangedLines(diff: string): Changes {
  const changed: Changes = {};
  let file = "";
  for (const row of diff.split("\n")) {
    if (row.startsWith("+++ ")) file = row.slice("+++ b/".length).trimEnd();
    const hunk = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/.exec(row);
    if (!hunk) continue;
    const lines = (changed[file] ??= []);
    for (let i = 0; i < Number(hunk[2] ?? 1); i += 1) lines.push(Number(hunk[1]) + i);
  }
  return changed;
}

const readFile = (file: string) => fs.readFileSync(path.join(ROOT, file), "utf8");

/** Returns the commit after which the changes count. A wrong commit must never look like a branch without changes. */
function findBase(since: string | undefined, git: typeof runGit): string {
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
    throw new Error(
      `--since ${since}: HEAD does not contain this commit. After a rebase, look up its new hash with git log`,
      { cause },
    );
  }
  return commit;
}

// With fixed options, because the settings of the user can change the format.
const DIFF_OPTIONS =
  "--unified=0 --inter-hunk-context=0 --find-renames --no-color --no-ext-diff --src-prefix=a/ --dst-prefix=b/".split(
    " ",
  );

const splitNames = (output: string) => output.split("\0").filter(Boolean);

/** Returns the changed files, each with the numbers of its changed lines. */
export function findChanges(since?: string, git = runGit, read = readFile): Changes {
  const base = findBase(since, git);
  const changes: Changes = {};
  // One diff for each language, because all lines are new after a port, also when the file looks like the renamed old one.
  for (const files of ["*.ts", ":(exclude)*.ts"]) {
    Object.assign(
      changes,
      parseChangedLines(git("-c", "core.quotePath=false", "diff", ...DIFF_OPTIONS, base, "--", files)),
    );
  }
  // The diff has no new lines for a deleted or only renamed file, but the scripts that a deleted test covered can be weaker without it.
  for (const file of splitNames(git("diff", "--name-only", "--no-renames", "-z", base))) changes[file] ??= [];
  for (const file of splitNames(git("ls-files", "--others", "--exclude-standard", "-z"))) {
    changes[file] = /\.(ts|js)$/.test(file)
      ? read(file)
          .split("\n")
          .map((_, i) => i + 1)
      : [];
  }
  return changes;
}

function describe(file: string, { line, code, original, replacement }: Survivor): string {
  const change = `${JSON.stringify(original)} -> ${replacement === "" ? "removed" : JSON.stringify(replacement)}`;
  return `${file}:${line}  ${code}  ${change}`;
}

/** Scores a part of the changes. Survivors that the baseline calls harmless do not count. */
function scorePart(survivors: Survivor[], total: number, entry: Excuses | undefined) {
  const harmless = survivors.filter((survivor) => findHarmless(entry, survivor));
  const missed = survivors.filter((survivor) => !harmless.includes(survivor));
  const mutants = total - harmless.length;
  const noticed = mutants - missed.length;
  const score = mutants === 0 ? 100 : Math.floor((noticed * 1000) / mutants) / 10;
  return { harmless, missed, mutants, noticed, score };
}

/**
 * Scores the changes that touch a changed line, and those that start in one. Without the second score, well tested changes of a long
 * expression could hide a new line in it that no test checks.
 */
function scoreChange(
  { survivors, mutantLines, changeLines }: Measured,
  entry: Excuses | undefined,
  changedLines: number[],
) {
  const isChanged = (lines: number[]) => lines.some((line) => changedLines.includes(line));
  const touching = scorePart(
    survivors.filter(({ line, lines = [line] }) => isChanged(lines)),
    changeLines.filter(isChanged).length,
    entry,
  );
  const starting = scorePart(
    survivors.filter(({ line }) => isChanged([line])),
    mutantLines.filter((line) => isChanged([line])).length,
    entry,
  );
  const lines = [];
  if (touching.mutants > 0) {
    lines.push(`  Your changed lines: ${touching.score} % (${touching.noticed} of ${touching.mutants})`);
  }
  if (starting.mutants > 0 && starting.mutants < touching.mutants) {
    lines.push(`  Only changes that start in them: ${starting.score} % (${starting.noticed} of ${starting.mutants})`);
  }
  const passed = touching.score >= TARGET && starting.score >= TARGET;
  return { passed, lines, harmless: touching.harmless, missed: touching.missed };
}

/** Returns why the score can say too little. */
function listDoubts({ file, timedOut, untranslatable = [] }: Measured): string[] {
  const lines = [];
  // For a TypeScript module of the mod, a second run with more time has already checked them.
  if (timedOut > 0 && !file.startsWith("src/")) {
    lines.push(`  ${timedOut} changes only ran into the time limit, so the real score can be lower`);
  }
  if (untranslatable.length > 0) {
    const places = untranslatable.map(({ line }) => line).join(", ");
    lines.push(
      `  ${untranslatable.length} changes do not count, because TypeScriptToLua cannot translate them. They are in line ${places}`,
    );
  }
  return lines;
}

interface Verdict {
  passed: boolean;
  lines: string[];
}

/** `entry` is the entry of the script in the baseline. */
export function judge(result: Measured, entry?: Excuses, changedLines: number[] = []): Verdict {
  const { file, score, mutants, noticed, survivors } = result;
  const reason = entry && score >= entry.score ? entry.reason : undefined;
  const scriptPassed = score >= TARGET || Boolean(reason);
  const change = scoreChange(result, entry, changedLines);
  const passed = scriptPassed && change.passed;
  const lines = [
    `${passed ? "PASS" : "FAIL"} ${score} % (${noticed} of ${mutants} changes noticed) ${file}`,
    ...change.lines,
  ];
  for (const survivor of change.harmless) {
    lines.push(`  ${describe(file, survivor)}  harmless: ${findHarmless(entry, survivor)}`);
  }
  if (reason && score < TARGET) lines.push(`  Below ${TARGET} %, but the baseline has a reason: ${reason}`);
  lines.push(...listDoubts(result));
  if (!passed) {
    lines.push("  No test notices these changes:");
    // When only the changed lines are too weak, the other survivors are not part of the problem.
    for (const survivor of scriptPassed ? change.missed : survivors) lines.push(`  ${describe(file, survivor)}`);
  }
  return { passed, lines };
}

/** Returns the tests of a script. For a Node script, these are all Node tests. */
function listTests(file: string, root: string): string[] {
  if (file.startsWith("tooling/")) return [testOf(file)];
  const name = /^src\/scripts\/(.*)\.ts$/.exec(file)?.[1];
  if (name !== undefined) return [`src/tests/${name}_test.ts`];
  return fs
    .readdirSync(path.join(root, "tools/tests"), { recursive: true, encoding: "utf8" })
    .map((test) => `tools/tests/${test}`);
}

/** Returns a hash of a script and of its tests. */
export function hashSources(file: string, root = ROOT): string {
  const hash = createHash("sha256");
  for (const source of [file, ...listTests(file, root)]) {
    const isFile = fs.statSync(path.join(root, source), { throwIfNoEntry: false })?.isFile();
    hash.update(`${source} ${isFile}\n`);
    if (isFile) hash.update(fs.readFileSync(path.join(root, source)));
  }
  return hash.digest("hex");
}

interface Output {
  log: (message: unknown) => void;
  error: (message: string) => void;
}

interface Runs {
  nodeScripts: string[];
  tools: string[];
  measureTs: MeasureAll;
  measureNode: MeasureAll;
  measureTool: MeasureAll;
  hash: (file: string) => string;
  signal: AbortSignal;
  out: Output;
}

/**
 * Returns the verdict of each script. One run measures all TypeScript modules, and one all Node scripts, because this is faster than
 * one run for each. Each tool in tooling/ has its own run, because each has its own tests.
 */
async function judgeScripts(
  files: string[],
  changes: Changes,
  baseline: Record<string, Excuses>,
  { nodeScripts, tools, measureTs, measureNode, measureTool, hash, signal, out }: Runs,
): Promise<Verdict[]> {
  const nodeFiles = files.filter((file) => nodeScripts.includes(file));
  const modules = files.filter((file) => /^src\/.+\.ts$/.test(file));
  const toolFiles = files.filter((file) => tools.includes(file));
  for (const file of files.filter((name) => ![...nodeFiles, ...modules, ...toolFiles].includes(name))) {
    out.log(`${file} is no TypeScript module, Node script, or tool`);
  }
  const runs = toolFiles.map((file) => () => measureTool([file], { signal }));
  if (modules.length > 0) runs.push(() => measureTs(modules, { signal }));
  if (nodeFiles.length > 0) runs.push(() => measureNode(nodeFiles, { signal }));

  const hashes = new Map(files.map((file) => [file, hash(file)]));
  const changed = new Set<string>();
  const results = new Map<string, Measured>();
  for (const run of runs) {
    if (signal.aborted) break;
    try {
      for (const result of await run()) results.set(result.file, result);
    } catch (error) {
      // The other scripts still get their results.
      out.log(error);
    }
    // All of them each time, because somebody can also change a script before or after its own run.
    for (const file of files) if (hash(file) !== hashes.get(file)) changed.add(file);
  }
  return files.map((file) => {
    const result = results.get(file);
    if (!result) return { passed: false, lines: [`ERROR no result, see the output above: ${file}`] };
    // The numbers of the changed lines come from the start of the check.
    if (changed.has(file)) {
      return {
        passed: false,
        lines: [`ERROR the script or a test changed during the check, so run it again: ${file}`],
      };
    }
    return judge(result, baseline[file], changes[file]);
  });
}

/** Returns the exit code. */
async function check(
  files: string[],
  changes: Changes,
  baseline: Record<string, Excuses>,
  options: Runs,
): Promise<number> {
  const { out, signal } = options;
  out.log(
    files.length === 0
      ? "Mutation check: no script changed"
      : `Mutation check of ${files.length} scripts:\n  ${files.join("\n  ")}`,
  );

  const verdicts = await judgeScripts(files, changes, baseline, options);
  if (signal.aborted) return 1;
  // At the end, because the output of the runs is long.
  for (const { lines } of verdicts) out.log(lines.join("\n"));
  const failed = verdicts.filter(({ passed }) => !passed).length;
  if (files.length > 0) {
    out.log(`Mutation check: ${files.length} scripts, ${failed} failed (target: ${TARGET} %)`);
  }
  return failed > 0 ? 1 : 0;
}

const loadBaseline = (): Record<string, Entry> => JSON.parse(fs.readFileSync(BASELINE, "utf8"));

const OPTIONS = {
  since: { type: "string", multiple: true },
  list: { type: "boolean" },
  "list-node": { type: "boolean" },
} as const;

function readArguments(args: string[]) {
  const { values, positionals: named } = parseArgs({ args, options: OPTIONS, allowPositionals: true });
  const { since = [], list = false, "list-node": listNode = false } = values;
  if (since.length > 1) throw new Error("Give --since only once");
  if (list && listNode) throw new Error("Give only one of --list and --list-node");
  if ((list || listNode) && named.length > 0) throw new Error("--list and --list-node take no script");
  const option = named.find((name) => name.startsWith("-"));
  if (option !== undefined) {
    throw new Error(`${option} is not the path of a script. Give the options without -- before them`);
  }
  return { since: since[0], list, listNode, named: named.map(normalize) };
}

/** The tests replace them. The signal stops the check. */
export interface Options extends Partial<Runs> {
  find?: (since: string | undefined) => Changes;
  modScripts?: string[];
  readBaseline?: () => Record<string, Excuses>;
}

/** Returns the exit code. */
export async function main(
  args: string[],
  {
    find = findChanges,
    modScripts = listModScripts(),
    nodeScripts = listNodeScripts(),
    tools = listTools(),
    readBaseline = loadBaseline,
    measureTs = measureTypeScript,
    measureNode = measureNodeScripts,
    measureTool = measureTools,
    hash = hashSources,
    signal = new AbortController().signal,
    out = console,
  }: Options = {},
): Promise<number> {
  let options, changes;
  try {
    options = readArguments(args);
    changes = find(options.since);
  } catch (error) {
    out.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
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
  const runs = { nodeScripts, tools, measureTs, measureNode, measureTool, hash, signal, out };
  return check(files, changes, readBaseline(), runs);
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  void runStoppable((signal) => main(process.argv.slice(2), { signal }), "Mutation check: stopped, no result");
}

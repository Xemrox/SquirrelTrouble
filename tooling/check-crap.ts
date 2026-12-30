// Fails when a function of the mod, in Lua or in TypeScript, is both complex and badly tested: `pnpm run check:crap`.
//
// CRAP = complexity² × (1 − coverage)³ + complexity
//
// `check-crap.ts` reads the coverage of the last `pnpm run test:coverage` and compares the scores with tools/crap-baseline.json.
// Only Lua functions can have an entry there, so no TypeScript function may be above the limit.
// `--update-baseline` writes lower scores into that file and removes functions
// that are no longer above the limit. It refuses when a function is new or worse.
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import luaparse, { type Node } from "luaparse";
import type { MeasuredFunction } from "./functions.ts";
import { DATA } from "./test-factorio.ts";
import { hashCode, type TypeScriptCoverage } from "./typescript-coverage.ts";

export const LIMIT = 15;
const ROOT = path.join(import.meta.dirname, "..");
const SCRIPTS = "squirrel_madness/scripts";
const BASELINE = path.join(ROOT, "tools", "crap-baseline.json");
export const LCOV = path.join(DATA, "script-output/lcov.info");
/** The TypeScript functions with their coverage. `pnpm run test:coverage` writes them, because only it knows the generated Lua code. */
export const TYPESCRIPT = path.join(DATA, "script-output/typescript-functions.json");

const AGAIN = "Run `pnpm run test:coverage` first.";

const BRANCHES = new Set([
  "IfClause",
  "ElseifClause",
  "WhileStatement",
  "RepeatStatement",
  "ForNumericStatement",
  "ForGenericStatement",
  "LogicalExpression",
]);

/** For each file, how often each line ran. */
export type Coverage = Record<string, Map<number, number>>;

interface Score {
  /** How many lines count, and how many of them ran. */
  lines: number;
  hit: number;
  /** The share of the lines that ran, from 0 to 1. */
  coverage: number;
  crap: number;
}

export interface ScoredFunction extends MeasuredFunction, Score {
  /** The name of the function in the baseline. A TypeScript function has none. */
  key?: string;
  /** It shares its lines of the generated Lua code with another function. */
  shared?: boolean;
}

/** Where the messages go. */
export type Output = Pick<Console, "log" | "error">;

export function parseLcov(text: string): Coverage {
  const files: Coverage = {};
  let lines = new Map<number, number>();
  for (const row of text.split("\n")) {
    if (row.startsWith("SF:")) {
      lines = files[row.slice(3)] = new Map();
    } else if (row.startsWith("DA:")) {
      const [line, hits] = row.slice(3).split(",").map(Number);
      lines.set(line!, hits!);
    }
  }
  return files;
}

/** "M.run" for `M.run`, and undefined for anything without a plain name. */
function nameOf(node: Node | null | undefined): string | undefined {
  if (node?.type === "Identifier") return node.name;
  if (node?.type === "MemberExpression") return `${String(nameOf(node.base))}${node.indexer}${node.identifier.name}`;
  return undefined;
}

const isNode = (value: object): value is Node => "type" in value;

// The types of luaparse leave out this field. With the option `locations`, each node has it.
type Place = { loc: { start: { line: number }; end: { line: number } } };
// oxlint-disable-next-line typescript/no-unsafe-type-assertion
const placeOf = (node: object) => (node as Place).loc;

/** Returns the functions in the Lua code with their cyclomatic complexity. */
export function measureFunctions(file: string, code: string): MeasuredFunction[] {
  const functions: MeasuredFunction[] = [];

  function visit(node: unknown, around: MeasuredFunction | undefined, name?: string): void {
    if (Array.isArray(node)) {
      for (const child of node) visit(child, around);
      return;
    }
    if (typeof node !== "object" || node === null || !isNode(node)) return;

    let current = around;
    if (node.type === "FunctionDeclaration") {
      const { start, end } = placeOf(node);
      const ownName = nameOf(node.identifier) ?? name ?? "(anonymous)";
      current = { file, name: ownName, complexity: 1, start: start.line, end: end.line };
      functions.push(current);
    } else if (BRANCHES.has(node.type) && current) {
      current.complexity += 1;
    }

    if (node.type === "AssignmentStatement" || node.type === "LocalStatement") {
      const { variables } = node;
      node.init.forEach((value, index) => visit(value, current, nameOf(variables[index])));
      visit(variables, current);
    } else if (node.type === "TableKeyString") {
      visit(node.value, current, node.key.name);
    } else {
      for (const child of Object.values(node)) visit(child, current);
    }
  }

  visit(luaparse.parse(code, { luaVersion: "5.2", locations: true, comments: false }), undefined);
  return functions;
}

/** Adds the coverage and the score to the function. `hit` is the number of its `lines` that ran. */
function addScore<T extends { complexity: number }>(fn: T, lines: number, hit: number): T & Score {
  const coverage = lines === 0 ? 0 : hit / lines;
  const crap = fn.complexity ** 2 * (1 - coverage) ** 3 + fn.complexity;
  return { ...fn, lines, hit, coverage, crap: Math.round(crap * 10) / 10 };
}

export function scoreFunctions(
  functions: MeasuredFunction[],
  coverage: Coverage,
): (ScoredFunction & { key: string })[] {
  return functions.map((fn) => {
    const inner = functions.filter(
      (other) => other !== fn && other.file === fn.file && other.start >= fn.start && other.end <= fn.end,
    );
    // The first line of a function runs in the code around it.
    const firstOwn = fn.start === fn.end ? fn.start : fn.start + 1;
    const isOwn = (line: number) =>
      line >= firstOwn && line <= fn.end && !inner.some((other) => line > other.start && line <= other.end);
    let lines = 0;
    let hit = 0;
    for (const [line, hits] of coverage[fn.file] ?? []) {
      if (!isOwn(line)) continue;
      // Lua never runs the line of the last `end` when the function returns before it.
      if (hits === 0 && line === fn.end && fn.start !== fn.end) continue;
      lines += 1;
      if (hits > 0) hit += 1;
    }
    // Coverage has no lines for a function that no test calls, so count its lines in the source.
    if (lines === 0) {
      for (let line = fn.start; line <= fn.end; line += 1)
        if (isOwn(line) && (line < fn.end || fn.start === fn.end)) lines += 1;
    }
    return addScore({ ...fn, key: `${fn.file}:${fn.name}` }, lines, hit);
  });
}

/** Returns the functions that are new or worse above the limit. Without any, `lowered` is the baseline of today's scores. */
export function compareWithBaseline<T extends { key?: string; crap: number }>(
  functions: T[],
  baseline: Record<string, number>,
): { regressions: T[]; lowered?: Record<string, number> } {
  const above = functions.filter((fn) => fn.crap > LIMIT);
  // A comparison with NaN is false, so a function without an entry is a regression.
  const regressions = above.filter(({ key = "", crap }) => !(crap <= (baseline[key] ?? NaN)));
  if (regressions.length > 0) return { regressions };

  // Functions can share a key, and the highest score counts.
  const lowered: Record<string, number> = {};
  const entries = above.map(({ key = "", crap }) => ({ key, crap }));
  for (const { key, crap } of entries.toSorted((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.crap - b.crap)))
    lowered[key] = crap;
  return { regressions, lowered };
}

/** Returns the scores of all Lua functions of the mod, the highest first. */
export function scoreMod(root = ROOT, lcov = LCOV): ScoredFunction[] {
  if (!fs.existsSync(lcov)) throw new Error(`No coverage in ${lcov}. ${AGAIN}`);
  const coverage = parseLcov(fs.readFileSync(lcov, "utf8"));
  if (Object.keys(coverage).length === 0) throw new Error(`No coverage data in ${lcov}. ${AGAIN}`);

  const files = fs
    .readdirSync(path.join(root, SCRIPTS), { recursive: true, encoding: "utf8" })
    .map((name) => name.replaceAll("\\", "/"))
    .filter((name) => name.endsWith(".lua") && name !== "tests.lua")
    .map((name) => `${SCRIPTS}/${name}`);
  const measured = files.flatMap((file) => measureFunctions(file, fs.readFileSync(path.join(root, file), "utf8")));
  const functions = scoreFunctions(measured, coverage).toSorted((a, b) => b.crap - a.crap);
  // When all modules are TypeScript, there is no Lua file.
  if (files.length > 0 && functions.length === 0) throw new Error("Found no functions");
  return functions;
}

/** Returns the results of the last coverage run for the TypeScript code. */
function readTypeScript(root: string, file: string): Omit<TypeScriptCoverage, "hashes"> {
  let results: Partial<TypeScriptCoverage> = {};
  try {
    results = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    // The file is missing, or a run that was stopped wrote only a part of it.
  }
  const { hashes, unused, functions } = results;
  if (!hashes || !unused || !functions)
    throw new Error(`No complete coverage of the TypeScript code in ${file}. ${AGAIN}`);
  if (functions.length === 0) throw new Error("Found no TypeScript functions");
  // Otherwise the scores would belong to old code, and a new function would be missing without a word.
  if (!isDeepStrictEqual(hashes, hashCode(root)))
    throw new Error(`The code in src/scripts/ changed after the coverage run. ${AGAIN}`);
  return { unused, functions };
}

/**
 * Returns the scores of all TypeScript functions of the mod, and the files of which no test ran a function.
 * The functions have no `key`, so the baseline cannot excuse them.
 */
export function scoreTypeScript(root = ROOT, file = TYPESCRIPT): { unused: string[]; functions: ScoredFunction[] } {
  const { unused, functions } = readTypeScript(root, file);
  return { unused, functions: functions.map(({ lines, hit, ...fn }) => addScore(fn, lines, hit)) };
}

/** Tests cannot help when the game does not know which of several functions they ran. */
const adviceFor = (fn: ScoredFunction) =>
  fn.shared
    ? "It shares a line of the generated Lua code with another function, so its coverage is unknown. Give the inner function a name in a statement of its own."
    : "Add tests or make the function simpler.";

interface CheckOptions {
  /** Lowers the baseline. */
  update?: boolean;
  /** Not empty on GitHub Actions. */
  onGitHub?: string | undefined;
  /** The Node scripts and the tools have no baseline, so it is null for them. */
  baselineFile?: string | null;
}

/** Compares the scores with the baseline, and returns whether the check passed and the lines to print. */
export function check(
  functions: ScoredFunction[],
  { update, onGitHub, baselineFile = BASELINE }: CheckOptions,
): { passed: boolean; lines: string[] } {
  const lines = ["  CRAP   CC   Cov  Function"];
  for (const fn of functions.slice(0, 15)) {
    const percent = `${Math.round(fn.coverage * 100)}%`;
    lines.push(
      `${fn.crap.toFixed(1).padStart(6)} ${String(fn.complexity).padStart(4)} ${percent.padStart(5)}  ${fn.name} (${fn.file}:${fn.start})`,
    );
  }

  const baseline: Record<string, number> = baselineFile ? JSON.parse(fs.readFileSync(baselineFile, "utf8")) : {};
  const { regressions, lowered } = compareWithBaseline(functions, baseline);
  for (const fn of regressions) {
    const message = `CRAP score of ${fn.name} is ${fn.crap}, limit ${LIMIT}. ${adviceFor(fn)}`;
    lines.push(
      onGitHub ? `::error file=${fn.file},line=${fn.start}::${message}` : `${fn.file}:${fn.start}: ${message}`,
    );
  }
  lines.push(`CRAP check: ${functions.length} functions, ${regressions.length} new or worse above ${LIMIT}`);
  if (!lowered) {
    if (baselineFile && regressions.some((fn) => fn.key))
      lines.push("Moved or renamed an old function? Change its entry in tools/crap-baseline.json and keep the score.");
    if (update) lines.push("The baseline was not changed.");
    return { passed: false, lines };
  }

  if (update && baselineFile) {
    fs.writeFileSync(baselineFile, `${JSON.stringify(lowered, null, 2)}\n`);
    lines.push(`Wrote ${Object.keys(lowered).length} function(s) to ${path.relative(ROOT, baselineFile)}`);
  }
  return { passed: true, lines };
}

/** The tests replace them. */
export interface Options extends Pick<CheckOptions, "onGitHub" | "baselineFile"> {
  root?: string;
  lcov?: string;
  typescript?: string;
  out?: Output;
}

/** Returns the exit code. */
export function main(
  args: readonly string[],
  { root, lcov, typescript, baselineFile, onGitHub = process.env["GITHUB_ACTIONS"], out = console }: Options = {},
): number {
  let lua, ported;
  try {
    lua = scoreMod(root, lcov);
    ported = scoreTypeScript(root, typescript);
  } catch (error) {
    out.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  for (const file of ported.unused)
    out.log(`No test runs a function of ${file}, so its functions count as not covered.`);
  const functions = [...lua, ...ported.functions].toSorted((a, b) => b.crap - a.crap);
  const { passed, lines } = check(functions, { update: args.includes("--update-baseline"), onGitHub, baselineFile });
  out.log(lines.join("\n"));
  return passed ? 0 : 1;
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) process.exitCode = main(process.argv.slice(2));

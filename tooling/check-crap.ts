// Fails when a function of the mod is both complex and badly tested: `pnpm run check:crap`.
//
// CRAP = complexity² × (1 − coverage)³ + complexity
//
// `check-crap.ts` reads the coverage of the last `pnpm run test:coverage`. No function may be above the limit.
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { MeasuredFunction } from "./functions.ts";
import { isStarted } from "./is-started.ts";
import { DATA } from "./test-factorio.ts";
import { hashCode, type TypeScriptCoverage } from "./typescript-coverage.ts";

export const LIMIT = 15;
const ROOT = path.join(import.meta.dirname, "..");
/** The functions of the mod with their coverage. `pnpm run test:coverage` writes them, because only it knows the generated Lua code. */
export const COVERAGE = path.join(DATA, "script-output/typescript-functions.json");

const AGAIN = "Run `pnpm run test:coverage` first.";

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
      lines = files[row.slice(3)] = new Map<number, number>();
    } else if (row.startsWith("DA:")) {
      // `DA:<line>,<hits>`
      lines.set(Number.parseInt(row.slice(3)), Number.parseInt(row.slice(row.indexOf(",") + 1)));
    }
  }
  return files;
}

/** Adds the coverage and the score to the function. `hit` is the number of its `lines` that ran. */
function addScore<T extends { complexity: number }>(fn: T, lines: number, hit: number): T & Score {
  const coverage = lines === 0 ? 0 : hit / lines;
  const crap = fn.complexity ** 2 * (1 - coverage) ** 3 + fn.complexity;
  return { ...fn, lines, hit, coverage, crap: Math.round(crap * 10) / 10 };
}

export function scoreFunctions(functions: MeasuredFunction[], coverage: Coverage): ScoredFunction[] {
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
    return addScore(fn, lines, hit);
  });
}

/** Returns the results of the last coverage run. */
function readCoverage(root: string, file: string): Omit<TypeScriptCoverage, "hashes"> {
  let results: Partial<TypeScriptCoverage> = {};
  try {
    results = JSON.parse<Partial<TypeScriptCoverage>>(fs.readFileSync(file, "utf8"));
  } catch {
    // The file is missing, or a run that was stopped wrote only a part of it.
  }
  const { hashes, unused, functions } = results;
  if (!hashes || !unused || !functions) throw new Error(`No complete coverage in ${file}. ${AGAIN}`);
  if (functions.length === 0) throw new Error("Found no functions");
  // Otherwise the scores would belong to old code, and a new function would be missing without a word.
  if (!isDeepStrictEqual(hashes, hashCode(root)))
    throw new Error(`The code in src/scripts/ changed after the coverage run. ${AGAIN}`);
  return { unused, functions };
}

/** Returns the scores of all functions of the mod, the highest first, and the files of which no test ran a function. */
export function scoreMod(root = ROOT, file = COVERAGE): { unused: string[]; functions: ScoredFunction[] } {
  const { unused, functions } = readCoverage(root, file);
  const scored = functions.map(({ lines, hit, ...fn }) => addScore(fn, lines, hit));
  return { unused, functions: scored.toSorted((a, b) => b.crap - a.crap) };
}

/** Tests cannot help when the game does not know which of several functions they ran. */
const adviceFor = (fn: ScoredFunction) =>
  fn.shared
    ? "It shares a line of the generated Lua code with another function, so its coverage is unknown. Give the inner function a name in a statement of its own."
    : "Add tests or make the function simpler.";

/** Returns whether no score is above the limit, and the lines to print. `onGitHub` is not empty on GitHub Actions. */
export function check(functions: ScoredFunction[], onGitHub?: string): { passed: boolean; lines: string[] } {
  const lines = ["  CRAP   CC   Cov  Function"];
  for (const fn of functions.slice(0, 15)) {
    const percent = `${Math.round(fn.coverage * 100)}%`;
    lines.push(
      `${fn.crap.toFixed(1).padStart(6)} ${String(fn.complexity).padStart(4)} ${percent.padStart(5)}  ${fn.name} (${fn.file}:${fn.start})`,
    );
  }

  const tooHigh = functions.filter(({ crap }) => crap > LIMIT);
  for (const fn of tooHigh) {
    const message = `CRAP score of ${fn.name} is ${fn.crap}, limit ${LIMIT}. ${adviceFor(fn)}`;
    lines.push(
      onGitHub ? `::error file=${fn.file},line=${fn.start}::${message}` : `${fn.file}:${fn.start}: ${message}`,
    );
  }
  lines.push(`CRAP check: ${functions.length} functions, ${tooHigh.length} above ${LIMIT}`);
  return { passed: tooHigh.length === 0, lines };
}

/** The tests replace them. */
export interface Options {
  root?: string;
  coverage?: string;
  onGitHub?: string | undefined;
  out?: Output;
}

/** Returns the exit code. */
export function main({
  root,
  coverage,
  onGitHub = process.env["GITHUB_ACTIONS"],
  out = console,
}: Options = {}): number {
  let scores;
  try {
    scores = scoreMod(root, coverage);
  } catch (error) {
    out.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  for (const file of scores.unused)
    out.log(`No test runs a function of ${file}, so its functions count as not covered.`);
  const { passed, lines } = check(scores.functions, onGitHub);
  out.log(lines.join("\n"));
  return passed ? 0 : 1;
}

if (isStarted(import.meta)) process.exitCode = main();

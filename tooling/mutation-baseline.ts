// Writes the results of mutation tests into tools/mutation-baseline.json: `node tooling/mutation-baseline.ts <JSON file or folder>...`.
//
// It replaces the entry of each script that has new results, and keeps all others. It also keeps the reason that somebody
// wrote into an entry, until the script reaches the target, and the text in `harmless` of a survivor.
// Every TypeScript module of the mod belongs into the baseline. A tool in tooling/ needs an entry only when it holds an
// excuse for a survivor. `--list` prints every script that belongs into the baseline, as a JSON list.
import fs from "node:fs";
import path from "node:path";
import { isStarted } from "./is-started.ts";
import type { Results, Survivor } from "./mutation-results.ts";
import { listTools } from "./test-mutation.ts";

/** A survivor in the baseline. */
export interface KnownSurvivor extends Survivor {
  /** Why no test can notice the change. A person approved it. */
  harmless?: string;
}

/** The entry of a script in the baseline. */
export interface Entry extends Omit<Results, "file" | "mutantLines" | "changeLines"> {
  survivors: KnownSurvivor[];
  /** Why the score cannot reach the target. A person approved it. */
  reason?: string;
}

type Baseline = Record<string, Entry>;

export const TARGET = 80;
const ROOT = path.join(import.meta.dirname, "..");
export const BASELINE = path.join(ROOT, "tools", "mutation-baseline.json");
// The tests calculate with the constants, so they pass with other values too.
const LEFT_OUT = ["src/scripts/constants.ts"];

/** Every module of the mod that has a mutation score. */
export const listModScripts = (): string[] =>
  fs
    .readdirSync(path.join(ROOT, "src/scripts"), { recursive: true, encoding: "utf8" })
    .map((name) => `src/scripts/${name.replaceAll("\\", "/")}`)
    .filter((file) => /(?<!\.d)\.ts$/.test(file) && !LEFT_OUT.includes(file))
    .toSorted();

/** Old versions of the mutation tests did not write `timedOut`. */
type StoredResults = Omit<Results, "timedOut"> & { timedOut?: number };

function findJsonFiles(input: string): string[] {
  if (!fs.statSync(input).isDirectory()) return [input];
  return fs
    .readdirSync(input, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".json"))
    .map((name) => path.join(input, name));
}

export function readResults(inputs: string[], scripts: string[]): Map<string, Results> {
  const results = new Map<string, Results>();
  for (const source of inputs.flatMap(findJsonFiles)) {
    const { timedOut, ...result } = JSON.parse<StoredResults>(fs.readFileSync(source, "utf8"));
    if (!scripts.includes(result.file)) {
      throw new Error(`${source}: ${result.file} does not belong into the baseline`);
    }
    if (result.commit.endsWith("-dirty")) {
      throw new Error(`${source}: measured with uncommitted changes. Commit them and measure again`);
    }
    // Such a run counted changes as noticed when only its own output blocked the tests.
    if (timedOut === undefined) {
      throw new Error(`${source}: measured with an old version of the mutation tests. Measure again`);
    }
    if (results.has(result.file)) throw new Error(`${source}: there are two results for ${result.file}`);
    results.set(result.file, { ...result, timedOut });
  }
  if (results.size === 0) throw new Error(`No results in ${inputs.join(", ")}`);
  return results;
}

/**
 * Returns why a survivor is harmless, or undefined. It compares the code and not the line number, because other changes move the
 * line.
 */
export function findHarmless(entry: Partial<Entry> | undefined, survivor: Survivor): string | undefined {
  const isSame = (known: Survivor) =>
    (["code", "column", "original", "replacement"] as const).every((key) => known[key] === survivor[key]);
  return entry?.survivors?.find((known) => Boolean(known.harmless) && isSame(known))?.harmless;
}

/** Each survivor gets one line, so that a diff shows which ones came and went. */
function format(baseline: Baseline): string {
  const entries = Object.entries(baseline)
    .toSorted(([a], [b]) => (a < b ? -1 : 1))
    .map(([file, { survivors, ...values }]) => {
      const rows = Object.entries(values).map(([key, value]) => `    ${JSON.stringify(key)}: ${JSON.stringify(value)}`);
      const list = survivors.map((survivor) => `\n      ${JSON.stringify(survivor)}`).join(",");
      rows.push(`    "survivors": [${list}${list && "\n    "}]`);
      return `  ${JSON.stringify(file)}: {\n${rows.join(",\n")}\n  }`;
    });
  return `{\n${entries.join(",\n")}\n}\n`;
}

/** Returns the lines to print. The baseline must hold all `scripts`, and can hold `tools`. */
export function updateBaseline(baselineFile: string, scripts: string[], inputs: string[], tools: string[]): string[] {
  const known = [...scripts, ...tools];
  const results = readResults(inputs, known);
  const baseline: Baseline = fs.existsSync(baselineFile)
    ? JSON.parse<Baseline>(fs.readFileSync(baselineFile, "utf8"))
    : {};
  const output = [];

  for (const file of Object.keys(baseline).filter((name) => !known.includes(name))) {
    delete baseline[file];
    output.push(`Removed, because the script no longer exists: ${file}`);
  }
  for (const [file, { commit, score, mutants, noticed, timedOut, survivors }] of results) {
    const reason = baseline[file]?.reason;
    // The baseline needs no line numbers for the changed lines.
    const explained = survivors.map((result) => {
      const { lines: _lines, ...survivor } = result;
      const harmless = findHarmless(baseline[file], survivor);
      return harmless ? { ...survivor, harmless } : survivor;
    });
    const entry: Entry = { commit, score, mutants, noticed, timedOut, survivors: explained };
    baseline[file] = entry;
    if (reason && score < TARGET) entry.reason = reason;
    else if (reason) output.push(`Removed the reason of ${file}, because it reached ${TARGET} %: ${reason}`);
  }
  fs.writeFileSync(baselineFile, format(baseline));
  // A tool normally has no entry, so it counts only when it has new results.
  const expected = known.filter((file) => scripts.includes(file) || results.has(file));
  output.push(`Updated ${results.size} of ${expected.length} scripts`);

  const missing = scripts.filter((file) => !baseline[file]);
  if (missing.length > 0) output.push("Not in the baseline yet:", ...missing.map((file) => `  ${file}`));
  const weak = Object.entries(baseline)
    .filter(([, { score, reason }]) => score < TARGET && !reason)
    .toSorted(([, a], [, b]) => a.score - b.score);
  if (weak.length > 0) {
    output.push(
      `Below ${TARGET} % without a reason:`,
      ...weak.map(([file, { score }]) => `  ${score.toFixed(1).padStart(4)} %  ${file}`),
    );
  }
  // A change that ran into the time limit counts as noticed, but this does not prove that a test noticed it.
  // For a TypeScript module of the mod, a second run with more time has already checked it.
  const uncertain = Object.entries(baseline)
    .filter(([file, { timedOut }]) => timedOut > 0 && !file.startsWith("src/"))
    .toSorted(([, a], [, b]) => b.timedOut / b.mutants - a.timedOut / a.mutants);
  if (uncertain.length > 0) output.push("Changes that only ran into the time limit, so the real score can be lower:");
  for (const [file, { score, mutants, noticed, timedOut }] of uncertain) {
    const lowest = Math.floor(((noticed - timedOut) * 1000) / mutants) / 10;
    output.push(`  ${timedOut} of ${mutants} changes, score between ${lowest} % and ${score} %  ${file}`);
  }
  return output;
}

/** The tests replace them. */
export interface Options {
  baseline?: string;
  scripts?: string[];
  tools?: string[];
  out?: Pick<Console, "log" | "error">;
}

/** Returns the exit code. */
export function main(
  args: string[],
  { baseline = BASELINE, scripts = listModScripts(), tools = listTools(), out = console }: Options = {},
): number {
  if (args.length === 0) {
    out.error("Usage: node tooling/mutation-baseline.ts <JSON file or folder>... | --list");
    return 1;
  }
  if (args[0] === "--list") out.log(JSON.stringify(scripts));
  else out.log(updateBaseline(baseline, scripts, args, tools).join("\n"));
  return 0;
}

if (isStarted(import.meta)) process.exitCode = main(process.argv.slice(2));

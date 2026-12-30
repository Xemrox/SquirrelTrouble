// Fails when a function of a Node script, or of a tool in tooling/, is both complex and badly tested: `pnpm run check:crap:node`.
//
// It runs the tests of both with coverage, and needs no Factorio. The formula and the limit are those of check-crap.ts.
// There is no baseline, so no function of a script may be above the limit. The same is true for each tool that changed since
// origin/main, or whose own test changed. Of the other tools, it only lists the functions above the limit.
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { LIMIT, check, parseLcov, scoreFunctions, type Output } from "./check-crap.ts";
import { measureFunctions, type MeasuredFunction } from "./functions.ts";
import { runChild, runStoppable } from "./stoppable.ts";
import { buildMod } from "./test-factorio.ts";

const require = createRequire(import.meta.url);
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the scripts have no types
const { findChanges, toolsToTest } = require("../scripts/check-mutation.js") as {
  /** Returns the changed files, each with the numbers of its changed lines. */
  findChanges: () => Record<string, number[]>;
  toolsToTest: (changed: string[], tools: string[]) => { selected: string[] };
};
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the scripts have no types
const { listNodeScripts, listTools } = require("../scripts/test-mutation.js") as {
  listNodeScripts: () => string[];
  listTools: () => string[];
};

const ROOT = path.join(import.meta.dirname, "..");

/** The calls of a function, as Node counts them. */
interface Calls {
  line: number;
  name: string;
  hits: number;
}

/**
 * Returns the calls of each function, for each file. Node writes all FN rows of a file and then all FNDA rows in the same order.
 * Names are not unique.
 */
function parseCalls(report: string): Record<string, Calls[]> {
  const calls: Record<string, Calls[]> = {};
  for (const part of report.split("end_of_record")) {
    const hits = [...part.matchAll(/^FNDA:(\d+)/gm)].map((row) => Number(row[1]));
    const functions = [...part.matchAll(/^FN:(\d+),(.*)$/gm)];
    const file = /^SF:(.*)$/m.exec(part)?.[1];
    if (file === undefined) continue;
    calls[file] = functions.map(([, line, name = ""], index) => ({ line: Number(line), name, hits: hits[index] ?? 0 }));
  }
  return calls;
}

/**
 * Returns whether the tests call the function. `calls` are those in its file. Node names some functions in another way, for
 * example a constructor after its class. Then all calls in the line that belong to no other name must have hits.
 * Node leaves out a function inside a function that no test calls.
 */
function isCalled(fn: MeasuredFunction, functions: MeasuredFunction[], calls: Calls[]): boolean {
  const onLine = calls.filter(({ line }) => line === fn.start);
  const names = functions.filter(({ file, start }) => file === fn.file && start === fn.start).map(({ name }) => name);
  const sameName = onLine.filter(({ name }) => name === fn.name);
  const own = sameName.length > 0 ? sameName : onLine.filter(({ name }) => !names.includes(name));
  return own.length > 0 && own.every(({ hits }) => hits > 0);
}

/**
 * Runs all tests of the scripts and the tools together, because some of them use the code of the other folder. Returns their coverage
 * report, or undefined when a test fails or the signal stops them.
 */
async function measureCoverage(
  root: string,
  start: typeof runChild,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "crap-node-"));
  try {
    const lcov = path.join(folder, "lcov.info");
    const args = [
      "--test",
      "--experimental-test-coverage",
      // Without an own pattern, Node leaves out every file named test-*.js, also our scripts.
      "--test-coverage-exclude=tools/tests/**",
      "--test-coverage-exclude=tooling/tests/**",
      "--test-reporter=lcov",
      `--test-reporter-destination=${lcov}`,
      "--test-reporter=dot",
      "--test-reporter-destination=stdout",
      "tools/tests/*.test.js",
      "tooling/tests/*.test.ts",
    ];
    const { status } = await start(process.execPath, args, { cwd: root, stdio: "inherit" }, signal);
    // On Windows, the report has paths with backslashes.
    return status === 0 ? fs.readFileSync(lcov, "utf8").replaceAll("\\", "/") : undefined;
  } finally {
    fs.rmSync(folder, { recursive: true });
  }
}

/** The tests replace them. */
export interface Options {
  root?: string;
  scripts?: string[];
  tools?: string[];
  find?: typeof findChanges;
  build?: (options: { signal?: AbortSignal }) => Promise<number>;
  start?: typeof runChild;
  env?: NodeJS.ProcessEnv;
  /** Stops the check. */
  signal?: AbortSignal;
  out?: Output;
}

/** Returns the exit code. */
export async function main({
  root = ROOT,
  scripts = listNodeScripts(),
  tools = listTools(),
  find = findChanges,
  build = buildMod,
  start = runChild,
  env = process.env,
  signal,
  out = console,
}: Options = {}): Promise<number> {
  let judged: string[];
  try {
    judged = [...scripts, ...toolsToTest(Object.keys(find()), tools).selected];
  } catch (error) {
    // Without the changes, a bad tool would look like an old one.
    out.error(`Error: cannot find the changed tools: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  const files = [...scripts, ...tools];
  // Some of the Node tests read the built mod.
  if ((await build({ signal })) !== 0) return 1;
  const report = await measureCoverage(root, start, signal);
  if (signal?.aborted) return 1;
  if (report === undefined) {
    out.error("Error: the tests failed, so there is no coverage for the CRAP check");
    return 1;
  }
  const coverage = parseLcov(report);
  const calls = parseCalls(report);
  for (const file of files.filter((name) => !coverage[name]))
    out.log(`No test loads ${file}, so its functions count as not covered.`);

  const measured = files.flatMap((file) => measureFunctions(file, fs.readFileSync(path.join(root, file), "utf8")));
  // Node says that lines of a function ran when they also hold other code, for example the `;` after an arrow function.
  // So a function that no test calls gets its score without the coverage.
  const covered = scoreFunctions(measured, coverage);
  const notCovered = scoreFunctions(measured, {});
  const functions = measured
    .map((fn, index) => (isCalled(fn, measured, calls[fn.file] ?? []) ? covered : notCovered)[index]!)
    .toSorted((a, b) => b.crap - a.crap);
  const old = functions.filter(({ file, crap }) => !judged.includes(file) && crap > LIMIT);
  if (old.length > 0) out.log(`Above ${LIMIT}, but in tools that did not change:`);
  for (const { name, file, start: line, crap } of old) out.log(`  ${crap.toFixed(1)}  ${name} (${file}:${line})`);
  const ownFunctions = functions.filter(({ file }) => judged.includes(file));
  const { passed, lines } = check(ownFunctions, { onGitHub: env["GITHUB_ACTIONS"], baselineFile: null });
  out.log(lines.join("\n"));
  return passed ? 0 : 1;
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  void runStoppable((signal) => main({ signal }), "CRAP check: stopped, no result");
}

// Fails when a function of a tool in tooling/ is both complex and badly tested: `pnpm run check:crap:node`.
//
// It runs the tests of the tools with coverage, and needs no Factorio. The formula and the limit are those of check-crap.ts.
// No function may be above the limit in a tool that changed since origin/main, or whose own test changed. Of the other tools, it only
// lists the functions above the limit.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LIMIT, check, parseLcov, scoreFunctions, type Output } from "./check-crap.ts";
import { findChanges, toolsToTest } from "./check-mutation.ts";
import { measureFunctions, type MeasuredFunction } from "./functions.ts";
import { runChild, runStoppable } from "./stoppable.ts";
import { listTools } from "./test-mutation.ts";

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
 * Returns what Node says about the whole run, for example that it could not read a coverage file. In its TAP report, this follows the
 * number of the tests, before the table with the coverage.
 */
function findReason(tap: string): string {
  const [, ending = ""] = tap.split(/^1\.\.\d+$/m);
  return ending.split("# start of coverage report")[0]!.trim();
}

/** Runs all tests of the tools. Returns their coverage report, or the reason of Node when they end with an error. */
async function measureCoverage(
  root: string,
  start: typeof runChild,
  signal?: AbortSignal,
): Promise<{ report: string } | { reason: string }> {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "crap-node-"));
  try {
    const lcov = path.join(folder, "lcov.info");
    const tap = path.join(folder, "tests.tap");
    const args = [
      // Node warns about a third reporter. This hides the same warning of the tests too, but `test:tooling` still shows it.
      "--disable-warning=MaxListenersExceededWarning",
      "--test",
      "--experimental-test-coverage",
      // Without an own pattern, Node leaves out every file named test-*.ts, also our tools.
      "--test-coverage-exclude=tooling/tests/**",
      "--test-reporter=lcov",
      `--test-reporter-destination=${lcov}`,
      "--test-reporter=dot",
      "--test-reporter-destination=stdout",
      // The other two do not show why Node could not report the coverage.
      "--test-reporter=tap",
      `--test-reporter-destination=${tap}`,
      "tooling/tests/*.test.ts",
    ];
    const { status, error } = await start(process.execPath, args, { cwd: root, stdio: "inherit" }, signal);
    // On Windows, the report has paths with backslashes.
    if (status === 0) return { report: fs.readFileSync(lcov, "utf8").replaceAll("\\", "/") };
    const reason = error ? String(error) : fs.existsSync(tap) ? findReason(fs.readFileSync(tap, "utf8")) : "";
    const ending = status === null ? "a signal ended it" : `it ended with the exit code ${status}`;
    return { reason: reason || `Node gave no reason, but ${ending}` };
  } finally {
    fs.rmSync(folder, { recursive: true });
  }
}

/** The tests replace them. */
export interface Options {
  root?: string;
  tools?: string[];
  find?: typeof findChanges;
  start?: typeof runChild;
  env?: NodeJS.ProcessEnv;
  /** Stops the check. */
  signal?: AbortSignal;
  out?: Output;
}

/** Returns the exit code. */
export async function main({
  root = ROOT,
  tools = listTools(),
  find = findChanges,
  start = runChild,
  env = process.env,
  signal,
  out = console,
}: Options = {}): Promise<number> {
  let judged: string[];
  try {
    judged = toolsToTest(Object.keys(find()), tools).selected;
  } catch (error) {
    // Without the changes, a bad tool would look like an old one.
    out.error(`Error: cannot find the changed tools: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  const result = await measureCoverage(root, start, signal);
  if (signal?.aborted) return 1;
  if ("reason" in result) {
    out.error(result.reason);
    out.error("Error: the tests ended with an error, so there is no coverage for the CRAP check");
    return 1;
  }
  const { report } = result;
  const coverage = parseLcov(report);
  const calls = parseCalls(report);
  for (const file of tools.filter((name) => !coverage[name]))
    out.log(`No test loads ${file}, so its functions count as not covered.`);

  const measured = tools.flatMap((file) => measureFunctions(file, fs.readFileSync(path.join(root, file), "utf8")));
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
  const { passed, lines } = check(ownFunctions, env["GITHUB_ACTIONS"]);
  out.log(lines.join("\n"));
  return passed ? 0 : 1;
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  void runStoppable((signal) => main({ signal }), "CRAP check: stopped, no result");
}

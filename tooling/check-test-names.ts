// Fails when a runtime test of the Lua version is lost: `node tooling/check-test-names.ts`. It needs a complete test run before it.
// It compares the last run with tools/lua-record.json. A test that another one replaces stands in tools/replaced-tests.json.
import fs from "node:fs";
import path from "node:path";
import { isStarted } from "./is-started.ts";

const ROOT = path.join(import.meta.dirname, "..");
export const RECORD = path.join(ROOT, "tools/lua-record.json");
const FILTERS = ["test_pattern", "tag_whitelist", "tag_blacklist"];

export interface TestResult {
  name: string;
  result: string;
}

export interface TestRun {
  factorio: string;
  /** In milliseconds since 1970. */
  startedAt: number;
  tests: TestResult[];
}

/** The folder in which FactorioTest leaves the files of the last run. */
export function findData(repo: string): string {
  const config = JSON.parse<{ dataDirectory: string }>(fs.readFileSync(path.join(repo, "factorio-test.json"), "utf8"));
  return path.join(repo, config.dataDirectory);
}

/** Reads the last run in the folder. It throws when these are not the results of all tests. */
export function readTestRun(data: string): TestRun {
  const [resultsFile, logFile] = [path.join(data, "test-results.json"), path.join(data, "factorio-current.log")];
  const missing = [resultsFile, logFile].find((file) => !fs.existsSync(file));
  if (missing !== undefined) throw new Error(`${missing} does not exist. Run all tests first`);
  const results = JSON.parse<{ timestamp: string; tests: { path: string; result: string }[] }>(
    fs.readFileSync(resultsFile, "utf8"),
  );
  const log = fs.readFileSync(logFile, "utf8");

  const factorio = /; Factorio (\d+\.\d+\.\d+)/.exec(log)?.[1];
  if (factorio === undefined) throw new Error(`${logFile} names no version of Factorio`);
  // Each line starts with the seconds since the start. The date in the first line has no time zone.
  const seconds = Number([...log.matchAll(/^ *(\d+\.\d{3}) /gm)].at(-1)?.[1]);
  const startedAt = Math.round(fs.statSync(logFile).mtimeMs - seconds * 1000);
  if (!(Date.parse(results.timestamp) >= startedAt)) {
    throw new Error("the last run wrote no results. Run all tests again");
  }

  const payload = /"FACTORIO_TEST:(\{.*\})"\s*$/m.exec(log)?.[1];
  if (payload === undefined) {
    throw new Error("the last run had a game window, so nobody knows whether it ran all tests. Run them without it");
  }
  const { config = {} } = JSON.parse<{ config?: object }>(payload);
  if (FILTERS.some((filter) => filter in config)) {
    throw new Error("the last run contains only selected tests. Run all tests");
  }

  // The first part of the path is the file that FactorioTest loaded.
  const tests = results.tests.map((entry) => ({ name: entry.path.replace(/^.*? > /, ""), result: entry.result }));
  return { factorio, startedAt, tests };
}

/** Returns one line for each problem. `recorded` maps the names to results, and `replaced` old names to new ones. */
export function compareTests(
  recorded: Record<string, string>,
  replaced: Record<string, string>,
  tests: TestResult[],
): string[] {
  const found = Map.groupBy(tests, (entry) => entry.name);
  const replacements = new Map(Object.entries(replaced));
  const problems: string[] = [];
  for (const [name, before] of Object.entries(recorded)) {
    const replacement = replacements.get(name);
    if (replacement !== undefined && found.has(name)) problems.push(`replaced, but still exists: ${name}`);
    const shown = replacement === undefined ? name : `${replacement}, which replaces: ${name}`;
    const [first, ...others] = found.get(replacement ?? name) ?? [];
    if (first === undefined) problems.push(`missing: ${shown}`);
    else if (others.length > 0) problems.push(`${others.length + 1} tests have this name: ${shown}`);
    else if (first.result !== "passed" && !(first.result === "skipped" && before === "skipped")) {
      problems.push(`${first.result}, but ${before} in Lua: ${shown}`);
    }
  }
  const unknown = [...replacements.keys()].filter((name) => !Object.hasOwn(recorded, name));
  return [...problems, ...unknown.map((name) => `replaced, but not a test of the Lua version: ${name}`)];
}

/** When the last file changed. Folders count too, because a deleted file changes only its folder. */
const changedAt = (folder: string): number =>
  Math.max(
    fs.statSync(folder).mtimeMs,
    ...fs.readdirSync(folder, { recursive: true, encoding: "utf8" }).map((name) => {
      return fs.statSync(path.join(folder, name), { throwIfNoEntry: false })?.mtimeMs ?? 0;
    }),
  );

const FILES = {
  data: findData(ROOT),
  record: RECORD,
  replaced: path.join(ROOT, "tools/replaced-tests.json"),
  code: [path.join(ROOT, "src"), path.join(ROOT, "squirrel_madness")],
};

/** Returns the problems of the last run. It throws when that run says nothing about the code of now. */
export function checkRun({ data, record, replaced, code }: typeof FILES = FILES): string[] {
  const { tests: recorded } = JSON.parse<{ tests: Record<string, string> }>(fs.readFileSync(record, "utf8"));
  if (Object.keys(recorded).length === 0) throw new Error(`${record} contains no tests`);
  const replacements = JSON.parse<Record<string, string>>(fs.readFileSync(replaced, "utf8"));
  const { startedAt, tests } = readTestRun(data);
  if (code.some((folder) => changedAt(folder) > startedAt)) {
    throw new Error("the code changed after the last run started. Run all tests again");
  }
  return compareTests(recorded, replacements, tests);
}

/** Returns the exit code. The tests replace the check of the last run, and the output. */
export function main(args: string[], check = () => checkRun(), out: Pick<Console, "log" | "error"> = console): number {
  if (args.length > 0) {
    // `pnpm test <filter>` passes the filter to this script.
    out.error('Error: this needs all tests. Run a group with: node tooling/test-factorio.ts run "<filter>"');
    return 1;
  }
  try {
    const problems = check();
    if (problems.length === 0) {
      out.log("Test names: no test of the Lua version is lost");
      return 0;
    }
    out.error(problems.join("\n"));
    out.error("Error: these tests of the Lua version are lost. See docs/typescript.md#compare-the-names-of-the-tests");
  } catch (error) {
    out.error(
      `Error: cannot compare the names of the tests: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return 1;
}

if (isStarted(import.meta)) process.exitCode = main(process.argv.slice(2));

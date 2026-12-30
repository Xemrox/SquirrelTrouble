// Measures the Lua version of the mod, and writes tools/lua-record.json: `pnpm run record:lua`.
// The record has the names of all runtime tests, and the coverage and CRAP scores of each module and package.
// It uses the commands of that version, and writes nothing when one of them fails.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { RECORD, readTestRun, type TestRun } from "./check-test-names.ts";
import { LUA_COMMIT, checkCommit, prepareCheckout, runIn, type Checkout } from "./lua-version.ts";

const SCRIPTS = "squirrel_madness/scripts";

interface FunctionScore {
  file: string;
  complexity: number;
  crap: number;
  lines: number;
  hit: number;
  branches: number;
  taken: number;
}

/** What scripts/collect-metrics.js prints. */
export interface Metrics {
  sha: string;
  tests: number;
  limit: number;
  details: FunctionScore[];
}

/** Only sums, so that later specs can add up the modules that they merge. */
function sumUp(functions: FunctionScore[], limit: number) {
  const sum = (key: Exclude<keyof FunctionScore, "file">) => functions.reduce((total, fn) => total + fn[key], 0);
  return {
    functions: functions.length,
    lines: sum("lines"),
    coveredLines: sum("hit"),
    branches: sum("branches"),
    coveredBranches: sum("taken"),
    complexity: sum("complexity"),
    crap: Math.round(sum("crap") * 10) / 10,
    highestCrap: Math.max(0, ...functions.map((fn) => fn.crap)),
    aboveCrapLimit: functions.filter((fn) => fn.crap > limit).length,
  };
}

type Scores = ReturnType<typeof sumUp>;

export interface LuaRecord {
  commit: string;
  factorio: string;
  crapLimit: number;
  total: Scores;
  packages: Record<string, Scores>;
  modules: Record<string, Scores>;
  tests: Record<string, string>;
}

/** `modules` are the Lua files relative to scripts/. A module without functions counts too, with zeros. */
export function createRecord({ factorio, tests }: TestRun, metrics: Metrics, modules: string[]): LuaRecord {
  const { sha, limit, details } = metrics;
  const names = tests.map((entry) => entry.name);
  const twice = names.find((name, index) => names.indexOf(name) !== index);
  if (twice !== undefined) throw new Error(`two tests have the name: ${twice}`);
  const bad = tests.find((entry) => entry.result !== "passed" && entry.result !== "skipped");
  if (bad) throw new Error(`${bad.result}: ${bad.name}`);
  const passed = tests.filter((entry) => entry.result === "passed").length;
  if (passed === 0 || passed !== metrics.tests)
    throw new Error(`${passed} tests passed, but the metrics say ${metrics.tests}`);

  const total = sumUp(details, limit);
  if (!(total.coveredLines > 0 && total.coveredBranches > 0)) throw new Error("a coverage report is empty");
  const unknown = details.find((fn) => !modules.includes(fn.file));
  if (unknown) throw new Error(`the metrics name an unknown module: ${unknown.file}`);

  const sumFor = (keys: string[], belongs: (file: string, key: string) => boolean) =>
    Object.fromEntries(
      keys.toSorted().map((key) => [
        key,
        sumUp(
          details.filter((fn) => belongs(fn.file, key)),
          limit,
        ),
      ]),
    );
  const packages = new Set(
    modules.filter((file) => file.includes("/")).map((file) => file.slice(0, file.indexOf("/"))),
  );
  return {
    commit: sha,
    factorio,
    crapLimit: limit,
    total,
    packages: sumFor([...packages], (file, key) => file.startsWith(`${key}/`)),
    modules: sumFor(modules, (file, key) => file === key),
    tests: Object.fromEntries(
      tests.map((entry) => [entry.name, entry.result] as const).toSorted(([a], [b]) => (a < b ? -1 : 1)),
    ),
  };
}

/** One line for each module, package and test, so that a change is easy to read. */
export function format(record: LuaRecord): string {
  const fields = Object.entries(record).map(([key, value]) => {
    if (!["packages", "modules", "tests"].includes(key)) return `  ${JSON.stringify(key)}: ${JSON.stringify(value)}`;
    const rows = Object.entries(value).map(([name, entry]) => `    ${JSON.stringify(name)}: ${JSON.stringify(entry)}`);
    return `  ${JSON.stringify(key)}: {\n${rows.join(",\n")}\n  }`;
  });
  return `{\n${fields.join(",\n")}\n}\n`;
}

const listModules = (repo: string): string[] =>
  fs
    .readdirSync(path.join(repo, SCRIPTS), { recursive: true, encoding: "utf8" })
    .map((name) => name.replaceAll("\\", "/"))
    .filter((name) => name.endsWith(".lua") && name !== "tests.lua");

const collectMetrics = ({ repo }: Checkout): Metrics =>
  JSON.parse(execFileSync(process.execPath, ["scripts/collect-metrics.js"], { cwd: repo, encoding: "utf8" }));

const COMMANDS = {
  coverage: [
    ["pnpm", "run", "test:coverage"],
    ["node", "scripts/check-crap.js"],
  ],
  branches: [["pnpm", "run", "test:branches"]],
};

/** Measures the Lua version and writes the record. Tests replace the options. */
export async function main({
  prepare = async (name: string) => prepareCheckout(name),
  run = runIn,
  collect = collectMetrics,
  commit = LUA_COMMIT,
  output = RECORD,
} = {}): Promise<LuaRecord> {
  const measure = async (name: keyof typeof COMMANDS) => {
    const checkout = await prepare(name);
    for (const [command = "", ...args] of COMMANDS[name]) {
      console.log(`${name}: ${[command, ...args].join(" ")}`);
      // oxlint-disable-next-line no-await-in-loop -- the second command reads the results of the first
      await run(checkout, command, ...args);
    }
    checkCommit(checkout, commit);
    return { checkout, results: readTestRun(checkout.data) };
  };

  // Each run has its own folder, so both games can run at the same time. When one fails, wait for the other game to end.
  const both = [measure("coverage"), measure("branches")] as const;
  await Promise.allSettled(both);
  const [coverage, branches] = await Promise.all(both);
  if (
    coverage.results.factorio !== branches.results.factorio ||
    !isDeepStrictEqual(coverage.results.tests, branches.results.tests)
  ) {
    throw new Error("the two runs have different tests, results or versions of Factorio");
  }

  // The scripts of that version expect both reports in the same folder.
  const report = "script-output/branches.info";
  fs.copyFileSync(path.join(branches.checkout.data, report), path.join(coverage.checkout.data, report));
  const metrics = collect(coverage.checkout);
  if (metrics.sha !== commit) throw new Error(`the metrics belong to ${metrics.sha}`);
  const record = createRecord(coverage.results, metrics, listModules(coverage.checkout.repo));
  fs.writeFileSync(output, format(record));

  // After a failure they stay, so that you can look at them. The first run after a day deletes them.
  for (const { checkout } of [coverage, branches]) {
    try {
      fs.rmSync(checkout.parent, { recursive: true, force: true });
    } catch (error) {
      // For example, Windows does not delete a file that another program has open. The record is complete anyway.
      console.warn(`Could not delete ${checkout.parent}: ${String(error)}`);
    }
  }
  return record;
}

const percent = (part: number, whole: number) => `${((100 * part) / whole).toFixed(1)} %`;

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  try {
    const { total, tests } = await main();
    console.log(
      `Wrote ${path.basename(RECORD)}: ${Object.keys(tests).length} tests, ` +
        `lines ${percent(total.coveredLines, total.lines)}, branches ${percent(total.coveredBranches, total.branches)}`,
    );
  } catch (error) {
    console.error(`Error: the record was not changed. ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}

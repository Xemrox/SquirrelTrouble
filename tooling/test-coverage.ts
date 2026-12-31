// Builds the mod, runs all runtime tests, and writes the line coverage of the mod to
// ../.factorio-test/script-output/lcov.info. The CRAP check also gets the coverage of each function, beside this file.
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { COVERAGE } from "./check-crap.ts";
import { isStarted } from "./is-started.ts";
import { runStoppable } from "./stoppable.ts";
import { BUILT_MOD, DATA, buildMod, run } from "./test-factorio.ts";
import { measureModules, readModules } from "./typescript-coverage.ts";

const ROOT = path.join(import.meta.dirname, "..");
const LCOV = path.join(DATA, "script-output/lcov.info");
const { factorioArgs } = JSON.parse<{ factorioArgs: string[] }>(
  fs.readFileSync(path.join(ROOT, "factorio-test.json"), "utf8"),
);

/** Reading fails when a file is gone, and that is a change too. */
function isUnchanged<T>(before: T, read: () => T): boolean {
  try {
    return isDeepStrictEqual(read(), before);
  } catch {
    return false;
  }
}

/** The tests replace them. */
export interface Options {
  build?: (options: { signal?: AbortSignal | undefined }) => Promise<number>;
  runTests?: (args: readonly string[], options: { signal?: AbortSignal | undefined }) => Promise<number>;
  readCode?: typeof readModules;
  measure?: typeof measureModules;
  report?: string;
  functions?: string;
  root?: string;
  /** Stops the build and the game. */
  signal?: AbortSignal;
}

/** Returns the exit code. */
export async function main({
  build = buildMod,
  runTests = run,
  readCode = readModules,
  measure = measureModules,
  report = LCOV,
  functions = COVERAGE,
  root = ROOT,
  signal,
}: Options = {}): Promise<number> {
  for (const old of [report, functions]) fs.rmSync(old, { force: true });
  const buildStatus = await build({ signal });
  if (buildStatus !== 0) return buildStatus;
  const modules = readCode(root, BUILT_MOD);

  // These arguments replace the ones in factorio-test.json, so pass those along.
  const gameArgs = [...factorioArgs, "--enable-unsafe-lua-debug-api"].map((arg) => `--factorio-args=${arg}`);
  const status = await runTests(["run", "--mod-path", BUILT_MOD, ...gameArgs], { signal });
  if (status !== 0) return status;
  if (!fs.existsSync(report)) {
    console.error(`Error: the test run wrote no coverage to ${report}`);
    return 1;
  }
  const measured = fs.readFileSync(report, "utf8");
  if (!isUnchanged(modules, () => readCode(root, BUILT_MOD))) {
    fs.rmSync(report);
    console.error(
      "Error: src/scripts/ or the built mod changed during the run, so the coverage does not fit the code. Run the command again.",
    );
    return 1;
  }
  const { coverage, lcov } = measure(modules, measured);
  fs.writeFileSync(report, lcov);
  fs.writeFileSync(functions, `${JSON.stringify(coverage, null, 2)}\n`);
  return 0;
}

if (isStarted(import.meta)) {
  void runStoppable((signal) => main({ signal }), "Coverage: stopped, no result");
}

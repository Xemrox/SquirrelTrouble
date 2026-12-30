// Builds the mod, runs all runtime tests, and writes the line coverage of the Lua and TypeScript code to
// ../.factorio-test/script-output/lcov.info. The CRAP check also gets the coverage of each TypeScript function, beside this file.
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { LCOV, TYPESCRIPT } from "./check-crap.ts";
import { runStoppable } from "./stoppable.ts";
import { BUILT_MOD, buildMod, run } from "./test-factorio.ts";
import { measureModules, readModules } from "./typescript-coverage.ts";

const ROOT = path.join(import.meta.dirname, "..");
const { factorioArgs }: { factorioArgs: string[] } = JSON.parse(
  fs.readFileSync(path.join(ROOT, "factorio-test.json"), "utf8"),
);

/** Removes the files that exist only in the built mod, because TypeScriptToLua wrote them. */
function keepSources(lcov: string, root: string): string {
  const records = lcov.split(/(?<=end_of_record\n)/);
  return records.filter((record) => fs.existsSync(path.join(root, /SF:(.*)/.exec(record)![1]!))).join("");
}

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
  build?: (options: { signal?: AbortSignal }) => Promise<number>;
  runTests?: (args: readonly string[], options: { signal?: AbortSignal }) => Promise<number>;
  readCode?: typeof readModules;
  measure?: typeof measureModules;
  report?: string;
  typescript?: string;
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
  typescript = TYPESCRIPT,
  root = ROOT,
  signal,
}: Options = {}): Promise<number> {
  for (const old of [report, typescript]) fs.rmSync(old, { force: true });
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
  fs.writeFileSync(report, keepSources(measured, root) + lcov);
  fs.writeFileSync(typescript, `${JSON.stringify(coverage, null, 2)}\n`);
  return 0;
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  void runStoppable((signal) => main({ signal }), "Coverage: stopped, no result");
}

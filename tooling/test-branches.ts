// Builds the mod, runs all runtime tests, and writes the branch coverage of the mod to
// ../.factorio-test/script-output/branches.info. It also prints the outcomes that never happened.
// This is a run of its own, because recorded conditions change which lines count as covered.
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { addRecorder, findUnrecorded, readModules, report as createReport } from "./branches.ts";
import { isStarted } from "./is-started.ts";
import { runStoppable } from "./stoppable.ts";
import { DATA, buildMod, run } from "./test-factorio.ts";

const ROOT = path.join(import.meta.dirname, "..");

/** Prints the error, and returns the exit code. */
function fail(message: string): number {
  console.error(`Error: ${message}`);
  return 1;
}

/** The tests replace them. */
export interface Options {
  build?: (options: { args: string[]; signal?: AbortSignal | undefined }) => Promise<number>;
  runTests?: (args: readonly string[], options: { signal?: AbortSignal | undefined }) => Promise<number>;
  root?: string;
  data?: string;
  /** Stops the build and the game. */
  signal?: AbortSignal | undefined;
}

/** Returns the exit code. */
export async function main({
  build = buildMod,
  runTests = run,
  root = ROOT,
  data = DATA,
  signal,
}: Options = {}): Promise<number> {
  const outcomesFile = path.join(data, "script-output/branches.txt");
  const report = path.join(data, "script-output/branches.info");
  const copy = path.join(data, "branches-mod");
  // A relative path, because WSL starts the Windows version of Node, which reads absolute paths differently.
  const mod = path.relative(root, copy).replaceAll("\\", "/");

  for (const old of [outcomesFile, report, copy]) fs.rmSync(old, { recursive: true, force: true });
  const modules = readModules(root);
  const buildStatus = await build({ args: ["--branches", mod], signal });
  if (buildStatus !== 0) return buildStatus;
  const unrecorded = findUnrecorded(modules, copy);
  if (unrecorded.length > 0) {
    return fail(
      `the built mod does not record these conditions. Is the code unreachable? Otherwise, extend tooling/branch-recorder.ts:\n${unrecorded.join("\n")}`,
    );
  }
  addRecorder(copy);

  const status = await runTests(["run", `--mod-path=${mod}`], { signal });
  if (status !== 0) return status;
  if (!fs.existsSync(outcomesFile)) return fail(`the test run wrote no branches to ${outcomesFile}`);
  if (!isDeepStrictEqual(readModules(root), modules)) {
    return fail("src/scripts/ changed during the run, so the branches do not fit the code. Run the command again.");
  }
  const outcomes = fs
    .readFileSync(outcomesFile, "utf8")
    .split("\n")
    .filter((outcome) => outcome.trim() !== "");
  if (outcomes.length === 0) return fail("the test run recorded no condition");
  const { lcov, summary } = createReport(modules, new Set(outcomes));
  fs.writeFileSync(report, lcov);
  console.log(summary);
  return 0;
}

if (isStarted(import.meta)) {
  void runStoppable((signal) => main({ signal }), "Branch coverage: stopped, no result");
}

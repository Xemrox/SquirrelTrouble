// Prints the results of the mutation tests of all modules of the mod as one line of JSON, for the dashboard:
// `node tooling/collect-mutation-metrics.ts <folder with the results>`.
import { isStarted } from "./is-started.ts";
import { listModScripts, readResults } from "./mutation-baseline.ts";
import type { Results } from "./mutation-results.ts";
import { readCommit } from "./read-commit.ts";

/** The part of the results that the metrics use. */
type Measured = Omit<Results, "mutantLines" | "changeLines">;

export function summarize(results: Map<string, Measured>, scripts: string[]) {
  const missing = scripts.filter((file) => !results.has(file));
  if (missing.length > 0) throw new Error(`No results for ${missing.join(", ")}`);
  const entries = [...results.values()];
  const [sha, ...others] = new Set(entries.map((entry) => entry.commit));
  if (others.length > 0) throw new Error(`The results come from different commits: ${[sha, ...others].join(", ")}`);

  const sum = (key: "mutants" | "noticed" | "timedOut") => entries.reduce((total, entry) => total + entry[key], 0);
  const mutants = sum("mutants");
  const noticed = sum("noticed");
  return {
    sha,
    // Rounded down, like the score of each script.
    score: Math.floor((noticed * 1000) / mutants) / 10,
    mutants,
    noticed,
    timedOut: sum("timedOut"),
    details: entries.map((entry) => ({
      file: entry.file.replace("src/scripts/", ""),
      score: entry.score,
      mutants: entry.mutants,
      noticed: entry.noticed,
      timedOut: entry.timedOut,
      survivors: entry.survivors,
    })),
  };
}

/** Returns the metrics of the results in the folder, the argument of the command. The tests replace the list of the modules, and what reads the commit. */
export function collect(folder: string | undefined, scripts = listModScripts(), read = readCommit) {
  if (folder === undefined) {
    throw new Error("Usage: node tooling/collect-mutation-metrics.ts <folder with the results>");
  }
  const metrics = summarize(readResults([folder], scripts), scripts);
  return { ...metrics, ...read(metrics.sha) };
}

if (isStarted(import.meta)) {
  console.log(JSON.stringify(collect(process.argv[2])));
}

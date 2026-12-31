// Prints the metrics of the last `pnpm run check:crap` and `pnpm run test:branches` as one line of JSON, for the dashboard.
import fs from "node:fs";
import path from "node:path";
import { LIMIT, scoreMod, type ScoredFunction } from "./check-crap.ts";
import type { MeasuredFunction } from "./functions.ts";
import { readCommit } from "./read-commit.ts";
import { DATA } from "./test-factorio.ts";

/** How many branches a function has, and how many of them the tests took. */
interface Branches {
  branches: number;
  taken: number;
}

/** The part of a function that the metrics use. */
type Counted = Omit<ScoredFunction, "end" | "coverage" | "shared"> & Branches;

/** Adds `branches` and `taken` to each function. A branch belongs to the innermost function around it. */
export function countBranches<T extends Pick<MeasuredFunction, "file" | "start" | "end">>(
  functions: T[],
  report: string,
): (T & Branches)[] {
  const result = functions.map((fn) => ({ ...fn, branches: 0, taken: 0 }));
  let file: string | undefined;
  for (const row of report.split("\n")) {
    if (row.startsWith("SF:")) file = row.slice(3);
    if (!row.startsWith("BRDA:")) continue;
    const [line, , , taken] = row.slice(5).split(",").map(Number);
    const [inner] = result
      .filter((fn) => fn.file === file && fn.start <= line! && line! <= fn.end)
      .toSorted((a, b) => a.end - a.start - (b.end - b.start));
    if (!inner) continue;
    inner.branches += 1;
    if (taken! > 0) inner.taken += 1;
  }
  return result;
}

export function summarize(functions: Counted[], tests: { passed: number }) {
  const sum = (key: "lines" | "hit" | keyof Branches) => functions.reduce((total, fn) => total + fn[key], 0);
  const percent = (part: "hit" | "taken", whole: "lines" | "branches") =>
    Math.round((sum(part) / sum(whole)) * 1000) / 10;
  return {
    tests: tests.passed,
    lineCoverage: percent("hit", "lines"),
    branchCoverage: percent("taken", "branches"),
    functions: functions.length,
    limit: LIMIT,
    aboveLimit: functions.filter((fn) => fn.crap > LIMIT).length,
    details: functions.map(({ name, file, start, complexity, crap, lines, hit, branches, taken }) => ({
      name,
      file: file.replace("src/scripts/", ""),
      line: start,
      complexity,
      crap,
      lines,
      hit,
      branches,
      taken,
    })),
  };
}

/** Returns the metrics of the last runs. The tests replace the folder with their results, and what reads the scores and the commit. */
export function collect(
  data = DATA,
  score: () => Pick<ReturnType<typeof scoreMod>, "functions"> = scoreMod,
  read = readCommit,
) {
  const { summary }: { summary: { passed: number } } = JSON.parse(
    fs.readFileSync(path.join(data, "test-results.json"), "utf8"),
  );
  const report = fs.readFileSync(path.join(data, "script-output/branches.info"), "utf8");
  return { ...read(), ...summarize(countBranches(score().functions, report), summary) };
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) console.log(JSON.stringify(collect()));

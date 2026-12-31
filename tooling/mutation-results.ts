// Turns the changes of a script, and what the tests did with them, into our results. The mutation tests of the TypeScript modules
// and of the tools use it.

export interface Report {
  results: {
    id: string;
    line: number;
    column: number;
    operator: string;
    original: string;
    replacement: string;
    category: string;
    /** The lines in which a changed line makes this change count for the mutation check. */
    lines: number[];
  }[];
}

export interface Survivor {
  line: number;
  column: number;
  code: string;
  operator: string;
  original: string;
  replacement: string;
  /** The same as in the report, when these are several lines. */
  lines?: number[];
}

export interface Results {
  file: string;
  commit: string;
  score: number;
  mutants: number;
  noticed: number;
  timedOut: number;
  survivors: Survivor[];
  mutantLines: number[];
  /** The lines in which a changed line makes a change count for the mutation check, for each change. */
  changeLines: number[][];
}

export function summarize(report: Report, code: string, file: string, commit: string): Results {
  // A change to the same code changes nothing, so no test can notice it.
  const mutants = report.results.filter((mutant) => mutant.original !== mutant.replacement);
  const failed = mutants.find(({ category }) => !["killed", "timed_out", "survived"].includes(category));
  if (failed) throw new Error(`line ${failed.line}: no result for a change, only "${failed.category}"`);

  const lines = code.split("\n");
  const readLine = (line: number) => {
    const text = lines[line - 1];
    if (text === undefined) throw new Error(`${file} has no line ${line}, but the report names a change there`);
    return text.trim();
  };
  const survivors = mutants
    .filter((mutant) => mutant.category === "survived")
    .toSorted((a, b) => a.line - b.line || a.column - b.column || (a.id < b.id ? -1 : 1))
    .map(({ line, column, operator, original, replacement, lines: own }) => ({
      line,
      column,
      code: readLine(line),
      operator,
      original,
      replacement,
      ...(own.length > 1 && { lines: own }),
    }));
  // They count as noticed, but many of them mean that the run itself got stuck.
  const timedOut = mutants.filter((mutant) => mutant.category === "timed_out").length;
  const noticed = mutants.length - survivors.length;
  // Rounded down, so that 79.96 % does not look like 80 %.
  const score = mutants.length === 0 ? 100 : Math.floor((noticed * 1000) / mutants.length) / 10;
  // One line number for each change, so that the mutation check can score a part of the script.
  const mutantLines = mutants.map(({ line }) => line).toSorted((a, b) => a - b);
  return {
    file,
    commit,
    score,
    mutants: mutants.length,
    noticed,
    timedOut,
    survivors,
    mutantLines,
    changeLines: mutants.map(({ lines: own }) => own),
  };
}

export const scoreLine = (results: Pick<Results, "score" | "noticed" | "mutants" | "timedOut">): string =>
  `Mutation score: ${results.score} % (${results.noticed} of ${results.mutants} changes noticed, ${results.timedOut} by a timeout)`;

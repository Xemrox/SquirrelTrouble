// The command `pnpm run test:mutation src/scripts/<path>.ts`: measures one or several modules, and writes the results of each in the
// format of the Lua scripts to mutation-reports/, as data and as a web page. `pnpm run check:mutation` uses it too.
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { measureModules, type Measured, type Options } from "./measure.ts";

const ROOT = path.join(import.meta.dirname, "../..");
const RESULTS = "mutation-reports";

const require = createRequire(import.meta.url);
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the scripts have no types
const { scoreLine, summarize } = require("../../scripts/mutation-results.js") as {
  scoreLine: (results: Results) => string;
  summarize: (report: object, code: string, file: string, commit: string) => Omit<Results, "untranslatable">;
};
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see above
const { currentCommit, shorten, toLuaReport } = require("../../scripts/test-mutation.js") as {
  currentCommit: () => string;
  shorten: (code: string) => string;
  toLuaReport: (measured: Measured) => object;
};
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see above
const { readEnv } = require("../../scripts/test-factorio.js") as { readEnv: () => NodeJS.ProcessEnv };

export interface Results {
  file: string;
  commit: string;
  score: number;
  mutants: number;
  noticed: number;
  timedOut: number;
  survivors: {
    line: number;
    column: number;
    code: string;
    operator: string;
    original: string;
    replacement: string;
    lines?: number[];
  }[];
  mutantLines: number[];
  /** The lines in which a changed line makes a change count for the mutation check, for each change. */
  changeLines: number[][];
  /** Changes that do not count, because TypeScriptToLua cannot translate them. */
  untranslatable: { line: number; column: number; operator: string; replacement: string; reason: string }[];
}

/** The name of a Lua script contains no dot, so `util-position.ts` never replaces its results. */
const nameOf = (file: string) => file.replace("src/scripts/", "").replaceAll("/", "-");

export function toResults(measured: Measured, file: string, commit: string): Results {
  const results = summarize(toLuaReport(measured), measured.source, file, commit);
  const survivors = results.survivors.map((survivor) => ({
    ...survivor,
    original: shorten(survivor.original),
    replacement: shorten(survivor.replacement),
  }));
  // Columns start with 0, like those of the survivors.
  const untranslatable = measured.leftOut.map(({ location, mutatorName, replacement, reason }) => ({
    line: location.start.line,
    column: location.start.column - 1,
    operator: mutatorName,
    replacement: shorten(replacement),
    reason,
  }));
  return { ...results, survivors, untranslatable };
}

/** The page of Stryker, which shows each change in the code. */
export function toWebPage({ source, mutants, leftOut }: Measured, file: string): string {
  const errors = leftOut.map(({ reason, ...change }) => ({ ...change, status: "CompileError", statusReason: reason }));
  const report = {
    schemaVersion: "1",
    thresholds: { high: 80, low: 80 },
    files: { [file]: { language: "typescript", source, mutants: [...mutants, ...errors] } },
  };
  const script = fs.readFileSync(require.resolve("mutation-testing-elements/dist/mutation-test-elements.js"), "utf8");
  return `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>${file}</title></head>
<body>
<mutation-test-report-app titlePostfix="${file}"></mutation-test-report-app>
<script>${script}</script>
<script>document.querySelector("mutation-test-report-app").report = ${JSON.stringify(report).replaceAll("<", "\\u003c")};</script>
</body>
</html>
`;
}

export function findFactorio(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): string {
  const factorio = env["FACTORIO_LINUX_PATH"] || env["FACTORIO_PATH"];
  // In WSL, a Factorio of Windows cannot use the files of Linux.
  if (!factorio || !fs.existsSync(factorio) || (platform !== "win32" && factorio.endsWith(".exe"))) {
    throw new Error(
      "Set FACTORIO_PATH in .env.local to Factorio, or in WSL FACTORIO_LINUX_PATH to a Factorio for Linux",
    );
  }
  return factorio;
}

export function readWorkers(value = "4"): number {
  const workers = Number(value);
  if (!Number.isInteger(workers) || workers < 1) {
    throw new Error(`WORKERS must be the number of games at the same time, for example 4, and not "${value}"`);
  }
  return workers;
}

const log = (message: string) => console.log(message);

const isModule = (file: string) =>
  /^src\/scripts\/.+\.ts$/.test(file) && fs.statSync(path.join(ROOT, file), { throwIfNoEntry: false })?.isFile();

type Measure = (modules: string[], options: Pick<Options, "signal" | "log" | "report">) => Promise<void>;

const measureInGames: Measure = (modules, options) =>
  measureModules(modules, {
    ...options,
    factorio: findFactorio(readEnv()),
    workers: readWorkers(process.env["WORKERS"]),
  });

const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));

const showError = (file: string, message: string) => console.error(`Error: no result for ${file}: ${message}`);

/**
 * Returns the results of each module that could be measured, in any order. For each other one it prints the reason.
 * The signal stops the run.
 */
export async function measureTypeScript(
  files: string[],
  {
    signal,
    measure = measureInGames,
    folder = path.join(ROOT, RESULTS),
    findCommit = () => currentCommit(),
  }: { signal: AbortSignal; measure?: Measure; folder?: string; findCommit?: () => string },
): Promise<Results[]> {
  const found: Results[] = [];
  const reportOf = (file: string) => path.join(folder, nameOf(file));
  try {
    // First, so that nobody reads old results after a run that stops.
    for (const file of files)
      for (const type of ["json", "html"]) fs.rmSync(`${reportOf(file)}.${type}`, { force: true });
    for (const file of files) if (!isModule(file)) showError(file, "there is no such module");
    const modules = [...new Set(files.filter(isModule))];
    if (modules.length === 0) return [];
    const commit = findCommit();
    await measure(modules, {
      signal,
      log,
      report(file, measured) {
        if (measured instanceof Error) {
          showError(file, measured.message);
          return;
        }
        // An error here must not stop the other modules.
        try {
          const results = toResults(measured, file, commit);
          const report = reportOf(file);
          fs.mkdirSync(path.dirname(report), { recursive: true });
          fs.writeFileSync(`${report}.html`, toWebPage(measured, file));
          fs.writeFileSync(`${report}.json`, `${JSON.stringify(results, null, 2)}\n`);
          found.push(results);
          log(
            `${file}\n${scoreLine(results)}\nResults: ${RESULTS}/${nameOf(file)}.json, ${RESULTS}/${nameOf(file)}.html`,
          );
        } catch (error) {
          showError(file, describe(error));
        }
      },
    });
  } catch (error) {
    console.error(`Error: ${describe(error)}`);
  }
  return found;
}

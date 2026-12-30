// The command `pnpm run test:mutation src/scripts/<path>.ts`: measures one module, and writes the results in the format of the
// Lua scripts to mutation-reports/, as data and as a web page.
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { measureModule, type Measured } from "./measure.ts";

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
  survivors: { line: number; column: number; code: string; operator: string; original: string; replacement: string }[];
  mutantLines: number[];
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

const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/** Returns the exit code. */
export async function main(file: string): Promise<number> {
  const report = path.join(ROOT, RESULTS, nameOf(file));
  const stop = new AbortController();
  const interrupt = (signal: NodeJS.Signals) => stop.abort(new Error(`Stopped by ${signal}`));
  for (const signal of SIGNALS) process.on(signal, interrupt);
  try {
    // First, so that nobody reads old results after a run that stops.
    for (const type of ["json", "html"]) fs.rmSync(`${report}.${type}`, { force: true });
    if (!fs.existsSync(path.join(ROOT, file))) throw new Error(`${file} does not exist`);
    const commit = currentCommit();
    const measured = await measureModule(file, {
      factorio: findFactorio(readEnv()),
      workers: readWorkers(process.env["WORKERS"]),
      signal: stop.signal,
      log,
    });

    const results = toResults(measured, file, commit);
    fs.mkdirSync(path.dirname(report), { recursive: true });
    fs.writeFileSync(`${report}.html`, toWebPage(measured, file));
    fs.writeFileSync(`${report}.json`, `${JSON.stringify(results, null, 2)}\n`);
    log(`${scoreLine(results)}\nResults: ${RESULTS}/${nameOf(file)}.json, ${RESULTS}/${nameOf(file)}.html`);
    return 0;
  } catch (error) {
    console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  } finally {
    for (const signal of SIGNALS) process.off(signal, interrupt);
  }
}

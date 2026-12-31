// Mutation test: changes a script in many small ways and checks that the tests notice.
//
//   pnpm run test:mutation src/scripts/regions/math.ts...     one or several TypeScript modules of the mod: see tooling/mutation/
//   pnpm run test:mutation tooling/functions.ts               a tool, works on every system without Factorio
//
// For tools, Stryker makes the changes. The results go to mutation-reports-node/ in the same format as for the modules.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { isStarted } from "./is-started.ts";
import type { Change, Position } from "./mutation/instrument.ts";
import { scoreLine, summarize, type Report, type Results } from "./mutation-results.ts";
import { runChild, runStoppable } from "./stoppable.ts";

const ROOT = path.join(import.meta.dirname, "..");
const STRYKER = path.join(ROOT, "node_modules/@stryker-mutator/core/bin/stryker.js");
const RESULTS = "mutation-reports-node";
// A changed copy could end all programs on the computer. A URL has no spaces, which NODE_OPTIONS would split.
const GUARD = pathToFileURL(path.join(ROOT, "tooling/mutation-guard.ts")).href;
// Everything that the tests read. Stryker runs them in a copy of these files.
const INPUTS = [
  ".oxlintrc.json",
  "factorio-test.json",
  "package.json",
  "squirrel_madness",
  "src",
  "tooling",
  "tools",
  "tsconfig.base.json",
];
const USAGE = `Usage: test-mutation.ts <script>
  src/scripts/<path of the TypeScript file>...  (several share the first run of all tests)
  tooling/<path of the TypeScript file>`;

// A change that crashes a test file while it loads is a RuntimeError, so the tests noticed it.
const CATEGORIES: Record<string, string> = {
  Killed: "killed",
  RuntimeError: "killed",
  Timeout: "timed_out",
  Survived: "survived",
  NoCoverage: "survived",
};

/** The part of a test runner of Stryker that we pass on. */
interface TestRunner {
  capabilities: () => unknown;
  init: () => unknown;
  dryRun: (options: unknown) => Promise<object>;
  mutantRun: (options: unknown) => unknown;
}

interface Injector {
  injectFunction: (factory: unknown) => TestRunner;
}

/**
 * Runs the test files like the runner of Stryker, but does not say which changes they reach. Stryker sees this only in the process of
 * the test itself, and would skip the changes that a tool runs in a process of its own.
 */
function createToolRunner(injector: Injector): TestRunner {
  // Loaded only here, because other tools load this file too.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- its types need a package that we do not install
  const { strykerPlugins: plugins } = createRequire(import.meta.url)("@stryker-mutator/tap-runner") as {
    strykerPlugins: { factory: unknown }[];
  };
  const runner = injector.injectFunction(plugins[0]?.factory);
  return {
    capabilities: () => runner.capabilities(),
    init: () => runner.init(),
    dryRun: async (options) => ({ ...(await runner.dryRun(options)), mutantCoverage: undefined }),
    mutantRun: (options) => runner.mutantRun(options),
  };
}
createToolRunner.inject = ["$injector"];

/** The part of a node of the syntax tree that we read. */
interface SyntaxNode {
  /** What a call calls. */
  callee?: { type?: string; name?: string };
}

// With a changed `isStarted(import.meta)`, a test that loads a file would also start it, and with it Factorio or Stryker.
const START_CONDITION = "The condition of the start block";
const startCondition = {
  kind: "Ignore",
  name: "start-condition",
  value: {
    shouldIgnore: ({ node }: { node: SyntaxNode }) => (node.callee?.name === "isStarted" ? START_CONDITION : undefined),
  },
};
const toolTests = { kind: "TestRunner", name: "tool-tests", factory: createToolRunner };
/** Stryker loads this file as a plugin, and reads this list. */
export const strykerPlugins = [startCondition, toolTests] as const;

function strykerConfig(file: string, folder: string, webPage: string, workers: number) {
  return {
    mutate: [file],
    concurrency: workers,
    testRunner: toolTests.name,
    plugins: ["@stryker-mutator/tap-runner", import.meta.filename],
    ignorers: [startCondition.name],
    // Otherwise Stryker writes a comment into all TypeScript files, and the tests read some of them.
    disableTypeChecks: false,
    // Stryker measures the time of the tests while nothing else runs. Later, several slow tests that compile run at the same time. With
    // its normal factor of 1.5, almost all changes of such a tool ran into the time limit, and counted as noticed.
    timeoutFactor: 5,
    tap: {
      testFiles: [testOf(file)],
      // Newer versions of Node print another format by default.
      nodeArgs: ["--test-reporter=tap"],
    },
    ignorePatterns: ["**", ...INPUTS.flatMap((input) => [`!${input}`, `!${input}/**`])],
    // Not in the repository, because a stopped run leaves its copies, and other checks would read them there.
    tempDirName: path.join(folder, "copies"),
    reporters: ["json", "html"],
    jsonReporter: { fileName: path.join(folder, "report.json") },
    htmlReporter: { fileName: webPage },
  };
}

const unixLines = (code: string) => code.replaceAll("\r\n", "\n");

/** Returns the code between two positions of a Stryker report, where lines and columns start with 1. */
function cut(code: string, { start, end }: Change["location"]): string {
  const rows = code.split("\n").slice(start.line - 1, end.line);
  if (rows.length === 0) throw new Error(`The code has no line ${start.line}, but the report names a change there`);
  const cutRow = (row: string, index: number) =>
    row.slice(index === 0 ? start.column - 1 : 0, index === rows.length - 1 ? end.column - 1 : undefined);
  return rows.map(cutRow).join("\n");
}

const CONTAINERS = ["BlockStatement", "ObjectLiteral", "ArrayDeclaration"];
const toNumber = ({ line, column }: Position) => line * 1e6 + column;

/**
 * Returns the lines in which a changed line makes this change count for the mutation check. A container, such as the block of a
 * whole function, counts only for its first line, and a change around containers not for the lines inside of them.
 */
function findOwnLines(change: Change, containers: Change[]): number[] {
  const { start, end } = change.location;
  if (containers.includes(change)) return [start.line];
  const inside = containers.filter(
    ({ location }) => toNumber(location.start) >= toNumber(start) && toNumber(location.end) <= toNumber(end),
  );
  return Array.from({ length: end.line - start.line + 1 }, (_, i) => start.line + i).filter(
    (line) => !inside.some(({ location }) => location.start.line < line && line < location.end.line),
  );
}

/** The part of a Stryker report about one file. */
export interface FileReport {
  source: string;
  mutants: (Change & { status: string; statusReason?: string })[];
}

/** Turns the part of a Stryker report about one file into the format that summarize() reads. */
export function toReport({ source, mutants }: FileReport): Report {
  const code = unixLines(source);
  // Stryker also changes a whole `for` without a condition, and a whole `case`.
  const containers = mutants.filter(
    ({ mutatorName, location }) =>
      CONTAINERS.includes(mutatorName) || /^(for|case|default)\b/.test(cut(code, location)),
  );
  return {
    results: mutants
      .filter(({ statusReason }) => statusReason !== START_CONDITION)
      .map((mutant) => ({
        id: mutant.id,
        line: mutant.location.start.line,
        column: mutant.location.start.column - 1,
        operator: mutant.mutatorName,
        original: cut(code, mutant.location),
        replacement: unixLines(mutant.replacement),
        category: CATEGORIES[mutant.status] ?? mutant.status,
        lines: findOwnLines(mutant, containers),
      })),
  };
}

/**
 * A removed function body can be long, and its position is enough to find it. The number changes with the whole text, so that the
 * excuse for one harmless block in the baseline never covers another one with the same first and last line.
 */
export function shorten(code: string): string {
  if (!code.includes("\n")) return code;
  const [first, last] = [code.slice(0, code.indexOf("\n")), code.slice(code.lastIndexOf("\n"))] as const;
  const hash = createHash("sha256").update(code).digest("hex").slice(0, 8);
  return `${first.trimEnd()} … ${last.trim()} #${hash}`;
}

/** "tooling-mutation-main" for tooling/mutation/main.ts. */
const nameOf = (file: string) => file.replace(/\.ts$/, "").replaceAll("/", "-");

/** Every tool, but not its tests. */
export const listTools = (): string[] =>
  fs
    .readdirSync(path.join(ROOT, "tooling"), { recursive: true, encoding: "utf8" })
    .map((name) => `tooling/${name.replaceAll("\\", "/")}`)
    .filter((file) => /(?<!\.d)\.ts$/.test(file) && !file.startsWith("tooling/tests/"))
    .toSorted();

/** The test of a tool: tooling/tests/mutation-main.test.ts for tooling/mutation/main.ts. */
export const testOf = (tool: string): string =>
  tool.replace(/^tooling\/(.*)\.ts$/, (_, name: string) => `tooling/tests/${name.replaceAll("/", "-")}.test.ts`);

export const runGit = (...args: string[]): string =>
  execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 1024 ** 3 });

export function currentCommit(git = runGit): string {
  const changes = git("status", "--porcelain", "--untracked-files=all", "--", ...INPUTS, "pnpm-lock.yaml");
  return git("rev-parse", "HEAD").trim() + (changes === "" ? "" : "-dirty");
}

/**
 * Ends the programs that the tests of a changed copy left running, for example an endless loop in a stand-in for the game. They are
 * those with our temporary folder, or one inside of it, in their variables. Only Linux shows these, so on other systems such programs
 * stay.
 */
function endLeftovers(temp: string): void {
  if (process.platform !== "linux") return;
  // One of them can start another one in the meantime, so it looks again. An ended program has no variables. The limit is for one that
  // cannot end.
  for (let round = 0, found = true; found && round < 100; round += 1) {
    found = false;
    for (const pid of listPrograms()) {
      try {
        const variables = fs.readFileSync(`/proc/${pid}/environ`, "utf8").split("\0");
        if (variables.some((variable) => `${variable}/`.startsWith(`TMPDIR=${temp}/`))) {
          process.kill(Number(pid), "SIGKILL");
          found = true;
        }
      } catch {
        // It has ended, or belongs to another user.
      }
    }
  }
}

function listPrograms(): string[] {
  try {
    return fs.readdirSync("/proc").filter((name) => /^\d+$/.test(name));
  } catch {
    // Some containers have no /proc. This must not fail a good run.
    return [];
  }
}

/** The tests replace all of them except the signal, which stops the run. */
export interface RunOptions {
  root?: string;
  spawn?: typeof runChild;
  signal?: AbortSignal;
  commit?: string;
  workers?: number;
}

/** Measures the tool in one run of Stryker, and returns its results. It also stores them in mutation-reports-node/. */
async function runStryker(
  file: string,
  {
    root = ROOT,
    spawn = runChild,
    signal,
    commit = currentCommit(),
    workers = Number(process.env["WORKERS"] ?? 4),
  }: RunOptions,
): Promise<Results> {
  const resultFile = path.join(root, RESULTS, `${nameOf(file)}.json`);
  const webPage = path.join(root, RESULTS, `${nameOf(file)}.html`);
  // After a failed run, nobody must take older results for new ones.
  for (const old of [webPage, resultFile]) fs.rmSync(old, { force: true });
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "stryker-"));
  // Stryker stops a test file at its first failure, so its temporary files stay. Here, they are deleted with the others.
  const temp = path.join(folder, "temp");
  fs.mkdirSync(temp);
  try {
    const report = path.join(folder, "report.json");
    const config = path.join(folder, "config.json");
    fs.writeFileSync(config, JSON.stringify(strykerConfig(file, folder, webPage, workers)));
    // A changed script can start what its tests never start. So it finds no game, and the copy has no .env.local.
    const noGame = path.join(folder, "no-game");
    // An endless change can use up all memory. Then the system ends any process, and an innocent change would count as noticed.
    // The guard is not a changed copy, because the path leads to this checkout.
    const nodeOptions = [process.env["NODE_OPTIONS"], `--import=${GUARD}`, "--max-old-space-size=2048"]
      .filter(Boolean)
      .join(" ");
    const env = {
      ...process.env,
      NODE_OPTIONS: nodeOptions,
      FACTORIO_PATH: noGame,
      FACTORIO_LINUX_PATH: noGame,
      TMPDIR: temp,
      TEMP: temp,
      TMP: temp,
    };
    const args = [STRYKER, "run", config];
    const { status, error } = await spawn(process.execPath, args, { cwd: root, env, stdio: "inherit" }, signal);
    if (status !== 0) throw new Error("Stryker failed, see the output above", { cause: error });

    const { files } = JSON.parse<{ files: Record<string, FileReport> }>(fs.readFileSync(report, "utf8"));
    const fileReport = files[file];
    if (!fileReport) throw new Error(`The report of Stryker has no results for ${file}`);
    const results = summarize(toReport(fileReport), fileReport.source, file, commit);
    results.survivors = results.survivors.map((survivor) => ({
      ...survivor,
      original: shorten(survivor.original),
      replacement: shorten(survivor.replacement),
    }));
    fs.mkdirSync(path.join(root, RESULTS), { recursive: true });
    fs.writeFileSync(resultFile, `${JSON.stringify(results, null, 2)}\n`);
    return results;
  } finally {
    endLeftovers(temp);
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

/**
 * Measures the given tools, for example ["tooling/functions.ts"], and returns the results of each. Each has its own run with only
 * its own test, because the tests of all tools together need more than a minute.
 */
export async function measureTools(files: string[], options: RunOptions = {}): Promise<Results[]> {
  const { root = ROOT } = options;
  const results = [];
  for (const file of files) {
    const test = testOf(file);
    if (!fs.existsSync(path.join(root, test))) throw new Error(`${file} has no test of its own. Write ${test}`);
    results.push(await runStryker(file, options));
  }
  return results;
}

/** Returns the path of a script as our lists name it, also from a path as Windows completes it. */
export const normalize = (file: string): string => path.posix.join(file.replaceAll("\\", "/"), ".");

/**
 * Measures TypeScript modules together, and returns the results of those that have one. It is loaded only here, because it needs the
 * packages of the build.
 */
export async function measureTypeScript(files: string[], options: { signal: AbortSignal }) {
  const { measureTypeScript: measure } = await import("./mutation/main.ts");
  return measure(files, options);
}

type Measure<Result> = (files: string[], options: { signal: AbortSignal }) => Promise<Result[]>;
type Scored = Pick<Results, "file" | "score" | "mutants" | "noticed" | "timedOut">;

/** The tests replace all of them except the signal, which stops the run. */
export interface Options {
  tools?: string[];
  measureTool?: Measure<Scored>;
  measureTs?: Measure<Pick<Results, "file">>;
  signal?: AbortSignal;
  out?: { log: (line: string) => void; error: (line: string) => void };
}

/** Returns the exit code. */
export async function main(
  args: string[],
  {
    tools = listTools(),
    measureTool = measureTools,
    measureTs = measureTypeScript,
    signal = new AbortController().signal,
    out = console,
  }: Options = {},
): Promise<number> {
  const names = args.map(normalize);
  if (names.length > 0 && names.every((file) => /^src\/scripts\/.+\.ts$/.test(file))) {
    const results = await measureTs(names, { signal });
    return names.every((name) => results.some(({ file }) => file === name)) ? 0 : 1;
  }

  const [name = ""] = names;
  if (args.length !== 1 || !tools.includes(name)) {
    out.error(USAGE);
    return 1;
  }
  for (const results of await measureTool([name], { signal })) {
    const report = `${RESULTS}/${nameOf(results.file)}`;
    out.log(`${scoreLine(results)}\nResults: ${report}.json, ${report}.html`);
  }
  return 0;
}

if (isStarted(import.meta)) {
  void runStoppable((signal) => main(process.argv.slice(2), { signal }), "Mutation tests: stopped, no result");
}

import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { summarize } from "../mutation-results.ts";
import {
  currentCommit,
  listNodeScripts,
  listTools,
  main,
  measureNodeScripts,
  measureTools,
  measureTypeScript,
  shorten,
  strykerPlugins,
  testOf,
  toReport,
  type FileReport,
} from "../test-mutation.ts";
import type { runChild } from "../stoppable.ts";

const FILE = "scripts/a.js";
const CODE = "const add = (a, b) => {\r\n  return a + b;\r\n};\r\nif (require.main === module) add(1, 2);\r\n";

// Lines and columns start with 1 in the report of Stryker, and the end is the column after the last character.
type Mutant = FileReport["mutants"][number];
type Place = [line: number, column: number];

function mutant(
  status: string,
  [line, column]: Place,
  [endLine, endColumn]: Place,
  replacement: string,
  extra?: Partial<Mutant>,
): Mutant {
  return {
    id: "1",
    mutatorName: "ArithmeticOperator",
    replacement,
    status,
    location: { start: { line, column }, end: { line: endLine, column: endColumn } },
    ...extra,
  };
}
const plus = (status: string, extra?: Partial<Mutant>) => mutant(status, [2, 10], [2, 15], "a - b", extra);

const run = (...mutants: Mutant[]) => summarize(toReport({ source: CODE, mutants }), CODE, FILE, "abc");

test("a survivor of Stryker has the format of a Lua survivor, with columns that start with 0", () => {
  assert.deepEqual(run(plus("Survived")).survivors, [
    {
      line: 2,
      column: 9,
      code: "return a + b;",
      operator: "ArithmeticOperator",
      original: "a + b",
      replacement: "a - b",
    },
  ]);
});

test("a survivor over several lines keeps its whole code", () => {
  const [survivor] = run(mutant("Survived", [1, 23], [3, 2], "{\r\n}")).survivors;
  assert.equal(survivor?.original, "{\n  return a + b;\n}");
  assert.equal(survivor?.replacement, "{\n}");
});

test("a change that no test reaches counts as not noticed", () => {
  const { score, noticed, mutants, survivors, mutantLines } = run(plus("Killed"), plus("NoCoverage"), plus("Survived"));
  assert.deepEqual([score, noticed, mutants, survivors.length, mutantLines], [33.3, 1, 3, 2, [2, 2, 2]]);
});

test("a change that makes the test file crash counts as noticed", () => {
  assert.equal(run(plus("RuntimeError")).score, 100);
});

test("a change that makes the tests hang counts as noticed by a timeout", () => {
  const { score, timedOut } = run(plus("Timeout"));
  assert.deepEqual([score, timedOut], [100, 1]);
});

const condition = (object: string, property: string) => ({
  node: {
    type: "BinaryExpression",
    left: {
      type: "MemberExpression",
      object: { type: "Identifier", name: object },
      property: { type: "Identifier", name: property },
    },
  },
});

test("the condition of the start block does not count, because a change would run the script inside of the tests", () => {
  const [{ value: ignorer }] = strykerPlugins;
  const statusReason = ignorer.shouldIgnore(condition("require", "main"));
  assert.ok(statusReason);
  assert.equal(run(plus("Killed"), plus("Ignored", { statusReason })).mutants, 1);
});

// `import.meta.main ?? process.argv[1] === import.meta.filename`, and the same with another field.
const metaCondition = (property: string) => ({
  node: {
    type: "LogicalExpression",
    left: {
      type: "MemberExpression",
      object: { type: "MetaProperty" },
      property: { type: "Identifier", name: property },
    },
  },
});

test("the condition of the start block of a tool does not count either", () => {
  const [{ value: ignorer }] = strykerPlugins;
  assert.equal(ignorer.shouldIgnore(metaCondition("main")), ignorer.shouldIgnore(condition("require", "main")));
  assert.equal(ignorer.shouldIgnore(metaCondition("filename")), undefined);
});

test("every other condition counts", () => {
  const [{ value: ignorer }] = strykerPlugins;
  const others = [
    condition("require", "cache"),
    condition("process", "main"),
    { node: { type: "Identifier", name: "a" } },
    { node: { type: "BinaryExpression", left: { type: "Identifier", name: "a" } } },
  ];
  assert.deepEqual(
    others.map((other) => ignorer.shouldIgnore(other)),
    [undefined, undefined, undefined, undefined],
  );
});

test("a change that a comment in the script hides is an error", () => {
  assert.throws(() => run(plus("Ignored", { statusReason: "Ignored using a comment" })), /line 2: no result/);
});

/** The settings of Stryker, as it reads them. */
interface Config {
  mutate: string[];
  concurrency: number;
  testRunner: string;
  plugins: string[];
  ignorers: string[];
  disableTypeChecks: boolean;
  timeoutFactor: number;
  tap: { testFiles: string[]; nodeArgs: string[] };
  ignorePatterns: string[];
  tempDirName: string;
  reporters: string[];
  jsonReporter: { fileName: string };
  htmlReporter: { fileName: string };
}

interface Run {
  command: string;
  args: string[];
  options: { cwd: unknown; stdio: unknown; env: NodeJS.ProcessEnv };
  config: Config;
}

// Stands in for Stryker: it finds its settings in the file from the command line, and writes its report where they say.
function setUp(t: TestContext, mutants: Mutant[], status: number | ((config: Config) => number) = 0, buildStatus = 0) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mutation-node-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const runs: Run[] = [];
  const runsBeforeBuild: number[] = [];
  const standIn = async (...[command, args, { cwd, stdio, env = {} }]: Parameters<typeof runChild>) => {
    const config: Config = JSON.parse(fs.readFileSync(args.at(-1)!, "utf8"));
    runs.push({ command, args, options: { cwd, stdio, env }, config });
    const files = Object.fromEntries(config.mutate.map((file) => [file, { source: CODE, mutants }]));
    if (status !== 1) fs.writeFileSync(config.jsonReporter.fileName, JSON.stringify({ files }));
    return { status: typeof status === "function" ? status(config) : status };
  };
  const build = async () => {
    runsBeforeBuild.push(runs.length);
    return buildStatus;
  };
  const read = (name: string) => JSON.parse(fs.readFileSync(path.join(root, "mutation-reports-node", name), "utf8"));
  const options = { root, build, spawn: standIn, commit: "abc", workers: 2 };
  // Each tool has a test, except the one that is called untested.
  const measureTool = (...files: string[]) => {
    fs.mkdirSync(path.join(root, "tooling/tests"), { recursive: true });
    for (const file of files) if (!file.includes("untested")) fs.writeFileSync(path.join(root, testOf(file)), "");
    return measureTools(files, options);
  };
  return {
    root,
    runs,
    runsBeforeBuild,
    read,
    measureTool,
    measure: (files: string[]) => measureNodeScripts(files, options),
  };
}

test("each measured script gets its own results, stored and returned", async (t) => {
  const { measure, read } = setUp(t, [plus("Killed"), plus("NoCoverage")]);
  const results = await measure(["scripts/a.js", "scripts/b.js"]);

  assert.deepEqual(
    results.map(({ file, commit, score }) => [file, commit, score]),
    [
      ["scripts/a.js", "abc", 50],
      ["scripts/b.js", "abc", 50],
    ],
  );
  assert.deepEqual([read("a.json"), read("b.json")], results);
});

test("a survivor over several lines is stored with its first and last line only", async (t) => {
  const { measure } = setUp(t, [mutant("Survived", [1, 23], [3, 2], "{ \n  a;\n  b;\n  }"), plus("Survived")]);
  const [results] = await measure(["scripts/a.js"]);
  const [long, short] = results!.survivors;
  assert.match(long!.original, /^\{ … \} #[0-9a-f]{8}$/);
  assert.match(long!.replacement, /^\{ … \} #[0-9a-f]{8}$/);
  assert.deepEqual([short!.original, short!.replacement], ["a + b", "a - b"]);
});

test("the mod is built once before Stryker starts, because some tests read the built mod", async (t) => {
  const { measure, runs, runsBeforeBuild } = setUp(t, [plus("Killed")]);
  await measure(["scripts/a.js", "scripts/b.js"]);
  assert.deepEqual([runsBeforeBuild, runs.length], [[0], 1]);
});

test("Stryker does not start after a build that failed", async (t) => {
  const { measure, runs } = setUp(t, [plus("Killed")], 0, 2);
  await assert.rejects(measure(["scripts/a.js"]), /The build of the mod failed/);
  assert.deepEqual(runs, []);
});

const at = (mutatorName: string, start: Place, end: Place) => ({
  ...mutant("Survived", start, end, "x"),
  mutatorName,
});

test("a change around several lines counts for its own lines, but not for those inside of a block, object, or list", () => {
  const code = "f(() => {\n  a();\n  b();\n}) &&\n  c() &&\n  g({\n    d,\n  });\n";
  const mutants = [
    at("LogicalOperator", [1, 1], [8, 5]),
    at("BlockStatement", [1, 9], [4, 2]),
    at("ObjectLiteral", [6, 5], [8, 4]),
    at("ArithmeticOperator", [5, 3], [5, 6]),
  ];
  const { changeLines, survivors } = summarize(toReport({ source: code, mutants }), code, FILE, "abc");
  assert.deepEqual(changeLines, [[1, 4, 5, 6, 8], [1], [6], [5]]);
  assert.deepEqual(
    survivors.map(({ line, lines }) => [line, lines]),
    [
      [1, [1, 4, 5, 6, 8]],
      [1, undefined],
      [5, undefined],
      [6, undefined],
    ],
  );
});

test("a change inside of a block that starts and ends in the same lines counts for all its lines", () => {
  const code = "const f = () => { return a &&\n  b &&\n  c; };\n";
  const mutants = [at("BlockStatement", [1, 17], [3, 7]), at("LogicalOperator", [1, 26], [3, 4])];
  assert.deepEqual(summarize(toReport({ source: code, mutants }), code, FILE, "abc").changeLines, [[1], [1, 2, 3]]);
});

// Returns the lines of each change in the code. Each change is a kind and its text, which must be in the code once.
function linesOf(code: string, ...changes: [mutatorName: string, text: string][]) {
  const positionOf = (index: number): Place => {
    const rows = code.slice(0, index).split("\n");
    return [rows.length, rows.at(-1)!.length + 1];
  };
  const mutants = changes.map(([mutatorName, text]) => {
    const start = code.indexOf(text);
    return { ...mutant("Survived", positionOf(start), positionOf(start + text.length), "x"), mutatorName };
  });
  return summarize(toReport({ source: code, mutants }), code, FILE, "abc").changeLines;
}

test("a container at the start or at the end of a change is inside of it, and one that ends with the change can be around it", () => {
  const list = "[\n  a,\n  b,\n]",
    object = "{\n  d,\n  e,\n}";
  const code = `${list}.length > 1 &&\n${object}`;
  assert.deepEqual(linesOf(code, ["LogicalOperator", code], ["ArrayDeclaration", list], ["ObjectLiteral", object]), [
    [1, 4, 5, 8],
    [1],
    [5],
  ]);

  const long = "a &&\n  b &&\n  c";
  assert.deepEqual(
    linesOf(`case 1:\n  ${long}`, ["ConditionalExpression", `case 1:\n  ${long}`], ["LogicalOperator", long]),
    [[1], [2, 3, 4]],
  );
  assert.deepEqual(linesOf("x.default &&\n  b &&\n  c", ["LogicalOperator", "x.default &&\n  b &&\n  c"]), [[1, 2, 3]]);
});

test("a whole case or for statement counts only for its first line", () => {
  for (const code of ["case 1:\n  a();\n  b();", "for (;;) {\n  a();\n  b();"]) {
    const report = toReport({ source: code, mutants: [mutant("Survived", [1, 1], [3, 7], "x")] });
    assert.deepEqual(summarize(report, code, FILE, "abc").changeLines, [[1]]);
  }
});

test("two different blocks with the same first and last line stay different when they are shortened", () => {
  assert.equal(shorten("{\n  a();\n}"), shorten("{\n  a();\n}"));
  assert.notEqual(shorten("{\n  a();\n}"), shorten("{\n  b();\n}"));
});

test("Stryker changes only the given scripts, and runs the tests that need no Factorio", async (t) => {
  const { root, measure, runs } = setUp(t, [plus("Killed")]);
  await measure(["scripts/a.js"]);
  const { command, args, options, config } = runs[0]!;

  assert.equal(command, process.execPath);
  assert.match(args[0]!, /stryker\.js$/);
  assert.equal(args[1], "run");
  assert.deepEqual([options.cwd, options.stdio], [root, "inherit"]);
  assert.deepEqual([config.mutate, config.concurrency, config.testRunner], [["scripts/a.js"], 2, "tap"]);
  assert.deepEqual(config.tap, {
    testFiles: ["tools/tests/!(asset-paths).test.{js,ts}"],
    nodeArgs: ["--test-reporter=tap"],
  });
  assert.equal(path.basename(config.htmlReporter.fileName), "a.html");
  assert.equal(
    path.dirname(config.tempDirName),
    path.dirname(args[2]!),
    "a stopped run leaves nothing in the repository",
  );
  assert.equal(fs.existsSync(path.dirname(args[2]!)), false, "the settings and the report of Stryker are deleted");
});

test("Stryker copies only the files that the tests read", async (t) => {
  const { measure, runs } = setUp(t, [plus("Killed")]);
  await measure(["scripts/a.js"]);
  assert.deepEqual(runs[0]!.config.ignorePatterns, [
    "**",
    "!.oxlintrc.json",
    "!.oxlintrc.json/**",
    "!factorio-test.json",
    "!factorio-test.json/**",
    "!package.json",
    "!package.json/**",
    "!scripts",
    "!scripts/**",
    "!squirrel_madness",
    "!squirrel_madness/**",
    "!src",
    "!src/**",
    "!tooling",
    "!tooling/**",
    "!tools",
    "!tools/**",
    "!tsconfig.base.json",
    "!tsconfig.base.json/**",
    "!dist/squirrel_madness",
    "!dist/squirrel_madness/**",
  ]);
});

test("Stryker loads the plugin that protects the start block, and writes both reports", async (t) => {
  const { measure, runs } = setUp(t, [plus("Killed")]);
  await measure(["scripts/a.js"]);
  const { config } = runs[0]!;
  assert.deepEqual(config.plugins, [
    "@stryker-mutator/tap-runner",
    path.join(import.meta.dirname, "../test-mutation.ts"),
  ]);
  assert.equal(strykerPlugins[0].kind, "Ignore");
  assert.ok(strykerPlugins[0].name);
  assert.deepEqual(config.ignorers, [strykerPlugins[0].name]);
  assert.deepEqual(config.reporters, ["json", "html"]);
});

test("what the tests leave behind when Stryker stops them is deleted with its other files", async (t) => {
  const { measure, runs } = setUp(t, [plus("Killed")], ({ tempDirName }) => {
    fs.writeFileSync(path.join(path.dirname(tempDirName), "temp/left"), "");
    return 0;
  });
  await measure(["scripts/a.js"]);
  const {
    options: { env },
    config,
  } = runs[0]!;
  // Windows uses the last two.
  for (const name of ["TMPDIR", "TEMP", "TMP"])
    assert.equal(env[name], path.join(path.dirname(config.tempDirName), "temp"));
  assert.equal(fs.existsSync(env["TMPDIR"]!), false);
});

test(
  "programs that the tests of a changed copy left running are ended, and no others",
  { skip: process.platform !== "linux" },
  async (t) => {
    const programs: ChildProcess[] = [];
    const start = (env: NodeJS.ProcessEnv) => {
      const program = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { env, stdio: "ignore" });
      t.after(() => program.kill("SIGKILL"));
      programs.push(program);
      return program;
    };
    start(process.env);
    const { measure, runs } = setUp(t, [plus("Killed")], () => {
      const { env } = runs[0]!.options;
      start({ ...env, TMPDIR: `${env["TMPDIR"]}-other` });
      start(env);
      // Some tests give their programs a temporary folder of their own.
      start({ ...env, TMPDIR: path.join(env["TMPDIR"]!, "own") });
      return 0;
    });
    await measure(["scripts/a.js"]);
    const [others, left] = [programs.slice(0, 2), programs.slice(2)];
    for (const program of left) {
      if (program.signalCode === null) await once(program, "exit", { signal: AbortSignal.timeout(5000) });
    }
    assert.deepEqual(
      left.map(({ signalCode }) => signalCode),
      ["SIGKILL", "SIGKILL"],
    );
    assert.deepEqual(
      others.map(({ signalCode, exitCode }) => signalCode ?? exitCode),
      [null, null],
    );
  },
);

test("a changed copy cannot find the game", async (t) => {
  const { measure, measureTool, runs } = setUp(t, [plus("Killed")]);
  await measure(["scripts/a.js"]);
  await measureTool("tooling/a.ts");
  for (const {
    options: { env },
    config,
  } of runs) {
    assert.equal(env["PATH"], process.env["PATH"]);
    for (const name of ["FACTORIO_PATH", "FACTORIO_LINUX_PATH"])
      assert.equal(env[name], path.join(path.dirname(config.tempDirName), "no-game"));
    assert.match(
      env["NODE_OPTIONS"]!,
      /(^| )--max-old-space-size=2048$/,
      "an endless change must not use up the memory of the computer",
    );
  }
});

test("a changed copy cannot end other programs, because each of its processes loads the guard, and the options of the user stay", async (t) => {
  const { NODE_OPTIONS } = process.env;
  t.after(() => {
    if (NODE_OPTIONS === undefined) delete process.env["NODE_OPTIONS"];
    else process.env["NODE_OPTIONS"] = NODE_OPTIONS;
  });
  const { measure, runs } = setUp(t, [plus("Killed")]);
  delete process.env["NODE_OPTIONS"];
  await measure(["scripts/a.js"]);
  process.env["NODE_OPTIONS"] = "--no-warnings";
  await measure(["scripts/a.js"]);

  const guard = path.join(import.meta.dirname, "../mutation-guard.ts");
  assert.ok(fs.existsSync(guard));
  const own = `--import=${pathToFileURL(guard).href} --max-old-space-size=2048`;
  assert.deepEqual(
    runs.map(({ options: { env } }) => env["NODE_OPTIONS"]),
    [own, `--no-warnings ${own}`],
  );
});

test("each tool has its own run, with only the test that has its name, and without a build of the mod", async (t) => {
  const { measureTool, read, runs, runsBeforeBuild } = setUp(t, [plus("Killed"), plus("Survived")]);
  const results = await measureTool("tooling/a.ts", "tooling/mutation/b.ts");

  assert.deepEqual(runsBeforeBuild, []);
  assert.deepEqual(
    runs.map(({ config }) => [config.mutate, config.tap.testFiles]),
    [
      [["tooling/a.ts"], ["tooling/tests/a.test.ts"]],
      [["tooling/mutation/b.ts"], ["tooling/tests/mutation-b.test.ts"]],
    ],
  );
  assert.deepEqual(
    results.map(({ file, score }) => [file, score]),
    [
      ["tooling/a.ts", 50],
      ["tooling/mutation/b.ts", 50],
    ],
  );
  assert.deepEqual([read("tooling-a.json"), read("tooling-mutation-b.json")], results);
  assert.deepEqual(
    runs.map(({ config }) => path.basename(config.htmlReporter.fileName)),
    ["tooling-a.html", "tooling-mutation-b.html"],
  );
});

test("the copy for a tool holds no built mod, because nothing has built it", async (t) => {
  const { measureTool, runs } = setUp(t, [plus("Killed")]);
  await measureTool("tooling/a.ts");
  const { ignorePatterns, testRunner, disableTypeChecks, timeoutFactor } = runs[0]!.config;
  assert.ok(ignorePatterns.includes("!tooling/**"));
  assert.deepEqual(
    ignorePatterns.filter((pattern) => pattern.includes("dist")),
    [],
  );
  // Otherwise Stryker writes a comment into the TypeScript files that the tests read.
  assert.equal(disableTypeChecks, false);
  assert.equal(testRunner, strykerPlugins[1].name);
  assert.equal(timeoutFactor, 5);
});

test("a tool without a test of its own is an error that names the missing file", async (t) => {
  const { measureTool, runs } = setUp(t, [plus("Killed")]);
  await assert.rejects(
    measureTool("tooling/mutation/untested.ts"),
    /tooling\/mutation\/untested\.ts has no test of its own\. Write tooling\/tests\/mutation-untested\.test\.ts/,
  );
  assert.deepEqual(runs, []);
});

test("every change of a tool runs with its test, because Stryker does not see what the test reaches in other processes", async () => {
  const [, plugin] = strykerPlugins;
  const { kind, factory } = plugin;
  assert.deepEqual([kind, "value" in plugin, factory.inject], ["TestRunner", false, ["$injector"]]);
  const calls: string[] = [];
  const tapRunner = {
    capabilities: () => "capabilities",
    init: () => calls.push("init"),
    dryRun: async (options: unknown) => ({
      status: options,
      tests: ["a"],
      mutantCoverage: { static: {}, perTest: {} },
    }),
    mutantRun: async (options: unknown) => ["run", options],
  };
  const runner = factory({ injectFunction: (create) => (typeof create === "function" ? tapRunner : assert.fail()) });
  await runner.init();
  assert.deepEqual([calls, runner.capabilities()], [["init"], "capabilities"]);
  assert.deepEqual(await runner.dryRun("complete"), { status: "complete", tests: ["a"], mutantCoverage: undefined });
  assert.deepEqual(await runner.mutantRun("1"), ["run", "1"]);
});

test("several scripts share one web page", async (t) => {
  const { measure, runs } = setUp(t, [plus("Killed")]);
  await measure(["scripts/a.js", "scripts/b.js"]);
  assert.equal(path.basename(runs[0]!.config.htmlReporter.fileName), "index.html");
});

test("a run of Stryker that fails is an error and stores no results", async (t) => {
  const { root, measure } = setUp(t, [], 1);
  await assert.rejects(measure(["scripts/a.js"]), /Stryker failed/);
  assert.deepEqual(fs.readdirSync(root), []);
});

test("a run that fails leaves no older results of its files, but keeps those of others", async (t) => {
  const { root, measure } = setUp(t, [], 1);
  const results = path.join(root, "mutation-reports-node");
  fs.mkdirSync(results);
  for (const name of ["a.json", "a.html", "b.json"]) fs.writeFileSync(path.join(results, name), "old");
  await assert.rejects(measure(["scripts/a.js"]), /Stryker failed/);
  assert.deepEqual(fs.readdirSync(results), ["b.json"]);
});

// Stands in for Git in a repository where only the given file has changes.
const gitWith =
  (changed: string) =>
  (subcommand?: string, ...args: string[]) => {
    if (subcommand === "rev-parse") return "abc\n";
    assert.equal(subcommand, "status");
    return args.slice(args.indexOf("--") + 1).includes(changed) ? ` M ${changed}\n` : "";
  };

test("a commit is marked when a file that the tests can read has uncommitted changes", () => {
  assert.equal(currentCommit(gitWith("docs")), "abc");
  for (const input of [
    "package.json",
    ".oxlintrc.json",
    "scripts",
    "src",
    "tooling",
    "tools",
    "squirrel_madness",
    "factorio-test.json",
    "tsconfig.base.json",
    "pnpm-lock.yaml",
  ]) {
    assert.equal(currentCommit(gitWith(input)), "abc-dirty", input);
  }
});

test("a new file marks the commit, also when the settings of the user hide new files", (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "commit-"));
  t.after(() => fs.rmSync(repo, { recursive: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
  git("init", "--quiet");
  git("config", "status.showUntrackedFiles", "no");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.com",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "--quiet",
    "--allow-empty",
    "--message",
    "first",
  );
  const commit = git("rev-parse", "HEAD").trim();
  assert.equal(currentCommit(git), commit);

  fs.mkdirSync(path.join(repo, "scripts"));
  fs.writeFileSync(path.join(repo, "scripts/new.js"), "");
  assert.equal(currentCommit(git), `${commit}-dirty`);
});

test("all Node scripts are found", async () => {
  const scripts = listNodeScripts();
  assert.ok(scripts.includes("scripts/check-excuses.js"));
  assert.deepEqual(
    scripts.filter((file) => !/^scripts\/[\w-]+\.js$/.test(file)),
    [],
  );
});

test("all TypeScript tools are found, but not their tests and no other files", () => {
  const tools = listTools();
  assert.ok(tools.includes("tooling/build-mod.ts"));
  assert.ok(tools.includes("tooling/mutation/main.ts"));
  assert.deepEqual(
    tools.filter((file) => !/^tooling\/(?!tests\/).+\.ts$/.test(file) || file.endsWith(".d.ts")),
    [],
  );
  assert.deepEqual(tools, tools.toSorted());
});

const score = (file: string) => ({ file, score: 50, mutants: 2, noticed: 1, timedOut: 0 });

// Returns the exit code, the output, and what the command started.
// `tsResults` are the TypeScript modules that get a result.
async function runCommand(args: string[], tsResults = args) {
  const started: string[][] = [];
  const output: string[] = [];
  const status = await main(args, {
    scripts: ["scripts/a.js", "scripts/b.js"],
    measure: async (files) => {
      started.push(files);
      return files.map(score);
    },
    measureTs: async (files) => {
      started.push(files);
      return tsResults.map((file) => ({ file }));
    },
    tools: ["tooling/a.ts", "tooling/mutation/b.ts"],
    measureTool: async (files) => {
      started.push(["tool", ...files]);
      return files.map(score);
    },
    out: { log: (line) => output.push(line), error: (line) => output.push(line) },
  });
  return { status, started, output: output.join("\n") };
}

test("one Node script can be measured, also with a path as Windows completes it", async () => {
  for (const name of ["scripts/a.js", "./scripts/a.js", ".\\scripts\\a.js"]) {
    const { status, started, output } = await runCommand([name]);
    assert.deepEqual([status, started], [0, [["scripts/a.js"]]]);
    assert.equal(
      output,
      "Mutation score: 50 % (1 of 2 changes noticed, 0 by a timeout)\nResults: mutation-reports-node/a.json, mutation-reports-node/a.html",
    );
  }
});

test("the folder stands for all Node scripts, and the output names each of them", async () => {
  for (const name of ["scripts", "scripts/"]) {
    const { status, started, output } = await runCommand([name]);
    assert.deepEqual([status, started], [0, [["scripts/a.js", "scripts/b.js"]]]);
    assert.match(
      output,
      /^Mutation score: 50 % .*\nResults: mutation-reports-node\/a\.json, mutation-reports-node\/index\.html\nMutation score: .*\nResults: .*b\.json/,
    );
  }
});

test("TypeScript modules go to their own tool in one run, also with a path as Windows completes it", async () => {
  const [a, b] = ["src/scripts/util/a.ts", "src/scripts/b.ts"];
  for (const file of [a, ".\\src\\scripts\\util\\a.ts"]) {
    assert.deepEqual(await runCommand([file], [a]), { status: 0, started: [[a]], output: "" });
  }
  assert.deepEqual(await runCommand([a, b], [b, a]), { status: 0, started: [[a, b]], output: "" });
});

test("the tool for TypeScript modules is loaded, and names a module that does not exist", async (t) => {
  const { mock } = t.mock.method(console, "error", () => {});
  const { signal } = new AbortController();
  assert.deepEqual(await measureTypeScript(["src/scripts/missing.ts"], { signal }), []);
  assert.match(String(mock.calls[0]?.arguments[0]), /src\/scripts\/missing\.ts: there is no such module/);
});

test("a TypeScript module without a result makes the command fail", async () => {
  const [a, b] = ["src/scripts/a.ts", "src/scripts/b.ts"];
  for (const results of [[], [a], [b]]) assert.equal((await runCommand([a, b], results)).status, 1);
});

test("one tool can be measured, also with a path as Windows completes it", async () => {
  for (const name of ["tooling/mutation/b.ts", ".\\tooling\\mutation\\b.ts"]) {
    assert.deepEqual(await runCommand([name]), {
      status: 0,
      started: [["tool", "tooling/mutation/b.ts"]],
      output:
        "Mutation score: 50 % (1 of 2 changes noticed, 0 by a timeout)\nResults: mutation-reports-node/tooling-mutation-b.json, mutation-reports-node/tooling-mutation-b.html",
    });
  }
});

test("a signal reaches each run", async () => {
  const { signal } = new AbortController();
  const signals: (AbortSignal | undefined)[] = [];
  const out = { log() {}, error() {} };
  const measure = async (_: string[], options: { signal: AbortSignal }) => {
    signals.push(options.signal);
    return [];
  };
  const standIn = async (...[, , , given]: Parameters<typeof runChild>) => {
    signals.push(given);
    return { status: 1 };
  };
  const build = async (options: { signal?: AbortSignal }) => {
    signals.push(options.signal);
    return 0;
  };
  await main(["scripts/a.js"], { scripts: ["scripts/a.js"], measure, signal, out });
  await main(["tooling/a.ts"], { tools: ["tooling/a.ts"], measureTool: measure, signal, out });
  await main(["src/scripts/a.ts"], { measureTs: measure, signal, out });
  await assert.rejects(
    measureNodeScripts(["scripts/a.js"], { build, spawn: standIn, signal, commit: "abc", root: os.tmpdir() }),
    /Stryker failed/,
  );
  await assert.rejects(
    measureTools(["tooling/functions.ts"], { spawn: standIn, signal, commit: "abc" }),
    /Stryker failed/,
  );
  assert.deepEqual(signals, [signal, signal, signal, signal, signal, signal]);
});

test("other arguments print the usage and start nothing", async () => {
  for (const args of [
    [],
    ["scripts/missing.js"],
    ["scripts/a.js", "scripts/b.js"],
    ["a.lua"],
    ["squirrel_madness/scripts/a.lua"],
    ["src/scripts/a.ts", "scripts/a.js"],
    ["src/tests/a_test.ts"],
    ["other/src/scripts/a.ts"],
    ["src/scripts/a.tsx"],
    ["tooling"],
    ["tooling/missing.ts"],
    ["tooling/tests/a.test.ts"],
    ["tooling/a.ts", "tooling/a.ts"],
  ]) {
    const { status, started, output } = await runCommand(args);
    assert.deepEqual([status, started], [1, []]);
    assert.match(output, /^Usage: /);
  }
});

const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { summarize } = require("../../scripts/mutation-results.js");
const { currentCommit, listNodeScripts, main, measureNodeScripts, shorten, strykerPlugins, toLuaReport } = require("../../scripts/test-mutation.js");

const FILE = "scripts/a.js";
const CODE = "const add = (a, b) => {\r\n  return a + b;\r\n};\r\nif (require.main === module) add(1, 2);\r\n";

// Lines and columns start with 1 in the report of Stryker, and the end is the column after the last character.
function mutant(status, [line, column], [endLine, endColumn], replacement, extra) {
  return {
    id: "1", mutatorName: "ArithmeticOperator", replacement, status,
    location: { start: { line, column }, end: { line: endLine, column: endColumn } }, ...extra,
  };
}
const plus = (status, extra) => mutant(status, [2, 10], [2, 15], "a - b", extra);

const run = (...mutants) => summarize(toLuaReport({ source: CODE, mutants }), CODE, FILE, "abc");

test("a survivor of Stryker has the format of a Lua survivor, with columns that start with 0", () => {
  assert.deepEqual(run(plus("Survived")).survivors, [
    { line: 2, column: 9, code: "return a + b;", operator: "ArithmeticOperator", original: "a + b", replacement: "a - b" },
  ]);
});

test("a survivor over several lines keeps its whole code", () => {
  const [survivor] = run(mutant("Survived", [1, 23], [3, 2], "{\r\n}")).survivors;
  assert.equal(survivor.original, "{\n  return a + b;\n}");
  assert.equal(survivor.replacement, "{\n}");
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

const condition = (object, property) => ({
  node: {
    type: "BinaryExpression",
    left: { type: "MemberExpression", object: { type: "Identifier", name: object }, property: { type: "Identifier", name: property } },
  },
});

test("the condition of the start block does not count, because a change would run the script inside of the tests", () => {
  const [{ value: ignorer }] = strykerPlugins;
  const statusReason = ignorer.shouldIgnore(condition("require", "main"));
  assert.ok(statusReason);
  assert.equal(run(plus("Killed"), plus("Ignored", { statusReason })).mutants, 1);
});

test("every other condition counts", () => {
  const [{ value: ignorer }] = strykerPlugins;
  const others = [condition("require", "cache"), condition("process", "main"), { node: { type: "Identifier", name: "a" } },
    { node: { type: "BinaryExpression", left: { type: "Identifier", name: "a" } } }];
  assert.deepEqual(others.map((path) => ignorer.shouldIgnore(path)), [undefined, undefined, undefined, undefined]);
});

test("a change that a comment in the script hides is an error", () => {
  assert.throws(() => run(plus("Ignored", { statusReason: "Ignored using a comment" })), /line 2: no result/);
});

// Stands in for Stryker: it finds its settings in the file from the command line, and writes its report where they say.
function setUp(t, mutants, status = 0, buildStatus = 0) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mutation-node-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const runs = [], runsBeforeBuild = [];
  const spawn = (command, args, options) => {
    const config = JSON.parse(fs.readFileSync(args.at(-1), "utf8"));
    runs.push({ command, args, options, config });
    const files = Object.fromEntries(config.mutate.map((file) => [file, { source: CODE, mutants }]));
    if (status === 0) fs.writeFileSync(config.jsonReporter.fileName, JSON.stringify({ files }));
    return { status };
  };
  const build = () => {
    runsBeforeBuild.push(runs.length);
    return buildStatus;
  };
  const read = (name) => JSON.parse(fs.readFileSync(path.join(root, "mutation-reports-node", name), "utf8"));
  return { root, runs, runsBeforeBuild, read, measure: (files) => measureNodeScripts(files, { root, build, spawn, commit: "abc", workers: 2 }) };
}

test("each measured script gets its own results, stored and returned", async (t) => {
  const { measure, read } = setUp(t, [plus("Killed"), plus("NoCoverage")]);
  const results = await measure(["scripts/a.js", "scripts/b.js"]);

  assert.deepEqual(results.map(({ file, commit, score }) => [file, commit, score]), [["scripts/a.js", "abc", 50], ["scripts/b.js", "abc", 50]]);
  assert.deepEqual([read("a.json"), read("b.json")], results);
});

test("a survivor over several lines is stored with its first and last line only", async (t) => {
  const { measure } = setUp(t, [mutant("Survived", [1, 23], [3, 2], "{ \n  a;\n  b;\n  }"), plus("Survived")]);
  const [{ survivors: [long, short] }] = await measure(["scripts/a.js"]);
  assert.match(long.original, /^\{ … \} #[0-9a-f]{8}$/);
  assert.match(long.replacement, /^\{ … \} #[0-9a-f]{8}$/);
  assert.deepEqual([short.original, short.replacement], ["a + b", "a - b"]);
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

test("a change around several lines counts for its own lines, but not for those inside of a block, object, or list", () => {
  const code = "f(() => {\n  a();\n  b();\n}) &&\n  c() &&\n  g({\n    d,\n  });\n";
  const at = (mutatorName, start, end) => ({ ...mutant("Survived", start, end, "x"), mutatorName });
  const mutants = [
    at("LogicalOperator", [1, 1], [8, 5]), at("BlockStatement", [1, 9], [4, 2]), at("ObjectLiteral", [6, 5], [8, 4]), at("ArithmeticOperator", [5, 3], [5, 6]),
  ];
  const { changeLines, survivors } = summarize(toLuaReport({ source: code, mutants }), code, FILE, "abc");
  assert.deepEqual(changeLines, [[1, 4, 5, 6, 8], [1], [6], [5]]);
  assert.deepEqual(survivors.map(({ line, lines }) => [line, lines]), [[1, [1, 4, 5, 6, 8]], [1, undefined], [5, undefined], [6, undefined]]);
});

test("a change inside of a block that starts and ends in the same lines counts for all its lines", () => {
  const code = "const f = () => { return a &&\n  b &&\n  c; };\n";
  const at = (mutatorName, start, end) => ({ ...mutant("Survived", start, end, "x"), mutatorName });
  const mutants = [at("BlockStatement", [1, 17], [3, 7]), at("LogicalOperator", [1, 26], [3, 4])];
  assert.deepEqual(summarize(toLuaReport({ source: code, mutants }), code, FILE, "abc").changeLines, [[1], [1, 2, 3]]);
});

// Returns the lines of each change in the code. Each change is a kind and its text, which must be in the code once.
function linesOf(code, ...changes) {
  const positionOf = (index) => {
    const rows = code.slice(0, index).split("\n");
    return [rows.length, rows.at(-1).length + 1];
  };
  const mutants = changes.map(([mutatorName, text]) => {
    const start = code.indexOf(text);
    return { ...mutant("Survived", positionOf(start), positionOf(start + text.length), "x"), mutatorName };
  });
  return summarize(toLuaReport({ source: code, mutants }), code, FILE, "abc").changeLines;
}

test("a container at the start or at the end of a change is inside of it, and one that ends with the change can be around it", () => {
  const list = "[\n  a,\n  b,\n]", object = "{\n  d,\n  e,\n}";
  const code = `${list}.length > 1 &&\n${object}`;
  assert.deepEqual(linesOf(code, ["LogicalOperator", code], ["ArrayDeclaration", list], ["ObjectLiteral", object]), [[1, 4, 5, 8], [1], [5]]);

  const condition = "a &&\n  b &&\n  c";
  assert.deepEqual(linesOf(`case 1:\n  ${condition}`, ["ConditionalExpression", `case 1:\n  ${condition}`], ["LogicalOperator", condition]), [[1], [2, 3, 4]]);
  assert.deepEqual(linesOf("x.default &&\n  b &&\n  c", ["LogicalOperator", "x.default &&\n  b &&\n  c"]), [[1, 2, 3]]);
});

test("a whole case or for statement counts only for its first line", () => {
  for (const code of ["case 1:\n  a();\n  b();", "for (;;) {\n  a();\n  b();"]) {
    const report = toLuaReport({ source: code, mutants: [mutant("Survived", [1, 1], [3, 7], "x")] });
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
  const [{ command, args, options, config }] = runs;

  assert.equal(command, process.execPath);
  assert.match(args[0], /stryker\.js$/);
  assert.equal(args[1], "run");
  assert.deepEqual(options, { cwd: root, stdio: "inherit" });
  assert.deepEqual([config.mutate, config.concurrency, config.testRunner], [["scripts/a.js"], 2, "tap"]);
  assert.deepEqual(config.tap, { testFiles: ["tools/tests/!(asset-paths).test.js"], nodeArgs: ["--test-reporter=tap"] });
  assert.equal(path.basename(config.htmlReporter.fileName), "a.html");
  assert.equal(path.dirname(config.tempDirName), path.dirname(args[2]), "a stopped run leaves nothing in the repository");
  assert.equal(fs.existsSync(path.dirname(args[2])), false, "the settings and the report of Stryker are deleted");
});

test("Stryker copies only the files that the tests read", async (t) => {
  const { measure, runs } = setUp(t, [plus("Killed")]);
  await measure(["scripts/a.js"]);
  assert.deepEqual(runs[0].config.ignorePatterns, [
    "**", "!factorio-test.json", "!factorio-test.json/**", "!scripts", "!scripts/**",
    "!squirrel_madness", "!squirrel_madness/**", "!src", "!src/**", "!tooling", "!tooling/**", "!tools", "!tools/**",
    "!dist/squirrel_madness", "!dist/squirrel_madness/**",
  ]);
});

test("Stryker loads the plugin that protects the start block, and writes both reports", async (t) => {
  const { measure, runs } = setUp(t, [plus("Killed")]);
  await measure(["scripts/a.js"]);
  const [{ config }] = runs;
  assert.deepEqual(config.plugins, ["@stryker-mutator/tap-runner", require.resolve("../../scripts/test-mutation.js")]);
  assert.equal(strykerPlugins[0].kind, "Ignore");
  assert.ok(strykerPlugins[0].name);
  assert.deepEqual(config.ignorers, [strykerPlugins[0].name]);
  assert.deepEqual(config.reporters, ["json", "html"]);
});

test("several scripts share one web page", async (t) => {
  const { measure, runs } = setUp(t, [plus("Killed")]);
  await measure(["scripts/a.js", "scripts/b.js"]);
  assert.equal(path.basename(runs[0].config.htmlReporter.fileName), "index.html");
});

test("a run of Stryker that fails is an error and stores no results", async (t) => {
  const { root, measure } = setUp(t, [], 1);
  await assert.rejects(measure(["scripts/a.js"]), /Stryker failed/);
  assert.deepEqual(fs.readdirSync(root), []);
});

test("a commit is marked when a file that the tests can read has uncommitted changes", () => {
  const git = (changed) => (command, ...args) => {
    if (command === "rev-parse") return "abc\n";
    assert.equal(command, "status");
    return args.slice(args.indexOf("--") + 1).includes(changed) ? ` M ${changed}\n` : "";
  };
  assert.equal(currentCommit(git("docs")), "abc");
  for (const input of ["scripts", "src", "tooling", "tools", "squirrel_madness", "factorio-test.json", "tsconfig.base.json", "pnpm-lock.yaml"]) {
    assert.equal(currentCommit(git(input)), "abc-dirty", input);
  }
});

test("a new file marks the commit, also when the settings of the user hide new files", (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "commit-"));
  t.after(() => fs.rmSync(repo, { recursive: true }));
  const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
  git("init", "--quiet");
  git("config", "status.showUntrackedFiles", "no");
  git("-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "--quiet", "--allow-empty", "--message", "first");
  const commit = git("rev-parse", "HEAD").trim();
  assert.equal(currentCommit(git), commit);

  fs.mkdirSync(path.join(repo, "scripts"));
  fs.writeFileSync(path.join(repo, "scripts/new.js"), "");
  assert.equal(currentCommit(git), `${commit}-dirty`);
});

test("all Node scripts are found", async () => {
  const scripts = listNodeScripts();
  assert.ok(scripts.includes("scripts/test-mutation.js"));
  assert.deepEqual(scripts.filter((file) => !/^scripts\/[\w-]+\.js$/.test(file)), []);
});

// Returns the exit code, the output, and what the command started.
// `tsResults` are the TypeScript modules that get a result.
async function command(args, tsResults = args) {
  const started = [], output = [];
  const status = await main(args, {
    scripts: ["scripts/a.js", "scripts/b.js"],
    measure: (files) => {
      started.push(files);
      return files.map((file) => ({ file, score: 50, mutants: 2, noticed: 1, timedOut: 0 }));
    },
    spawn: (program, programArgs) => {
      started.push([program, ...programArgs]);
      return { status: 3 };
    },
    measureTs: async (files) => {
      started.push(files);
      return tsResults.map((file) => ({ file }));
    },
    out: { log: (line) => output.push(line), error: (line) => output.push(line) },
  });
  return { status, started, output: output.join("\n") };
}

test("one Node script can be measured, also with a path as Windows completes it", async () => {
  for (const name of ["scripts/a.js", "./scripts/a.js", ".\\scripts\\a.js"]) {
    const { status, started, output } = await command([name]);
    assert.deepEqual([status, started], [0, [["scripts/a.js"]]]);
    assert.equal(output, "Mutation score: 50 % (1 of 2 changes noticed, 0 by a timeout)\nResults: mutation-reports-node/a.json, mutation-reports-node/a.html");
  }
});

test("the folder stands for all Node scripts, and the output names each of them", async () => {
  for (const name of ["scripts", "scripts/"]) {
    const { status, started, output } = await command([name]);
    assert.deepEqual([status, started], [0, [["scripts/a.js", "scripts/b.js"]]]);
    assert.match(output, /^Mutation score: 50 % .*\nResults: mutation-reports-node\/a\.json, mutation-reports-node\/index\.html\nMutation score: .*\nResults: .*b\.json/);
  }
});

test("a Lua script goes to the script for Linux, which decides the exit code", async () => {
  const file = "squirrel_madness/scripts/a.lua";
  assert.deepEqual(await command([file]), { status: 3, started: [["bash", "scripts/test-mutation.sh", file]], output: "" });
});

test("TypeScript modules go to their own tool in one run, also with a path as Windows completes it", async () => {
  const [a, b] = ["src/scripts/util/a.ts", "src/scripts/b.ts"];
  for (const file of [a, ".\\src\\scripts\\util\\a.ts"]) {
    assert.deepEqual(await command([file], [a]), { status: 0, started: [[a]], output: "" });
  }
  assert.deepEqual(await command([a, b], [b, a]), { status: 0, started: [[a, b]], output: "" });
});

test("a TypeScript module without a result makes the command fail", async () => {
  const [a, b] = ["src/scripts/a.ts", "src/scripts/b.ts"];
  for (const results of [[], [a], [b]]) assert.equal((await command([a, b], results)).status, 1);
});

test("a signal reaches each run", async () => {
  const { signal } = new AbortController();
  const signals = [];
  const out = { log() {}, error() {} };
  const measure = (files, options) => {
    signals.push(options.signal);
    return [];
  };
  const spawn = (command, args, options, given) => {
    signals.push(given);
    return { status: 1 };
  };
  await main(["scripts/a.js"], { scripts: ["scripts/a.js"], measure, signal, out });
  await main(["a.lua"], { spawn, signal, out });
  await main(["src/scripts/a.ts"], { measureTs: measure, signal, out });
  await assert.rejects(measureNodeScripts(["scripts/a.js"], { build: () => 0, spawn, signal, commit: "abc", root: os.tmpdir() }), /Stryker failed/);
  assert.deepEqual(signals, [signal, signal, signal, signal]);
});

test("a system without bash gets an error for a Lua script", async () => {
  const output = [];
  const spawn = () => ({ status: null, error: new Error("spawn bash ENOENT") });
  assert.equal(await main(["a.lua"], { spawn, out: { log: (line) => output.push(line), error: (line) => output.push(line) } }), 1);
  assert.match(output.join(), /cannot run bash: spawn bash ENOENT/);
});

test("other arguments print the usage and start nothing", async () => {
  for (const args of [[], ["scripts/missing.js"], ["scripts/a.js", "scripts/b.js"], ["a.lua", "b.lua"],
    ["src/scripts/a.ts", "scripts/a.js"], ["src/tests/a_test.ts"], ["other/src/scripts/a.ts"], ["src/scripts/a.tsx"]]) {
    const { status, started, output } = await command(args);
    assert.deepEqual([status, started], [1, []]);
    assert.match(output, /^Usage: /);
  }
});

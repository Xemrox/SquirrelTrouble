import assert from "node:assert/strict";
import { spawn, type SpawnOptions } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout } from "node:timers/promises";
import type { Ended } from "../stoppable.ts";
import { buildMod, linkPlayerData, main, readEnv, run, type Options } from "../test-factorio.ts";

const ROOT = path.join(import.meta.dirname, "../..");
const CLI = "node_modules/factorio-test-cli/cli.js";
const toWindowsPath = (file: string) => file.replace("/mnt/c/", "C:\\").replaceAll("/", "\\");

test(".env.local wins over a system variable", () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "env-"));
  const file = path.join(folder, ".env.local");
  process.env["SQUIRREL_TEST"] = "from the system";
  try {
    fs.writeFileSync(file, '# my Factorio\nSQUIRREL_TEST="from the file"\n');
    assert.equal(readEnv(file)["SQUIRREL_TEST"], "from the file");
    assert.equal(readEnv(path.join(folder, "missing"))["SQUIRREL_TEST"], "from the system");
  } finally {
    delete process.env["SQUIRREL_TEST"];
    fs.rmSync(folder, { recursive: true });
  }
});

const FACTORIO = "/games/factorio";
const ALL_FIELDS_USED = "Checking unused prototype data\nFinished checking unused prototype data\n";
const WINDOWS = { platform: "win32", release: "10.0.26100" };
const WSL = { platform: "linux", release: "6.6.87.2-microsoft-standard-WSL2" };
const LINUX = { platform: "linux", release: "6.8.0-60-generic" };

// The rules for Lua code need this file.
const SOURCES = { "src/scripts/storage.ts": "const TABLES = {}, NUMBERS = {}, REMOVED = [];" };

const captured = (t: TestContext, method: "log" | "error") => {
  const { mock } = t.mock.method(console, method, () => {});
  return () => mock.calls.map(({ arguments: [line] }) => String(line)).join("\n");
};

const BUILD = "tooling/build-mod.ts";

interface Start {
  command: string;
  args: string[];
  options: SpawnOptions;
}

interface StandIn extends Options {
  passed?: number | null;
  log?: string;
  status?: number | null;
  error?: Error;
  build?: Ended;
}

/**
 * Stands in for the build and for FactorioTest: like a real run, that one writes the results and the log of Factorio.
 * With `passed: null`, it writes no results.
 */
function setUp(t: TestContext, standIn: StandIn = {}) {
  const { passed = 1, log = WINDOW + ALL_FIELDS_USED, status = 0, error, build = { status: 0 }, ...options } = standIn;
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "factorio-test-"));
  t.after(() => fs.rmSync(data, { recursive: true }));
  const started: Start[] = [];
  const linked: string[] = [];
  const stopped: string[] = [];
  const start: Options["spawn"] = async (command, args, spawnOptions, signal) => {
    started.push({ command, args, options: spawnOptions });
    if (args.includes("--stop-with-parent")) {
      // Runs next to FactorioTest until it is stopped.
      await new Promise((resolve) => signal?.addEventListener("abort", resolve));
      stopped.push("the build stopped");
      return { status: null };
    }
    if (args[0] === BUILD) return build;
    stopped.push("the tests ended");
    if (passed !== null)
      fs.writeFileSync(path.join(data, "test-results.json"), JSON.stringify({ summary: { passed } }));
    fs.writeFileSync(path.join(data, "factorio-current.log"), log);
    return { status, ...(error && { error }) };
  };
  const output = captured(t, "log");
  const errors = captured(t, "error");
  const everything: Options = {
    sources: SOURCES,
    env: { FACTORIO_PATH: FACTORIO },
    system: LINUX,
    data,
    spawn: start,
    convertPath: toWindowsPath,
    linkLogin: (source) => linked.push(source),
    ...options,
  };
  return {
    data,
    started,
    stopped,
    linked,
    output,
    errors,
    start: (args = ["run"]) => run(args, everything),
    buildAndStart: (args: string[]) => main(args, everything),
  };
}

test("a run in which a test passed is a success and prints nothing of its own", async (t) => {
  const { start, started, output, errors } = setUp(t);
  assert.equal(await start(["run", "a filter"]), 0);
  assert.equal(started.length, 1);
  const options = { cwd: ROOT, env: { FACTORIO_PATH: FACTORIO }, stdio: "inherit" };
  const args = [CLI, "run", "--factorio-path", FACTORIO, "a filter"];
  assert.deepEqual(started[0], { command: process.execPath, args, options });
  assert.deepEqual([output(), errors()], ["", ""]);
});

test("a run in which no test passed is a failure", async (t) => {
  const { start, errors } = setUp(t, { passed: 0 });
  assert.equal(await start(), 1);
  assert.match(errors(), /^Error: no test passed\. Does the filter match/);
});

test("a run without new results, as after the watch mode, does not judge the old ones", async (t) => {
  const { data, start } = setUp(t, { passed: null });
  fs.writeFileSync(path.join(data, "test-results.json"), '{"summary":{"passed":0}}');
  assert.equal(await start(), 0);
});

test("a run without any results file is no failure", async (t) => {
  assert.equal(await setUp(t, { passed: null }).start(), 0);
});

test("a prototype field that Factorio does not use is a failure, and the output names each one", async (t) => {
  const unused = ["Value ROOT.recipe.nut-feed.colour was not used.", "Value ROOT.item.acorn.stack was not used."];
  const { start, output, errors } = setUp(t, {
    log: `${WINDOW}1.0 ${unused[0]}\n1.1 Loading\n1.2 ${unused[1]}\n${ALL_FIELDS_USED}`,
  });
  assert.equal(await start(), 1);
  assert.equal(output(), unused.join("\n"));
  assert.equal(errors(), "Error: Factorio does not use the prototype fields above");
});

const STOPPED = `  43.534 Error RunTest.cpp:101: Error at tick 7592: The mod Squirrel Madness (0.1.0) caused a non-recoverable error.
__squirrel_madness__/scripts/nut.lua:3: broken
stack traceback:
	__squirrel_madness__/scripts/nut.lua:3: in function 'crack'
`;
const PROVOKED =
  "   0.500 Script @__squirrel_madness__/a.lua:1: 0.400 Error a.lua: broken\nstack traceback:\n\ta.lua:1: in main chunk\n";
const WINDOW = '   0.009 Program arguments: "factorio" "--load-game" "save.zip" "-c"\n';
const NO_WINDOW = '   0.009 Program arguments: "factorio" "--test-save" "save.zip" "-c"\n';
const SCENARIO = '   0.009 Program arguments: "factorio" "--test-scenario" "nut/nut" "-c"\n';
const PASSED = "  34.794 Info RunTest.cpp:105: Test passed at tick 78686\n";

for (const [name, log] of [
  ["without a window", NO_WINDOW + PASSED],
  ["without a window, in a scenario", SCENARIO + PASSED],
  ["without a window, in which a test provoked an error", NO_WINDOW + PROVOKED + PASSED],
  ["with a window", WINDOW],
  ["with a window, in which a test provoked an error", WINDOW + PROVOKED],
  [
    "with a window, and an error of Factorio without Lua code",
    `${WINDOW}   0.100 Error Sound.cpp:12: no device\n   0.200 Script @a.lua:1: stack traceback:\n`,
  ],
] as const) {
  test(`a game ${name}, that ended well, is a success`, async (t) => {
    const { start, output, errors } = setUp(t, { log: log + ALL_FIELDS_USED });
    assert.equal(await start(), 0);
    assert.deepEqual([output(), errors()], ["", ""]);
  });
}

for (const [name, log] of [
  ["without", NO_WINDOW],
  ["with", WINDOW],
] as const) {
  test(`an error of a mod that stopped a game ${name} a window after the tests is a failure`, async (t) => {
    const { start, output, errors } = setUp(t, {
      log: `${log}${ALL_FIELDS_USED}  43.533 Loading\n${STOPPED}  43.540 Goodbye\n`,
    });
    assert.equal(await start(), 1);
    assert.equal(output(), STOPPED.trim());
    assert.equal(
      errors(),
      "Error: the error above stopped the game, although the tests ended. For its TypeScript lines, run `pnpm run translate-error`",
    );
  });
}

for (const [name, log] of [
  ["a game that was killed", NO_WINDOW],
  ["a game whose log lost its first lines", ""],
  ["a game that was killed in a scenario", SCENARIO],
  ["a crash", `${NO_WINDOW}   3.058 Error CrashHandler.cpp:614: Received SIGSEGV\n`],
  [
    "a game that was killed after a mod wrote the text of a success",
    `${NO_WINDOW}   0.500 Script @a.lua:1: 0.400 Info a: Test passed at tick 1\n`,
  ],
] as const) {
  test(`${name} after the tests is a failure`, async (t) => {
    const { data, start, output, errors } = setUp(t, { log: log + ALL_FIELDS_USED });
    assert.equal(await start(), 1);
    assert.equal(output(), "");
    assert.equal(
      errors(),
      `Error: the game crashed or was stopped after the tests, see ${path.join(data, "factorio-current.log")}`,
    );
  });
}

test("a log without the check for unused prototype fields is a failure", async (t) => {
  const { data, start, errors } = setUp(t, { log: `${WINDOW}Checking unused prototype data\n` });
  assert.equal(await start(), 1);
  assert.equal(errors(), `Error: no check for unused prototype fields in ${path.join(data, "factorio-current.log")}`);
});

test("a run that fails keeps its exit code, also when tests passed", async (t) => {
  assert.equal(await setUp(t, { status: 3 }).start(), 3);
});

test("a run that a signal stopped is a failure", async (t) => {
  assert.equal(await setUp(t, { status: null }).start(), 1);
});

test("a program that cannot start is an error", async (t) => {
  const { start } = setUp(t, { status: null, error: new Error("spawn node.exe ENOENT") });
  await assert.rejects(start(), /ENOENT/);
});

test("a require that would crash Factorio stops the run before the start", async (t) => {
  const { start, started, output, errors } = setUp(t, {
    sources: { ...SOURCES, "control.lua": 'function on_tick()\n  require("scripts.a")\nend\n' },
  });
  assert.equal(await start(), 1);
  assert.deepEqual(started, []);
  assert.match(output(), /control\.lua.*2/);
  assert.equal(errors(), "Error: Factorio was not started, because the require above would crash it");
});

const BUILT = ["--mod-path", "./dist/squirrel_madness"];

// [name, arguments]
for (const [name, args] of [
  ["a group of tests", ["a filter"]],
  ["a game window", ["-g"]],
  ["options that only look like the watch mode", ["--no-warn", "--", "w"]],
] as const) {
  test(`the test command with ${name} builds first, and then runs the tests with the built mod`, async (t) => {
    const { buildAndStart, started, errors } = setUp(t);
    assert.equal(await buildAndStart(["run", ...args]), 0);
    const options = { cwd: ROOT, env: { FACTORIO_PATH: FACTORIO }, stdio: "inherit" };
    assert.deepEqual(started, [
      { command: process.execPath, args: [BUILD, "--tests"], options },
      { command: process.execPath, args: [CLI, "run", "--factorio-path", FACTORIO, ...BUILT, ...args], options },
    ]);
    assert.equal(errors(), "");
  });
}

test("the test command returns the exit code of the tests", async (t) => {
  assert.equal(await setUp(t, { status: 3 }).buildAndStart(["run"]), 3);
});

// [how the build ends, exit code]
for (const [status, code] of [
  [2, 2],
  [null, 1],
] as const) {
  test(`when the build ends with ${status}, no test starts, and the message says why`, async (t) => {
    const { buildAndStart, started, errors } = setUp(t, { build: { status } });
    assert.equal(await buildAndStart(["run", "-w"]), code);
    assert.deepEqual(
      started.map(({ args }) => args),
      [[BUILD, "--tests"]],
    );
    assert.equal(errors(), "Error: no test started, because the build of the mod failed");
  });
}

test("a build for another command gets its options, and starts no test", async () => {
  const started: string[][] = [];
  const spawnBuild: Options["spawn"] = async (_, args) => {
    started.push(args);
    return { status: 0 };
  };
  const system = { platform: "linux", release: "" };
  assert.equal(await buildMod({ args: ["--branches", "folder"], spawn: spawnBuild, env: {}, system }), 0);
  assert.deepEqual(started, [[BUILD, "--tests", "--branches", "folder"]]);
});

test("a build that cannot start is an error", async (t) => {
  const { buildAndStart } = setUp(t, { build: { status: null, error: new Error("spawn node.exe ENOENT") } });
  await assert.rejects(buildAndStart(["run"]), /ENOENT/);
});

for (const option of ["-w", "--watch", "-gw", "-wg"]) {
  test(`with ${option}, the mod is built after each change, until the tests end`, async (t) => {
    const { buildAndStart, started, stopped } = setUp(t);
    assert.equal(await buildAndStart(["run", option]), 0);
    const options = { cwd: ROOT, env: { FACTORIO_PATH: FACTORIO }, stdio: "inherit" };
    assert.deepEqual(started, [
      { command: process.execPath, args: [BUILD, "--tests"], options },
      {
        command: process.execPath,
        args: [BUILD, "--tests", "--watch", "--stop-with-parent"],
        options: { ...options, stdio: ["pipe", "inherit", "inherit"] },
      },
      { command: process.execPath, args: [CLI, "run", "--factorio-path", FACTORIO, ...BUILT, option], options },
    ]);
    assert.deepEqual(stopped, ["the tests ended", "the build stopped"]);
  });
}

test("in WSL with the Factorio of Windows, the Node of Windows builds, because it sees when a program of Windows saves a file", async (t) => {
  const env = { PATH: "/bin", FACTORIO_PATH: "/mnt/c/factorio.exe" };
  let converted = 0;
  const convertPath = (file: string) => {
    converted += 1;
    return toWindowsPath(file);
  };
  const { buildAndStart, started } = setUp(t, { system: WSL, env, convertPath });
  assert.equal(await buildAndStart(["run", "-w"]), 0);
  const programs = started.slice(0, 3);
  assert.deepEqual(
    programs.map(({ command }) => command),
    ["node.exe", "node.exe", "node.exe"],
  );
  for (const program of programs) assert.equal(searchPathOf(program), "/bin:/mnt/c/Program Files/nodejs");
  assert.equal(converted, 1, "only FactorioTest needs the path of Factorio");
});

const searchPathOf = (program?: Start) => program?.options.env?.["PATH"];

test("a PATH that already contains the Node of Windows stays the same", async (t) => {
  const env = { PATH: "/mnt/c/Program Files/nodejs:/bin", FACTORIO_PATH: "/mnt/c/factorio.exe" };
  const { start, started } = setUp(t, { system: WSL, env });
  assert.equal(await start(), 0);
  assert.equal(searchPathOf(started[0]), env.PATH);
});

// [name, FACTORIO_PATH, options with the path]
for (const [name, factorio, pathOptions] of [
  [
    "with FACTORIO_PATH, the path comes before the options, because --factorio-args takes all values after it",
    FACTORIO,
    ["--factorio-path", FACTORIO],
  ],
  ["without FACTORIO_PATH, factorio-test-cli searches for Factorio", undefined, []],
] as const) {
  test(name, async (t) => {
    const { start, started } = setUp(t, { system: WSL, env: { ...(factorio && { FACTORIO_PATH: factorio }) } });
    const options = ["--factorio-args", "--verbose", "--", "a filter"];
    assert.equal(await start(["run", ...options]), 0);
    assert.deepEqual(
      [started[0]?.command, started[0]?.args],
      [process.execPath, [CLI, "run", ...pathOptions, ...options]],
    );
  });
}

const LOGIN = "/home/me/login/player-data.json";
// [system, name and release, FACTORIO_PATH, command, --factorio-path, PATH, linked login]
const RUNS: [string, { platform: string; release: string }, string, string, string, string, string[]][] = [
  ["Windows", WINDOWS, "C:/factorio.exe", process.execPath, "C:/factorio.exe", "/bin", []],
  [
    "WSL with the Factorio of Windows",
    WSL,
    "/mnt/c/factorio.exe",
    "node.exe",
    "C:\\factorio.exe",
    "/bin:/mnt/c/Program Files/nodejs",
    [],
  ],
  ["WSL with the Factorio of Linux", WSL, FACTORIO, process.execPath, FACTORIO, "/bin", [LOGIN]],
  ["Linux", LINUX, FACTORIO, process.execPath, FACTORIO, "/bin", [LOGIN]],
  // Nothing converts a path outside of WSL, whatever the name of the file is.
  ["Linux with an .exe", LINUX, "/mnt/c/factorio.exe", process.execPath, "/mnt/c/factorio.exe", "/bin", [LOGIN]],
  [
    "Windows with a release that names Microsoft",
    { ...WSL, platform: "win32" },
    "/mnt/c/factorio.exe",
    process.execPath,
    "/mnt/c/factorio.exe",
    "/bin",
    [],
  ],
];

for (const [name, system, factorio, command, factorioPath, searchPath, logins] of RUNS) {
  test(`a run on ${name} starts the right Node, and links the Factorio login only for a Factorio of Linux`, async (t) => {
    const env = { PATH: "/bin", FACTORIO_PATH: factorio, FACTORIO_PLAYER_DATA: LOGIN };
    const { start, started, linked } = setUp(t, { system, env });
    assert.equal(await start(), 0);
    assert.deepEqual([started[0]?.command, started[0]?.args], [command, [CLI, "run", "--factorio-path", factorioPath]]);
    assert.equal(searchPathOf(started[0]), searchPath);
    assert.deepEqual(linked, logins);
  });
}

test("without FACTORIO_PLAYER_DATA no login is linked", async (t) => {
  const { start, linked } = setUp(t);
  await start();
  assert.deepEqual(linked, []);
});

// On Windows, only some users may create a symbolic link, so a copy stands in for it. Like the link, it fails when the file exists.
const copy = (from: string, to: string) => fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);

test("the Factorio login replaces an old one in the folder where factorio-test-cli looks for it", async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "home-"));
  t.after(() => fs.rmSync(home, { recursive: true }));
  const source = path.join(home, "login.json");
  const link = path.join(home, ".factorio", "player-data.json");
  fs.writeFileSync(source, "my login");

  linkPlayerData(source, home, copy);
  assert.equal(fs.readFileSync(link, "utf8"), "my login");
  fs.writeFileSync(source, "my new login");
  linkPlayerData(source, home, copy);
  assert.equal(fs.readFileSync(link, "utf8"), "my new login");
});

test("a missing Factorio login is an error that names the file", () => {
  assert.throws(
    () => linkPlayerData("/missing/login.json", "/missing/home", assert.fail),
    /^Error: FACTORIO_PLAYER_DATA does not exist: \/missing\/login\.json$/,
  );
});

test("after a stop during the build, nothing else starts, and the output does not blame the build", async (t) => {
  const stop = new AbortController();
  const started: string[][] = [];
  const spawnBuild: Options["spawn"] = async (_, args) => {
    started.push(args);
    stop.abort();
    // It can end well shortly before the signal reaches it.
    return { status: 0 };
  };
  const { buildAndStart, errors } = setUp(t, { spawn: spawnBuild, signal: stop.signal });
  assert.equal(await buildAndStart(["run", "-w"]), 1);
  assert.deepEqual([started, errors()], [[[BUILD, "--tests"]], ""]);
});

test("a stopped run is a failure without a finding, also when FactorioTest calls it a success, as in watch mode", async (t) => {
  const { start, output, errors } = setUp(t, { signal: AbortSignal.abort(), passed: 0, log: "" });
  assert.equal(await start(["run", "-w"]), 1);
  assert.deepEqual([output(), errors()], ["", ""]);
});

// Keeps a stand-in running, but only as long as this test process. The mutation tests kill it at its first failure, and hundreds of
// stand-ins would use up all memory.
const WAIT = `setInterval(() => {
  try {
    process.kill(${process.pid}, 0);
  } catch {
    process.exit();
  }
}, 500);`;

// Stands in for the game: like the real one during a long tick, it ignores a polite request.
const GAME = `
for (const signal of ["SIGTERM", "SIGHUP"]) process.on(signal, () => {});
require("node:fs").appendFileSync("started", "game " + process.pid + "\\n");
${WAIT}
`;
// Stands in for FactorioTest, which calls Ctrl+C in watch mode a success.
const FACTORIO_TEST = `
const { spawn } = require("node:child_process");
require("node:fs").appendFileSync("started", "FactorioTest " + process.pid + "\\n");
if (process.argv.includes("-w")) process.on("SIGINT", () => process.exit(0));
spawn(process.execPath, ["game.js"], { stdio: "inherit" });
${WAIT}
`;
// The build before the run ends at once, unless SLOW_BUILD is set.
const SLOW_BUILD = `
import fs from "node:fs";
if (process.env.SLOW_BUILD || process.argv.includes("--watch")) {
  fs.appendFileSync("started", "build " + process.pid + "\\n");
  ${WAIT}
}
`;

const isRunning = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function waitFor(condition: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (condition()) return;
    await setTimeout(50);
  }
  assert.fail(`It did not happen: ${what}`);
}

/** Starts the real command in a small repository, and stops it when the programs have started. Returns those that it started. */
async function stopCommand(
  t: TestContext,
  args: string[],
  programs: string[],
  { signal, group = false, env = {} }: { signal: NodeJS.Signals; group?: boolean; env?: NodeJS.ProcessEnv },
) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "stop-factorio-"));
  const tools = ["test-factorio.ts", "stoppable.ts", "check-test-names.ts", "package.json"];
  const files = [...tools.map((name) => `tooling/${name}`), "scripts/check-lua-rules.js", "factorio-test.json"];
  for (const file of files) fs.cpSync(path.join(ROOT, file), path.join(repo, file));
  const written = {
    "tooling/build-mod.ts": SLOW_BUILD,
    [CLI]: FACTORIO_TEST,
    "game.js": GAME,
    "squirrel_madness/control.lua": "",
    ...SOURCES,
  };
  for (const [file, text] of Object.entries(written)) {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
  }
  const luaparse = path.dirname(createRequire(import.meta.url).resolve("luaparse/package.json"));
  fs.symlinkSync(luaparse, path.join(repo, "node_modules/luaparse"), "junction");

  const list = path.join(repo, "started");
  // Only whole lines, because a program can still be writing its own. Half a line has no pid, and `kill 0` would end this test too.
  const readStarted = () =>
    fs.existsSync(list)
      ? [...fs.readFileSync(list, "utf8").matchAll(/^(\S+) (\d+)\n/gm)].map(([, name, pid]) => ({
          name,
          pid: Number(pid),
        }))
      : [];
  const pids = () => readStarted().map(({ pid }) => pid);
  t.after(() => {
    for (const pid of pids().filter(isRunning)) process.kill(pid, "SIGKILL");
    fs.rmSync(repo, { recursive: true, force: true });
  });
  const child = spawn(process.execPath, ["tooling/test-factorio.ts", ...args], {
    cwd: repo,
    env: { ...process.env, FACTORIO_PATH: FACTORIO, FACTORIO_PLAYER_DATA: "", ...env },
    stdio: ["ignore", "pipe", "inherit"],
    detached: group,
  });
  let output = "";
  child.stdout.on("data", (data) => (output += String(data)));
  const ended = new Promise<number | null>((resolve) => child.on("exit", resolve));
  await waitFor(() => readStarted().length === programs.length, `${programs.join(", ")} started`);
  process.kill(group ? -child.pid! : child.pid!, signal);
  const status = await ended;
  await waitFor(() => !pids().some(isRunning), "all programs ended");
  return { status, output, started: readStarted().map(({ name }) => name) };
}

const skip = process.platform === "win32" && "Windows has no signals";

// [name, arguments, programs that run]
for (const [name, args, programs] of [
  ["a normal run", ["run"], ["FactorioTest", "game"]],
  ["watch mode", ["run", "-w"], ["FactorioTest", "build", "game"]],
] as const) {
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    test(`in ${name}, ${signal} only to the command also ends FactorioTest and the game`, { skip }, async (t) => {
      const { status, output, started } = await stopCommand(t, [...args], [...programs], { signal });
      assert.deepEqual([status, output], [1, "Tests: stopped, no result\n"]);
      assert.deepEqual(new Set(started), new Set(programs));
    });
  }
}

test("Ctrl+C in watch mode, which reaches all programs, ends with exit code 1", { skip }, async (t) => {
  const options = { signal: "SIGINT", group: true } as const;
  const { status, output } = await stopCommand(t, ["run", "-w"], ["FactorioTest", "build", "game"], options);
  assert.deepEqual([status, output], [1, "Tests: stopped, no result\n"]);
});

test("a stop during the build before the run ends the build, and no game starts", { skip }, async (t) => {
  const env = { SLOW_BUILD: "1" };
  const { status, output, started } = await stopCommand(t, ["run"], ["build"], { signal: "SIGTERM", env });
  assert.deepEqual([status, output, started], [1, "Tests: stopped, no result\n", ["build"]]);
});

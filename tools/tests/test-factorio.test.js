const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { buildMod, linkPlayerData, main, readEnv, run } = require("../../scripts/test-factorio.js");

const CLI = "node_modules/factorio-test-cli/cli.js";
const toWindowsPath = (file) => file.replace("/mnt/c/", "C:\\").replaceAll("/", "\\");

test(".env.local wins over a system variable", () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "env-"));
  const file = path.join(folder, ".env.local");
  process.env.SQUIRREL_TEST = "from the system";
  try {
    fs.writeFileSync(file, '# my Factorio\nSQUIRREL_TEST="from the file"\n');
    assert.equal(readEnv(file).SQUIRREL_TEST, "from the file");
    assert.equal(readEnv(path.join(folder, "missing")).SQUIRREL_TEST, "from the system");
  } finally {
    delete process.env.SQUIRREL_TEST;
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

const captured = (t, method) => {
  const { mock } = t.mock.method(console, method, () => {});
  return () => mock.calls.map(({ arguments: [line] }) => line).join("\n");
};

const BUILD = "tooling/build-mod.ts";

// Stands in for the build and for FactorioTest: like a real run, that one writes the results and the log of Factorio. With `passed: null`, it writes no results.
function setUp(t, { passed = 1, log = WINDOW + ALL_FIELDS_USED, status = 0, error, build = { status: 0 }, ...options } = {}) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "factorio-test-"));
  t.after(() => fs.rmSync(data, { recursive: true }));
  const started = [], linked = [];
  // Runs next to FactorioTest until it is stopped.
  const startBeside = (command, args, spawnOptions) => {
    started.push({ command, args, options: spawnOptions });
    return { kill: () => started.push("the build stopped") };
  };
  const spawn = (command, args, spawnOptions) => {
    started.push({ command, args, options: spawnOptions });
    if (args[0] === BUILD) return build;
    if (passed !== null) fs.writeFileSync(path.join(data, "test-results.json"), JSON.stringify({ summary: { passed } }));
    fs.writeFileSync(path.join(data, "factorio-current.log"), log);
    return { status, error };
  };
  const output = captured(t, "log"), errors = captured(t, "error");
  const everything = {
    sources: SOURCES, env: { FACTORIO_PATH: FACTORIO }, system: LINUX, data, spawn, convertPath: toWindowsPath,
    linkLogin: (source) => linked.push(source), ...options,
  };
  const start = (args = ["run"]) => run(args, everything);
  const buildAndStart = (args) => main(args, { ...everything, start: startBeside });
  return { data, started, linked, output, errors, start, buildAndStart };
}

test("a run in which a test passed is a success and prints nothing of its own", (t) => {
  const { start, started, output, errors } = setUp(t);
  assert.equal(start(["run", "a filter"]), 0);
  assert.equal(started.length, 1);
  const [{ command, args, options }] = started;
  assert.deepEqual([command, args], [process.execPath, [CLI, "run", "--factorio-path", FACTORIO, "a filter"]]);
  assert.deepEqual(options, { cwd: path.join(__dirname, "../.."), env: { FACTORIO_PATH: FACTORIO }, stdio: "inherit" });
  assert.deepEqual([output(), errors()], ["", ""]);
});

test("a run in which no test passed is a failure", (t) => {
  const { start, errors } = setUp(t, { passed: 0 });
  assert.equal(start(), 1);
  assert.match(errors(), /^Error: no test passed\. Does the filter match/);
});

test("a run without new results, as after the watch mode, does not judge the old ones", (t) => {
  const { data, start } = setUp(t, { passed: null });
  fs.writeFileSync(path.join(data, "test-results.json"), '{"summary":{"passed":0}}');
  assert.equal(start(), 0);
});

test("a run without any results file is no failure", (t) => {
  assert.equal(setUp(t, { passed: null }).start(), 0);
});

test("a prototype field that Factorio does not use is a failure, and the output names each one", (t) => {
  const unused = ["Value ROOT.recipe.nut-feed.colour was not used.", "Value ROOT.item.acorn.stack was not used."];
  const { start, output, errors } = setUp(t, { log: `${WINDOW}1.0 ${unused[0]}\n1.1 Loading\n1.2 ${unused[1]}\n${ALL_FIELDS_USED}` });
  assert.equal(start(), 1);
  assert.equal(output(), unused.join("\n"));
  assert.equal(errors(), "Error: Factorio does not use the prototype fields above");
});

const STOPPED = `  43.534 Error RunTest.cpp:101: Error at tick 7592: The mod Squirrel Madness (0.1.0) caused a non-recoverable error.
__squirrel_madness__/scripts/nut.lua:3: broken
stack traceback:
	__squirrel_madness__/scripts/nut.lua:3: in function 'crack'
`;
const PROVOKED = "   0.500 Script @__squirrel_madness__/a.lua:1: 0.400 Error a.lua: broken\nstack traceback:\n\ta.lua:1: in main chunk\n";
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
  ["with a window, and an error of Factorio without Lua code", `${WINDOW}   0.100 Error Sound.cpp:12: no device\n   0.200 Script @a.lua:1: stack traceback:\n`],
]) {
  test(`a game ${name}, that ended well, is a success`, (t) => {
    const { start, output, errors } = setUp(t, { log: log + ALL_FIELDS_USED });
    assert.equal(start(), 0);
    assert.deepEqual([output(), errors()], ["", ""]);
  });
}

for (const [name, log] of [["without", NO_WINDOW], ["with", WINDOW]]) {
  test(`an error of a mod that stopped a game ${name} a window after the tests is a failure`, (t) => {
    const { start, output, errors } = setUp(t, { log: `${log}${ALL_FIELDS_USED}  43.533 Loading\n${STOPPED}  43.540 Goodbye\n` });
    assert.equal(start(), 1);
    assert.equal(output(), STOPPED.trim());
    assert.equal(errors(), "Error: the error above stopped the game, although the tests ended. For its TypeScript lines, run `pnpm run translate-error`");
  });
}

for (const [name, log] of [
  ["a game that was killed", NO_WINDOW],
  ["a game whose log lost its first lines", ""],
  ["a game that was killed in a scenario", SCENARIO],
  ["a crash", `${NO_WINDOW}   3.058 Error CrashHandler.cpp:614: Received SIGSEGV\n`],
  ["a game that was killed after a mod wrote the text of a success", `${NO_WINDOW}   0.500 Script @a.lua:1: 0.400 Info a: Test passed at tick 1\n`],
]) {
  test(`${name} after the tests is a failure`, (t) => {
    const { data, start, output, errors } = setUp(t, { log: log + ALL_FIELDS_USED });
    assert.equal(start(), 1);
    assert.equal(output(), "");
    assert.equal(errors(), `Error: the game crashed or was stopped after the tests, see ${path.join(data, "factorio-current.log")}`);
  });
}

test("a log without the check for unused prototype fields is a failure", (t) => {
  const { data, start, errors } = setUp(t, { log: `${WINDOW}Checking unused prototype data\n` });
  assert.equal(start(), 1);
  assert.equal(errors(), `Error: no check for unused prototype fields in ${path.join(data, "factorio-current.log")}`);
});

test("a run that fails keeps its exit code, also when tests passed", (t) => {
  assert.equal(setUp(t, { status: 3 }).start(), 3);
});

test("a run that a signal stopped is a failure", (t) => {
  assert.equal(setUp(t, { status: null }).start(), 1);
});

test("a program that cannot start is an error", (t) => {
  const { start } = setUp(t, { status: null, error: new Error("spawn node.exe ENOENT") });
  assert.throws(() => start(), /ENOENT/);
});

test("a require that would crash Factorio stops the run before the start", (t) => {
  const { start, started, output, errors } = setUp(t, { sources: { ...SOURCES, "control.lua": 'function on_tick()\n  require("scripts.a")\nend\n' } });
  assert.equal(start(), 1);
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
]) {
  test(`the test command with ${name} builds first, and then runs the tests with the built mod`, (t) => {
    const { buildAndStart, started, errors } = setUp(t);
    assert.equal(buildAndStart(["run", ...args]), 0);
    const options = { cwd: path.join(__dirname, "../.."), env: { FACTORIO_PATH: FACTORIO }, stdio: "inherit" };
    assert.deepEqual(started, [
      { command: process.execPath, args: [BUILD, "--tests"], options },
      { command: process.execPath, args: [CLI, "run", "--factorio-path", FACTORIO, ...BUILT, ...args], options },
    ]);
    assert.equal(errors(), "");
  });
}

test("the test command returns the exit code of the tests", (t) => {
  assert.equal(setUp(t, { status: 3 }).buildAndStart(["run"]), 3);
});

// [how the build ends, exit code]
for (const [status, code] of [[2, 2], [null, 1]]) {
  test(`when the build ends with ${status}, no test starts, and the message says why`, (t) => {
    const { buildAndStart, started, errors } = setUp(t, { build: { status } });
    assert.equal(buildAndStart(["run", "-w"]), code);
    assert.deepEqual(started.map(({ args }) => args), [[BUILD, "--tests"]]);
    assert.equal(errors(), "Error: no test started, because the build of the mod failed");
  });
}

test("a build for another command gets its options, and starts no test", () => {
  const started = [];
  const spawn = (command, args) => {
    started.push(args);
    return { status: 0 };
  };
  assert.equal(buildMod({ args: ["--branches", "folder"], spawn, env: {}, system: { platform: "linux", release: "" } }), 0);
  assert.deepEqual(started, [[BUILD, "--tests", "--branches", "folder"]]);
});

test("a build that cannot start is an error", (t) => {
  const { buildAndStart } = setUp(t, { build: { status: null, error: new Error("spawn node.exe ENOENT") } });
  assert.throws(() => buildAndStart(["run"]), /ENOENT/);
});

for (const option of ["-w", "--watch", "-gw", "-wg"]) {
  test(`with ${option}, the mod is built after each change, until the tests end`, (t) => {
    const { buildAndStart, started } = setUp(t);
    assert.equal(buildAndStart(["run", option]), 0);
    const options = { cwd: path.join(__dirname, "../.."), env: { FACTORIO_PATH: FACTORIO }, stdio: "inherit" };
    assert.deepEqual(started, [
      { command: process.execPath, args: [BUILD, "--tests"], options },
      { command: process.execPath, args: [BUILD, "--tests", "--watch", "--stop-with-parent"], options: { ...options, stdio: ["pipe", "inherit", "inherit"] } },
      { command: process.execPath, args: [CLI, "run", "--factorio-path", FACTORIO, ...BUILT, option], options },
      "the build stopped",
    ]);
  });
}

test("in WSL with the Factorio of Windows, the Node of Windows builds, because it sees when a program of Windows saves a file", (t) => {
  const env = { PATH: "/bin", FACTORIO_PATH: "/mnt/c/factorio.exe" };
  let converted = 0;
  const convertPath = (file) => {
    converted += 1;
    return toWindowsPath(file);
  };
  const { buildAndStart, started } = setUp(t, { system: WSL, env, convertPath });
  assert.equal(buildAndStart(["run", "-w"]), 0);
  const programs = started.slice(0, 3);
  assert.deepEqual(programs.map(({ command }) => command), ["node.exe", "node.exe", "node.exe"]);
  for (const { options } of programs) assert.equal(options.env.PATH, "/bin:/mnt/c/Program Files/nodejs");
  assert.equal(converted, 1, "only FactorioTest needs the path of Factorio");
});

test("a PATH that already contains the Node of Windows stays the same", (t) => {
  const env = { PATH: "/mnt/c/Program Files/nodejs:/bin", FACTORIO_PATH: "/mnt/c/factorio.exe" };
  const { start, started } = setUp(t, { system: WSL, env });
  assert.equal(start(), 0);
  assert.equal(started[0].options.env.PATH, env.PATH);
});

// [name, FACTORIO_PATH, options with the path]
for (const [name, factorio, pathOptions] of [
  ["with FACTORIO_PATH, the path comes before the options, because --factorio-args takes all values after it", FACTORIO, ["--factorio-path", FACTORIO]],
  ["without FACTORIO_PATH, factorio-test-cli searches for Factorio", undefined, []],
]) {
  test(name, (t) => {
    const { start, started } = setUp(t, { system: WSL, env: { FACTORIO_PATH: factorio } });
    const options = ["--factorio-args", "--verbose", "--", "a filter"];
    assert.equal(start(["run", ...options]), 0);
    assert.deepEqual([started[0].command, started[0].args], [process.execPath, [CLI, "run", ...pathOptions, ...options]]);
  });
}

const LOGIN = "/home/me/login/player-data.json";
// [system, name and release, FACTORIO_PATH, command, --factorio-path, PATH, linked login]
const RUNS = [
  ["Windows", WINDOWS, "C:/factorio.exe", process.execPath, "C:/factorio.exe", "/bin", []],
  ["WSL with the Factorio of Windows", WSL, "/mnt/c/factorio.exe", "node.exe", "C:\\factorio.exe", "/bin:/mnt/c/Program Files/nodejs", []],
  ["WSL with the Factorio of Linux", WSL, FACTORIO, process.execPath, FACTORIO, "/bin", [LOGIN]],
  ["Linux", LINUX, FACTORIO, process.execPath, FACTORIO, "/bin", [LOGIN]],
  // Nothing converts a path outside of WSL, whatever the name of the file is.
  ["Linux with an .exe", LINUX, "/mnt/c/factorio.exe", process.execPath, "/mnt/c/factorio.exe", "/bin", [LOGIN]],
  ["Windows with a release that names Microsoft", { ...WSL, platform: "win32" }, "/mnt/c/factorio.exe", process.execPath, "/mnt/c/factorio.exe", "/bin", []],
];

for (const [name, system, factorio, command, factorioPath, searchPath, logins] of RUNS) {
  test(`a run on ${name} starts the right Node, and links the Factorio login only for a Factorio of Linux`, (t) => {
    const env = { PATH: "/bin", FACTORIO_PATH: factorio, FACTORIO_PLAYER_DATA: LOGIN };
    const { start, started, linked } = setUp(t, { system, env });
    assert.equal(start(), 0);
    assert.deepEqual([started[0].command, started[0].args], [command, [CLI, "run", "--factorio-path", factorioPath]]);
    assert.equal(started[0].options.env.PATH, searchPath);
    assert.deepEqual(linked, logins);
  });
}

test("without FACTORIO_PLAYER_DATA no login is linked", (t) => {
  const { start, linked } = setUp(t);
  start();
  assert.deepEqual(linked, []);
});

test("the Factorio login replaces an old one in the folder where factorio-test-cli looks for it", (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "home-"));
  t.after(() => fs.rmSync(home, { recursive: true }));
  const source = path.join(home, "login.json");
  const link = path.join(home, ".factorio", "player-data.json");
  fs.writeFileSync(source, "my login");

  // On Windows, only some users may create a symbolic link, so a copy stands in for it. Like the link, it fails when the file exists.
  const copy = (from, to) => fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
  linkPlayerData(source, home, copy);
  assert.equal(fs.readFileSync(link, "utf8"), "my login");
  fs.writeFileSync(source, "my new login");
  linkPlayerData(source, home, copy);
  assert.equal(fs.readFileSync(link, "utf8"), "my new login");
});

test("a missing Factorio login is an error that names the file", () => {
  assert.throws(() => linkPlayerData("/missing/login.json", "/missing/home", assert.fail), /^Error: FACTORIO_PLAYER_DATA does not exist: \/missing\/login\.json$/);
});

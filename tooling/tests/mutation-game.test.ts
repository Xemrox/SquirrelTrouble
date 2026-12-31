import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { findSelected, linkFolder, play, toPatterns, type Run } from "../mutation/game.ts";

function createFolder(t: TestContext): string {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "mutation-test-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  return folder;
}

const write = (file: string, content: string, mode?: number) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, { mode });
};

test("only the names of the given tests match the patterns", () => {
  assert.deepEqual(toPatterns(["a > it's 50% (of b-c)"]), ["^a %> it%'s 50%% %(of b%-c%)$"]);
});

test("too many tests for one command line are replaced by their groups", () => {
  const names = Array.from({ length: 1000 }, (_, index) => `tests > group ${index % 2} > does ${index}`);
  assert.deepEqual(toPatterns(names), ["^tests %> group 0", "^tests %> group 1"]);
});

const passed = (name: string) => ({ path: name, file: "", ms: 1, steps: 0 });

test("the given tests run alone when their names fit in one command line", () => {
  const [first, second] = [passed("tests > group > a"), passed("tests > group > b")];
  assert.deepEqual(findSelected([first], [first, second]), [first]);
});

test("the other tests of a group also run when only the names of the groups fit", () => {
  const given = Array.from({ length: 1000 }, (_, index) => passed(`tests > group ${index % 2} > does ${index}`));
  const sameGroup = passed("tests > group 1 > not given");
  const all = [passed("tests > other > a"), ...given, sameGroup, passed("more > tests > group 1")];
  assert.deepEqual(findSelected(given, all), [...given, sameGroup]);
});

test("a linked folder has the same files, and a new file in it does not reach the original", (t) => {
  const root = createFolder(t);
  write(path.join(root, "from/a/b.lua"), "code");
  linkFolder(path.join(root, "from"), path.join(root, "new/to"));
  write(path.join(root, "new/to/a/new.lua"), "");
  assert.equal(fs.readFileSync(path.join(root, "new/to/a/b.lua"), "utf8"), "code");
  assert.deepEqual(fs.readdirSync(path.join(root, "from/a")), ["b.lua"]);
});

/** What the stand-in for Factorio found in its files and arguments. */
interface Started {
  pid: number;
  hasSave: boolean;
  canDebug: boolean;
  tests: string;
  mods: string[];
  folder: string;
  config: string;
  switch?: string;
}

/**
 * The code of a stand-in for Factorio. Like the real one, it refuses unknown arguments. It writes what it got to `started`, prints
 * the lines, and then ends in the given way. A game that hangs still ends after some seconds, so that it never outlives a failed
 * test for long, but then it prints "not stopped", and `started` is gone.
 */
const createCode = (started: string, lines: string[], ending: keyof typeof ENDINGS) => `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const type = "string";
const { values } = require("node:util").parseArgs({ options: {
  "test-save": { type }, "mod-directory": { type }, config: { type }, "test-arg": { type },
  "enable-unsafe-lua-debug-api": { type: "boolean", default: false },
} });
const mods = values["mod-directory"];
const change = path.join(mods, "squirrel_madness/scripts/mutation_run.lua");
const started = ${JSON.stringify(started)};
fs.writeFileSync(started + ".new", JSON.stringify({
  pid: process.pid,
  hasSave: fs.statSync(values["test-save"]).isFile(),
  canDebug: values["enable-unsafe-lua-debug-api"],
  tests: values["test-arg"],
  mods: fs.readdirSync(mods).toSorted(),
  folder: path.dirname(mods),
  config: fs.readFileSync(values.config, "utf8"),
  switch: fs.existsSync(change) ? fs.readFileSync(change, "utf8") : undefined,
}));
fs.renameSync(started + ".new", started);
console.log(${JSON.stringify(lines.join("\n"))});
${ENDINGS[ending]}
`;
const ENDINGS = {
  ends: "",
  hangs: 'setTimeout(() => { console.log("not stopped"); fs.rmSync(started, { force: true }); }, 5000);',
  "is killed": 'process.kill(process.pid, "SIGKILL");',
};

function createGame(t: TestContext, lines: string[], ending: keyof typeof ENDINGS = "ends") {
  const root = createFolder(t);
  const [factorio, started] = [path.join(root, "factorio"), path.join(root, "started.json")];
  write(factorio, createCode(started, lines, ending), 0o755);
  write(path.join(root, "data/config.ini"), "; write-data=example\n[path]\nwrite-data=old\n[other]\n");
  write(path.join(root, "data/mods/other/info.json"), "{}");
  write(path.join(root, "mod/scripts/a.lua"), "");
  const folder = path.join(root, "games");
  fs.mkdirSync(folder);
  const run: Run = {
    mod: path.join(root, "mod"),
    switch: { active: "7", limit: 20, depth: 10 },
    tests: ["a"],
    seconds: 20,
  };
  return {
    setup: { factorio, data: path.join(root, "data"), folder },
    run,
    /** Also false after a game that hangs was not stopped. */
    isStarted: () => fs.existsSync(started),
    started: () => JSON.parse<Started>(fs.readFileSync(started, "utf8")),
  };
}

const isRunning = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
const never = () => new AbortController().signal;
// A script with `#!` does not start on Windows.
const posix = { skip: process.platform === "win32" };
const WAIT = { timeout: 20_000 };
const SUCCESS = "  36.268 Info RunTest.cpp:105: Test passed at tick 78686";
const FAILED = 'FACTORIO-TEST-EVENT:{"type":"testFailed","test":{"path":"a"},"errors":["wrong"]}';

test("a game gets the tests and the change, and leaves no files", posix, async (t) => {
  const lines = ["MUTATION:active", "FACTORIO-TEST-RESULT:passed", SUCCESS];
  const { setup, run, started } = createGame(t, lines);
  const { reading, stuck, output } = await play(setup, run, never());
  assert.deepEqual([reading.active, reading.finished, stuck, output], [true, true, false, lines.join("\n")]);
  const { hasSave, tests, switch: change } = started();
  assert.equal(hasSave, true);
  assert.equal(tests, 'FACTORIO_TEST:{"mod":"squirrel_madness","config":{"test_pattern":["^a$"],"bail":1}}');
  assert.equal(change, 'return { active = "7", limit = 20, depth = 10 }\n');
  assert.deepEqual(fs.readdirSync(setup.folder), []);
});

test("each game writes to a folder of its own, which has the other mods too", posix, async (t) => {
  const { setup, run, started } = createGame(t, []);
  await play(setup, run, never());
  const { folder, config, mods } = started();
  assert.equal(path.dirname(folder), setup.folder);
  assert.equal(config, `; write-data=example\n[path]\nwrite-data=${folder}\n[other]\n`);
  assert.deepEqual(mods, ["other", "squirrel_madness"]);
});

test("a game that records the changes runs all tests, also after a failure", posix, async (t) => {
  const { setup, run, started } = createGame(t, [FAILED]);
  const { reading } = await play(setup, { mod: run.mod, seconds: run.seconds, switch: { record: true } }, never());
  assert.deepEqual(reading.failures, ["a: wrong"]);
  const { tests, canDebug, switch: change } = started();
  assert.equal(tests, 'FACTORIO_TEST:{"mod":"squirrel_madness","config":{}}');
  assert.deepEqual([canDebug, change], [true, "return { record = true }\n"]);
});

test("the normal build gets no switch and no functions for debugging, which make it slow", posix, async (t) => {
  const { setup, run, started } = createGame(t, []);
  await play(setup, { mod: run.mod, seconds: run.seconds }, never());
  const { canDebug, switch: change } = started();
  assert.deepEqual([canDebug, change], [false, undefined]);
});

test("a game ends at the first failure, and in an endless loop", posix, async (t) => {
  for (const line of [FAILED, "MUTATION:endless"]) {
    const { setup, run, isStarted } = createGame(t, [line], "hangs");
    const { stuck, output } = await play(setup, run, never());
    assert.deepEqual([isStarted(), stuck], [true, false], line);
    assert.doesNotMatch(output, /Something else/);
  }
});

test("a game that does not end is stopped after the time limit", posix, async (t) => {
  const { setup, run } = createGame(t, [], "hangs");
  // On a busy computer, the time can be over before the game prints anything.
  const { stuck, reading, output } = await play(setup, { ...run, seconds: 0.3 }, never());
  assert.deepEqual([stuck, reading.finished, output], [true, false, ""]);
});

test("the output says when something else stopped the game", posix, async (t) => {
  const { setup, run } = createGame(t, ["hello"], "is killed");
  assert.match((await play(setup, run, never())).output, /^hello\nSomething else stopped the game with SIGKILL/);
});

test("the output has the last 15 lines, without the events of the tests", posix, async (t) => {
  const lines = Array.from({ length: 20 }, (_, index) => `line ${index}`);
  const { setup, run } = createGame(t, [...lines, FAILED.replace("testFailed", "testSkipped")]);
  assert.equal((await play(setup, run, never())).output, lines.slice(5).join("\n"));
});

test("an event that cannot be read is an error with its line, and stops the game", posix, async (t) => {
  const line = 'FACTORIO-TEST-EVENT:{"type":';
  const { setup, run, isStarted, started } = createGame(t, [line], "hangs");
  await assert.rejects(play(setup, run, never()), (error: Error) => {
    assert.ok(error.message.endsWith(line), error.message);
    assert.ok(error.cause instanceof SyntaxError);
    return true;
  });
  const { pid } = started();
  await t.waitFor(() => assert.equal(isRunning(pid), false), WAIT);
  assert.ok(isStarted());
  assert.deepEqual(fs.readdirSync(setup.folder), []);
});

test("an interrupted game is stopped and leaves no files", posix, async (t) => {
  const { setup, run, isStarted, started } = createGame(t, [], "hangs");
  const stop = new AbortController();
  const stopped = assert.rejects(play(setup, run, stop.signal), /Stopped by SIGINT/);
  await t.waitFor(() => assert.ok(isStarted()), WAIT);
  stop.abort(new Error("Stopped by SIGINT"));
  await stopped;
  assert.equal(isRunning(started().pid), false);
  assert.deepEqual(fs.readdirSync(setup.folder), []);
});

test("no game starts after an interruption", posix, async (t) => {
  const { setup, run, isStarted } = createGame(t, []);
  await assert.rejects(play(setup, run, AbortSignal.abort(new Error("Stopped by SIGINT"))), /Stopped by SIGINT/);
  assert.equal(isStarted(), false);
});

test("a game that ended no longer listens to the signal, which thousands of games share", posix, async (t) => {
  const { setup, run } = createGame(t, []);
  const signal = never();
  await play(setup, run, signal);
  assert.deepEqual(getEventListeners(signal, "abort"), []);
});

test("a Factorio that does not start is an error", async (t) => {
  const { setup, run } = createGame(t, []);
  await assert.rejects(play({ ...setup, factorio: path.join(setup.folder, "missing") }, run, never()), /ENOENT/);
});

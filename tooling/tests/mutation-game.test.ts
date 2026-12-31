import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { linkFolder, play, toPatterns, type Run } from "../mutation/game.ts";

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

test("a linked folder has the same files, and a new file in it does not reach the original", (t) => {
  const root = createFolder(t);
  write(path.join(root, "from/a/b.lua"), "code");
  linkFolder(path.join(root, "from"), path.join(root, "to"));
  write(path.join(root, "to/a/new.lua"), "");
  assert.equal(fs.readFileSync(path.join(root, "to/a/b.lua"), "utf8"), "code");
  assert.deepEqual(fs.readdirSync(path.join(root, "from/a")), ["b.lua"]);
});

/** Stands in for Factorio: a script that prints the given lines, and then does not end on its own when `hangs` is true. */
function createGame(t: TestContext, lines: string[], hangs = false) {
  const root = createFolder(t);
  const factorio = path.join(root, "factorio");
  const body = `console.log(${JSON.stringify(lines.join("\n"))});${hangs ? " setInterval(() => {}, 1000);" : ""}
require("node:fs").writeFileSync(${JSON.stringify(path.join(root, "pid"))}, String(process.pid));
require("node:fs").writeFileSync(${JSON.stringify(path.join(root, "args.json"))}, JSON.stringify(process.argv.slice(2)));`;
  write(factorio, `#!${process.execPath}\n${body}\n`, 0o755);
  write(path.join(root, "data/config.ini"), "[path]\nwrite-data=old\n");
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
    args: (): string[] => JSON.parse(fs.readFileSync(path.join(root, "args.json"), "utf8")),
    pid: () => Number(fs.readFileSync(path.join(root, "pid"), "utf8")),
  };
}

const isRunning = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
// A script with `#!` does not start on Windows.
const posix = { skip: process.platform === "win32" };
const SUCCESS = "  36.268 Info RunTest.cpp:105: Test passed at tick 78686";
const FAILED = 'FACTORIO-TEST-EVENT:{"type":"testFailed","test":{"path":"a"},"errors":["wrong"]}';

test("a game gets the tests and the change, and leaves no files", posix, async (t) => {
  const { setup, run, args } = createGame(t, ["MUTATION:active", "FACTORIO-TEST-RESULT:passed", SUCCESS]);
  const { reading, stuck, output } = await play(setup, run, new AbortController().signal);
  assert.deepEqual([reading.active, reading.finished, stuck], [true, true, false]);
  assert.match(output, /RESULT:passed\n/);
  assert.ok(args().includes('FACTORIO_TEST:{"mod":"squirrel_madness","config":{"test_pattern":["^a$"],"bail":1}}'));
  assert.deepEqual(fs.readdirSync(setup.folder), []);
});

test(
  "only a game with the switch gets the functions for debugging, which make the normal build slow",
  posix,
  async (t) => {
    for (const hasSwitch of [true, false]) {
      const { setup, run, args } = createGame(t, []);
      const { switch: options, ...normal } = run;
      await play(setup, hasSwitch ? { ...normal, switch: options! } : normal, new AbortController().signal);
      assert.equal(args().includes("--enable-unsafe-lua-debug-api"), hasSwitch);
    }
  },
);

test("a game ends at the first failure, and in an endless loop", posix, async (t) => {
  for (const line of [FAILED, "MUTATION:endless"]) {
    const { setup, run } = createGame(t, [line], true);
    const { stuck } = await play(setup, run, new AbortController().signal);
    assert.equal(stuck, false, line);
  }
});

test("a game that does not end is stopped after the time limit", posix, async (t) => {
  const { setup, run, pid } = createGame(t, ["hello"], true);
  const { stuck, reading } = await play(setup, { ...run, seconds: 1 }, new AbortController().signal);
  assert.deepEqual([stuck, reading.finished], [true, false]);
  assert.equal(isRunning(pid()), false);
});

test("the output says when something else stopped the game", posix, async (t) => {
  const { setup, run, pid } = createGame(t, ["hello", FAILED.replace("testFailed", "testSkipped")], true);
  const game = play(setup, { ...run, switch: { record: true } }, new AbortController().signal);
  globalThis.setTimeout(() => process.kill(pid(), "SIGKILL"), 1000);
  assert.match((await game).output, /^hello\nSomething else stopped the game with SIGKILL/);
});

test("an interrupted game is stopped and leaves no files", posix, async (t) => {
  const { setup, run, pid } = createGame(t, ["hello"], true);
  const stop = new AbortController();
  globalThis.setTimeout(() => stop.abort(new Error("Stopped by SIGINT")), 1000);
  await assert.rejects(play(setup, run, stop.signal), /Stopped by SIGINT/);
  assert.equal(isRunning(pid()), false);
  assert.deepEqual(fs.readdirSync(setup.folder), []);
});

test("a Factorio that does not start is an error", async (t) => {
  const { setup, run } = createGame(t, []);
  await assert.rejects(
    play({ ...setup, factorio: path.join(setup.folder, "missing") }, run, new AbortController().signal),
    /ENOENT/,
  );
});

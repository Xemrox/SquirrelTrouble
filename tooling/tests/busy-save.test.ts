import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import {
  checkMeasurement,
  findMissing,
  findSave,
  fingerprint,
  main,
  measure,
  playSave,
  readModes,
  type Contents,
} from "../busy-save.ts";
import type { runIn } from "../lua-version.ts";

// No test starts the game, but the tool wants to know where it is.
process.env["FACTORIO_PATH"] ??= "factorio";

const MODES = ["idle", "flee"];
const CONTENTS: Contents = {
  tick: 5000,
  players: 1,
  squirrels: 100,
  lost_squirrels: 0,
  modes: { idle: 60, flee: 40 },
  states: { calm: 100 },
  belt_rides: 5,
  carrying: 1,
  filled_stashes: 3,
  stash_items: 90,
  stocked_feeders: 2,
  empty_feeders: 2,
  saplings: 4,
  picked_nut_trees: 4,
  regions: 9,
  incidents: { death: 1, relocation: 1, "rough-handling": 1 },
  pending_waves: 1,
  launched_waves: 1,
  biters: 5,
};

function createFolder(t: TestContext): string {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "busy-save-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  return folder;
}

function writeMod(folder: string, code: string): string {
  fs.mkdirSync(path.join(folder, "scripts/squirrels"), { recursive: true });
  fs.writeFileSync(path.join(folder, "control.lua"), code);
  fs.writeFileSync(path.join(folder, "data.lua"), "");
  const record = '---@alias SquirrelMode "idle"|"flee"\n';
  fs.writeFileSync(path.join(folder, "scripts/squirrels/record.lua"), record);
  return folder;
}

interface Fake {
  before?: Partial<Contents>;
  after?: Partial<Contents>;
  log?: string;
  times?: string;
  refresh?: string;
  result?: Record<string, unknown>;
  /** Without this, the game ends before it wrote the save. */
  saves?: boolean;
}

/** Stands in for the game: it writes what the game would write, and notes the folder and the arguments of each start. */
function fakeGame({ before = {}, after = {}, log = "", times, refresh, result = {}, saves = true }: Fake = {}) {
  const starts: { folder: string; args: string[] }[] = [];
  const run: typeof runIn = async ({ parent }, _command, ...args) => {
    starts.push({ folder: parent, args });
    fs.mkdirSync(path.join(parent, "script-output"));
    if (args[0] === "--start-server") {
      if (!saves) throw new Error("no place for a tree");
      fs.mkdirSync(path.join(parent, "saves"));
      fs.writeFileSync(path.join(parent, "saves/_autosave-busy.zip"), "save");
      fs.writeFileSync(path.join(parent, "script-output/saved"), "");
      throw new Error("the driver ends the server");
    }
    const options = fs.readFileSync(path.join(parent, "mods/squirrel_madness/busy-save/options.lua"), "utf8");
    const code = /code = "(\w+)"/.exec(options)?.[1];
    const ticks = Number(/ticks = (\d+)/.exec(options)?.[1]);
    fs.writeFileSync(path.join(parent, "factorio-current.log"), `   0.000 Factorio\n${log}`);
    fs.writeFileSync(
      path.join(parent, "script-output/times.txt"),
      times ?? "Duration: 1500.000000ms\n".repeat(ticks / 1000),
    );
    const calls = Number(/refreshes = (\d+)/.exec(options)?.[1]);
    fs.writeFileSync(path.join(parent, "script-output/refresh.txt"), refresh ?? `Duration: ${calls * 1.25}ms\n`);
    const counted = { before: { ...CONTENTS, ...before }, after: { ...CONTENTS, ...after } };
    const mods = { base: "2.1.28", squirrel_madness: "0.1.0" };
    fs.writeFileSync(
      path.join(parent, "script-output/result.json"),
      JSON.stringify({ code, mods, ticks, queued: 25, ...counted, ...result }),
    );
  };
  return { run, starts };
}

function createOptions(t: TestContext, fake: Fake = {}) {
  const root = createFolder(t);
  const parent = path.join(root, "checkout");
  const repo = path.join(parent, "SquirrelTrouble");
  writeMod(path.join(repo, "squirrel_madness"), "-- lua\n");
  const output = path.join(root, "dist/busy-save.zip");
  const prepare = async () => ({ parent, repo, data: parent });
  const buildMod = (folder: string) => void writeMod(folder, "-- today\n");
  return { parent, output, ...fakeGame(fake), prepare, buildMod };
}

test("reads the modes from the code", (t) => {
  assert.deepEqual(readModes(writeMod(createFolder(t), "")), MODES);
});

test("fails when the code has no list of modes", (t) => {
  const mod = writeMod(createFolder(t), "");
  fs.writeFileSync(path.join(mod, "scripts/squirrels/record.lua"), "");
  assert.throws(() => readModes(mod), /found no modes/);
});

test("names everything that is missing in the save", () => {
  assert.deepEqual(findMissing(CONTENTS, MODES), []);
  const contents = { ...CONTENTS, modes: { idle: 1 }, incidents: { death: 1, relocation: 1 }, carrying: 0 };
  assert.deepEqual(findMissing(contents, MODES), ["mode flee", "incident rough-handling", "carried loot"]);
});

for (const key of [
  "players",
  "belt_rides",
  "carrying",
  "filled_stashes",
  "stocked_feeders",
  "empty_feeders",
  "saplings",
  "picked_nut_trees",
  "pending_waves",
  "launched_waves",
  "biters",
] as const) {
  test(`notices a save without ${key}`, () => {
    assert.equal(findMissing({ ...CONTENTS, [key]: 0 }, MODES).length, 1);
  });
}

test("the fingerprint changes with the content and the name of a file", (t) => {
  const mod = writeMod(createFolder(t), "a");
  const first = fingerprint(mod);
  assert.equal(fingerprint(mod), first);
  fs.writeFileSync(path.join(mod, "control.lua"), "b");
  assert.notEqual(fingerprint(mod), first);
  fs.writeFileSync(path.join(mod, "control.lua"), "a");
  fs.renameSync(path.join(mod, "control.lua"), path.join(mod, "other.lua"));
  assert.notEqual(fingerprint(mod), first);
});

test("the fingerprint does not change with a source map", (t) => {
  const mod = writeMod(createFolder(t), "a");
  const first = fingerprint(mod);
  fs.writeFileSync(path.join(mod, "control.lua.map"), "../src/control.ts");
  assert.equal(fingerprint(mod), first);
});

test("plays the save as a server with a copy of the mod", async (t) => {
  const root = createFolder(t);
  const mod = writeMod(path.join(root, "mod"), "-- lua\n");
  const { run, starts } = fakeGame();

  const save = await playSave(path.join(root, "game"), mod, run);

  assert.equal(fs.readFileSync(save, "utf8"), "save");
  const copy = path.join(root, "game/mods/squirrel_madness");
  assert.equal(fs.readFileSync(path.join(copy, "control.lua"), "utf8"), '-- lua\n\nrequire("busy-save.create")\n');
  assert.ok(fs.existsSync(path.join(copy, "busy-save/create.lua")));
  assert.equal(fs.readFileSync(path.join(mod, "control.lua"), "utf8"), "-- lua\n");
  assert.ok(!fs.existsSync(path.join(mod, "busy-save")));
  assert.match(fs.readFileSync(path.join(root, "game/config.ini"), "utf8"), /^write-data=.*game$/m);
  assert.equal(starts[0]?.args[0], "--start-server");
  assert.ok(starts[0]?.args.includes("--mod-directory"));
});

test("reports the error of the game when it did not save", async (t) => {
  const root = createFolder(t);
  const mod = writeMod(path.join(root, "mod"), "");
  await assert.rejects(playSave(path.join(root, "game"), mod, fakeGame({ saves: false }).run), /no place for a tree/);
});

test("fails when the server ends without an error and without a save", async (t) => {
  const root = createFolder(t);
  const mod = writeMod(path.join(root, "mod"), "");
  await assert.rejects(
    playSave(path.join(root, "game"), mod, async () => {}),
    /ended before it saved/,
  );
});

function createMeasurement(t: TestContext, fake: Fake = {}) {
  const root = createFolder(t);
  const mod = writeMod(path.join(root, "mod"), "-- today\n");
  const save = path.join(root, "save.zip");
  fs.writeFileSync(save, "save");
  const { run } = fakeGame(fake);
  return {
    root,
    mod,
    save,
    start: async (ticks = 2000) => measure(path.join(root, "game"), mod, save, { ticks, run }),
  };
}

test("measures the script time per tick, and says which code the game loaded", async (t) => {
  const { root, mod, start } = createMeasurement(t, { times: "Duration: 1500.5ms\nDuration: 2000ms\n" });
  const { times, code, before, refresh } = await start();
  assert.equal(refresh, 1.25);
  assert.deepEqual(times, [1.5005, 2]);
  assert.equal(code, fingerprint(mod));
  assert.equal(before.squirrels, 100);
  const copy = path.join(root, "game/mods/squirrel_madness");
  // First, so that the driver sees all handlers.
  assert.equal(fs.readFileSync(path.join(copy, "control.lua"), "utf8"), 'require("busy-save.measure")\n-- today\n');
});

const BAD_RUNS: [string, Fake, RegExp][] = [
  ["an error in the log", { log: "   1.000 Error Util.cpp:81: broken\n" }, /had errors:\n +1\.000 Error Util/],
  ["the result of other code", { result: { code: "other" } }, /does not belong to this run/],
  ["fewer ticks", { result: { ticks: 1000 } }, /does not belong to this run/],
  ["another mod", { result: { mods: { base: "", squirrel_madness: "", quality: "" } } }, /other mods: base, quality/],
  ["no time of the refresh", { refresh: "" }, /refresh of the mod did nothing/],
  ["a refresh without work", { result: { queued: 0 } }, /refresh of the mod did nothing/],
  ["too few times", { times: "Duration: 1500ms\n" }, /measured 1 times, not 2/],
];
for (const [name, fake, message] of BAD_RUNS) {
  test(`a measurement fails for ${name}`, async (t) => {
    await assert.rejects(createMeasurement(t, fake).start(), message);
  });
}

test("a measurement fails without a result, without the save, and for a wrong number of ticks", async (t) => {
  const { root, mod, save, start } = createMeasurement(t);
  await assert.rejects(start(1500), /multiple of 1000/);
  const run = async () => fs.writeFileSync(path.join(root, "silent/factorio-current.log"), "");
  await assert.rejects(measure(path.join(root, "silent"), mod, save, { run }), /ended without a result/);
  await assert.rejects(measure(path.join(root, "no-save"), mod, `${save}.x`, { run }), /does not exist/);
});

test("the fingerprint belongs to the copy that the game loads", async (t) => {
  const { root, mod, save } = createMeasurement(t);
  const { run } = fakeGame();
  const before = fingerprint(mod);
  // Another build changes the original while the game runs.
  const changing: typeof runIn = async (...args) => {
    fs.writeFileSync(path.join(mod, "control.lua"), "-- newer\n");
    await run(...args);
  };
  assert.equal((await measure(path.join(root, "game"), mod, save, { ticks: 1000, run: changing })).code, before);
});

test("the name of the save depends on the version of Factorio", { skip: process.platform === "win32" }, (t) => {
  const file = path.join(createFolder(t), "factorio");
  const find = (version: string) => {
    fs.writeFileSync(file, `#!/bin/sh\necho ${version}\n`, { mode: 0o755 });
    return findSave(file);
  };
  const first = find("2.1.28");
  assert.match(first, /dist.busy-save-[0-9a-f]{8}\.zip$/);
  assert.equal(find("2.1.28"), first);
  assert.notEqual(find("2.1.29"), first);
});

test("never uses the folder of another run", async (t) => {
  const { root, start } = createMeasurement(t);
  fs.mkdirSync(path.join(root, "game"));
  await assert.rejects(start(), /EEXIST/);
});

test("fails when the squirrels do not stay busy", () => {
  const base = { code: "", mods: {}, ticks: 1000, times: [1], refresh: 1, queued: 25 };
  const check = (before: Partial<Contents>, after: Partial<Contents>) => () =>
    checkMeasurement({ ...base, before: { ...CONTENTS, ...before }, after: { ...CONTENTS, ...after } }, MODES);
  assert.doesNotThrow(check({}, { carrying: 0 }));
  assert.throws(check({ saplings: 0 }, {}), /does not contain: sapling/);
  assert.throws(check({ lost_squirrels: 1 }, {}), /lost 1 squirrels/);
  assert.throws(check({}, { belt_rides: 0 }), /do not stay busy/);
  assert.throws(check({}, { squirrels: 80 }), /do not stay busy/);
  assert.throws(check({}, { players: 0 }), /do not stay busy/);
});

test("writes the save after both versions played it, and deletes the checkout", async (t) => {
  const options = createOptions(t);
  const { lua, today, output } = await main(options);
  assert.equal(fs.readFileSync(options.output, "utf8"), "save");
  assert.equal(output, options.output);
  assert.notEqual(lua.code, today.code);
  assert.deepEqual(
    options.starts.map(({ args }) => args[0]),
    ["--start-server", "--test-save", "--test-save"],
  );
  assert.ok(!fs.existsSync(options.parent));
  assert.deepEqual(fs.readdirSync(path.dirname(options.output)), ["busy-save.zip"]);
});

test("a failure leaves the old save, and keeps the folder of the games", async (t) => {
  for (const fake of [{ saves: false }, { before: { carrying: 0 } }, { log: "   1.000 Error x\n" }]) {
    const options = createOptions(t, fake);
    fs.mkdirSync(path.dirname(options.output));
    fs.writeFileSync(options.output, "old");
    await assert.rejects(main(options));
    assert.deepEqual(fs.readdirSync(path.dirname(options.output)), ["busy-save.zip"]);
    assert.equal(fs.readFileSync(options.output, "utf8"), "old");
    assert.ok(fs.existsSync(options.parent));
  }
});

test("a failed build stops before any game starts", async (t) => {
  const options = createOptions(t);
  await assert.rejects(main({ ...options, buildMod: () => assert.fail("the build failed") }), /the build failed/);
  assert.deepEqual(options.starts, []);
});

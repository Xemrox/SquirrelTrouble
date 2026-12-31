import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import {
  checkMeasurement,
  createAndReport,
  findMissing,
  findSave,
  fingerprint,
  main,
  measure,
  playSave,
  readModes,
  startsLike,
  type Contents,
  type Measurement,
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

/** Sets the path to Factorio for one test. The file .env.local of this computer does not count. */
function setFactorio(t: TestContext, factorio: string | undefined): void {
  const { existsSync } = fs;
  t.mock.method(fs, "existsSync", (file: string) => path.basename(file) !== ".env.local" && existsSync(file));
  const old = process.env["FACTORIO_PATH"];
  t.after(() => void (process.env["FACTORIO_PATH"] = old));
  if (factorio === undefined) delete process.env["FACTORIO_PATH"];
  else process.env["FACTORIO_PATH"] = factorio;
}

function writeProgram(file: string, code: string): void {
  fs.writeFileSync(file, `#!/bin/sh\n${code}\n`, { mode: 0o755 });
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
  /** Only the game in this folder counts `before` and `after`. The other one counts what it should. */
  only?: string;
}

/** Stands in for the game: it writes what the game would write, and notes the folder and the arguments of each start. */
function fakeGame({ before, after, log = "", times, refresh, result = {}, saves = true, only }: Fake = {}) {
  const starts: { folder: string; args: string[]; limit: number | undefined }[] = [];
  const run: typeof runIn = async ({ parent, limit }, _command, ...args) => {
    starts.push({ folder: parent, args, limit });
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
    const changed = only === undefined || only === path.basename(parent) ? { before, after } : {};
    const counted = { before: { ...CONTENTS, ...changed.before }, after: { ...CONTENTS, ...changed.after } };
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

for (const [key, name] of [
  ["players", "connected player"],
  ["carrying", "carried loot"],
  ["filled_stashes", "filled stash"],
  ["stocked_feeders", "stocked feeder"],
  ["empty_feeders", "empty feeder"],
  ["saplings", "sapling"],
  ["picked_nut_trees", "picked nut tree"],
  ["pending_waves", "pending wave"],
  ["launched_waves", "launched wave"],
  ["biters", "biter"],
] as const) {
  test(`notices a save without ${key}`, () => {
    assert.deepEqual(findMissing({ ...CONTENTS, [key]: 0 }, MODES), [name]);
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
  fs.renameSync(path.join(mod, "other.lua"), path.join(mod, "control.lua"));
  fs.appendFileSync(path.join(mod, "scripts/squirrels/record.lua"), "-- new\n");
  assert.notEqual(fingerprint(mod), first);
});

test("the fingerprint does not change with a source map", (t) => {
  const mod = writeMod(createFolder(t), "a");
  const first = fingerprint(mod);
  fs.writeFileSync(path.join(mod, "control.lua.map"), "../src/control.ts");
  assert.equal(fingerprint(mod), first);
});

test("plays the save as a server with a copy of the mod", async (t) => {
  setFactorio(t, "factorio");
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
  const game = path.join(root, "game");
  assert.match(fs.readFileSync(path.join(game, "config.ini"), "utf8"), /^write-data=.*game$/m);
  const { mods } = JSON.parse<{ mods: { name: string; enabled: boolean }[] }>(
    fs.readFileSync(path.join(game, "mods/mod-list.json"), "utf8"),
  );
  assert.deepEqual(Object.fromEntries(mods.map(({ name, enabled }) => [name, enabled])), {
    base: true,
    squirrel_madness: true,
    "elevated-rails": false,
    quality: false,
    recycler: false,
    "space-age": false,
  });
  // Nobody else can find or join the game, and it runs without a player.
  const settings = JSON.parse<{ visibility: object; auto_pause: boolean }>(
    fs.readFileSync(path.join(game, "server.json"), "utf8"),
  );
  assert.deepEqual([settings.visibility, settings.auto_pause], [{ public: false, lan: false }, false]);
  assert.deepEqual(starts[0]?.args, serverArguments(game));
  const minutes = (starts[0]?.limit ?? 0) / 60_000;
  assert.ok(minutes >= 1 && minutes <= 60, `a game can take ${minutes} minutes`);
});

const serverArguments = (game: string) => [
  "--start-server",
  path.join(game, "base.zip"),
  "--port",
  "0",
  "--bind",
  "127.0.0.1",
  "--server-settings",
  path.join(game, "server.json"),
  "-c",
  path.join(game, "config.ini"),
  "--mod-directory",
  path.join(game, "mods"),
];

test("gives the Factorio of Windows only paths of Windows", { skip: process.platform !== "linux" }, async (t) => {
  const root = createFolder(t);
  setFactorio(t, "/mnt/c/factorio.exe");
  writeProgram(path.join(root, "wslpath"), '[ "$1" = -w ] && echo "C:$2"');
  const old = process.env["PATH"];
  t.after(() => void (process.env["PATH"] = old));
  process.env["PATH"] = `${root}:${old}`;
  const { run, starts } = fakeGame();
  const game = path.join(root, "game");

  await playSave(game, writeMod(path.join(root, "mod"), ""), run);

  assert.deepEqual(
    starts[0]?.args,
    serverArguments(game).map((arg) => (arg.startsWith("/") ? `C:${arg}` : arg)),
  );
  assert.ok(fs.readFileSync(path.join(game, "config.ini"), "utf8").includes(`\nwrite-data=C:${game}\n`));
});

test("asks for the path to Factorio when it is not set", async (t) => {
  const root = createFolder(t);
  setFactorio(t, undefined);
  const mod = writeMod(path.join(root, "mod"), "");
  await assert.rejects(playSave(path.join(root, "game"), mod, fakeGame().run), /set FACTORIO_PATH in \.env\.local/);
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

test("fails when the game reports a save that does not exist", async (t) => {
  const root = createFolder(t);
  const mod = writeMod(path.join(root, "mod"), "");
  await assert.rejects(
    playSave(path.join(root, "game"), mod, async ({ parent }) => {
      fs.mkdirSync(path.join(parent, "script-output"));
      fs.writeFileSync(path.join(parent, "script-output/saved"), "");
    }),
    /did not write .*_autosave-busy\.zip/,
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
  const options = fs.readFileSync(path.join(copy, "busy-save/options.lua"), "utf8");
  assert.match(options, /^return \{ticks = 2000, refreshes = \d+, code = "\w+"\}\n$/);
  // The game must see a changed mod, also when it is the one that made the save.
  assert.notEqual(
    fs.readFileSync(path.join(copy, "data.lua"), "utf8"),
    fs.readFileSync(path.join(mod, "data.lua"), "utf8"),
  );
});

const BAD_RUNS: [string, Fake, RegExp][] = [
  [
    "errors in the log",
    { log: "   1.000 Error Util.cpp:81: broken\n   1.500 Loading\n   2.000 Warning Mod.cpp:9: odd\n" },
    /had errors:\n +1\.000 Error Util\.cpp:81: broken\n +2\.000 Warning Mod\.cpp:9: odd$/,
  ],
  ["the result of other code", { result: { code: "other" } }, /does not belong to this run/],
  ["fewer ticks", { result: { ticks: 1000 } }, /does not belong to this run/],
  ["another mod", { result: { mods: { base: "", squirrel_madness: "", quality: "" } } }, /other mods: base, quality/],
  ["no time of the refresh", { refresh: "" }, /refresh of the mod did nothing/],
  ["a refresh without work", { result: { queued: 0 } }, /refresh of the mod did nothing/],
  ["too few times", { times: "Duration: 1500ms\n" }, /measured 1 times, not 2$/],
];
for (const [name, fake, message] of BAD_RUNS) {
  test(`a measurement fails for ${name}`, async (t) => {
    await assert.rejects(createMeasurement(t, fake).start(), message);
  });
}

test("a measurement fails without a result, without the save, and for a wrong number of ticks", async (t) => {
  const { root, mod, save, start } = createMeasurement(t);
  await assert.rejects(start(1500), /multiple of 1000/);
  await assert.rejects(start(0), /multiple of 1000/);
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
    writeProgram(file, `[ "$1" = --version ] && echo ${version}`);
    return findSave(file);
  };
  const first = find("2.1.28");
  assert.match(first, /dist.busy-save-[0-9a-f]{8}\.zip$/);
  assert.equal(find("2.1.28"), first);
  assert.notEqual(find("2.1.29"), first);
});

test("the name of the save depends on the files that make it", { skip: process.platform === "win32" }, (t) => {
  const factorio = path.join(createFolder(t), "factorio");
  writeProgram(factorio, "echo 2.1.28");
  const first = findSave(factorio);
  const { readFileSync } = fs;
  for (const changed of ["headless-save.zip", "busy-save.ts", "create.lua"]) {
    const read = (file: string) => (path.basename(file) === changed ? "changed" : readFileSync(file));
    const { mock } = t.mock.method(fs, "readFileSync", read);
    assert.notEqual(findSave(factorio), first, changed);
    mock.restore();
  }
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
  assert.doesNotThrow(check({}, { squirrels: 90 }));
  assert.throws(check({ saplings: 0, biters: 0 }, {}), /does not contain: sapling, biter$/);
  assert.throws(check({ lost_squirrels: 1 }, {}), /lost 1 squirrels/);
  assert.throws(check({}, { belt_rides: 0 }), /do not stay busy/);
  assert.throws(check({}, { squirrels: 80 }), /do not stay busy/);
  assert.throws(check({}, { players: 0 }), /do not stay busy/);
});

test("two games start alike when only the number of belt rides differs", () => {
  assert.ok(startsLike(CONTENTS, { ...CONTENTS, belt_rides: 0 }));
  assert.ok(!startsLike(CONTENTS, { ...CONTENTS, saplings: 1000 }));
  assert.ok(!startsLike(CONTENTS, { ...CONTENTS, belt_rides: 0, modes: { idle: 1000 } }));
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

test("checks the game of each version, and that both count the same", async (t) => {
  const cases: [Fake, RegExp][] = [
    [{ only: "play-lua", before: { carrying: 0 } }, /does not contain: carried loot/],
    [{ only: "play-today", before: { carrying: 0 } }, /does not contain: carried loot/],
    [{ only: "play-today", before: { regions: 8 } }, /count different contents/],
  ];
  for (const [fake, message] of cases) {
    const options = createOptions(t, fake);
    await assert.rejects(main(options), message);
    assert.ok(!fs.existsSync(options.output));
  }
});

test("leaves no half save when the new one cannot replace the old one", async (t) => {
  const options = createOptions(t);
  // A folder with a file in it cannot be replaced.
  fs.mkdirSync(path.join(options.output, "blocked"), { recursive: true });
  await assert.rejects(main(options));
  assert.deepEqual(fs.readdirSync(path.dirname(options.output)), ["busy-save.zip"]);
  assert.ok(fs.existsSync(options.parent));
});

test("replaces the old save also when it cannot delete the checkout", async (t) => {
  const options = createOptions(t);
  fs.mkdirSync(path.dirname(options.output));
  fs.writeFileSync(options.output, "old");
  const { rmSync } = fs;
  t.mock.method(fs, "rmSync", (file: string, how: fs.RmOptions) => {
    if (file === options.parent) throw new Error("in use");
    rmSync(file, how);
  });
  const warn = t.mock.method(console, "warn", () => {});
  await main(options);
  assert.equal(fs.readFileSync(options.output, "utf8"), "save");
  assert.deepEqual(
    warn.mock.calls.map((call) => call.arguments),
    [[`Could not delete ${options.parent}: Error: in use`]],
  );
});

test("a failed build stops before any game starts", async (t) => {
  const options = createOptions(t);
  await assert.rejects(main({ ...options, buildMod: () => assert.fail("the build failed") }), /the build failed/);
  assert.deepEqual(options.starts, []);
});

/** Runs the command with a replaced `main`, and returns the exit code and what it printed where. */
async function report(create: typeof main) {
  const lines: string[] = [];
  const print = (stream: string) => (line: string) => void lines.push(`${stream}: ${line}`);
  const code = await createAndReport(create, { log: print("log"), warn: print("warn"), error: print("error") });
  return { code, lines };
}

test("prints the contents and the times, and warns when today's build played differently", async (t) => {
  const output = path.join(createFolder(t), "busy-save.zip");
  fs.writeFileSync(output, "x".repeat(1600));
  const base = {
    mods: {},
    ticks: 10_000,
    before: CONTENTS,
    after: { ...CONTENTS, tick: 15_000 },
    refresh: 1,
    queued: 25,
  };
  const lua: Measurement = { ...base, code: "a1", times: [1.5, 2.004] };
  const today: Measurement = { ...base, code: "b2", times: [1.25, 3] };
  const expected = [
    `log: Contents of the save: ${JSON.stringify(CONTENTS)}`,
    `log: After 10000 ticks: ${JSON.stringify(base.after)}`,
    "log: Script time in ms per tick, for each 1000 ticks:",
    "log:   Lua version   1.50 2.00  (mod a1)",
    "log:   today's build 1.25 3.00  (mod b2)",
    `log: Wrote ${path.relative(process.cwd(), output)}, 2 KB`,
  ];
  assert.deepEqual(await report(async () => ({ lua, today, output })), { code: 0, lines: expected });

  const other = { ...today, after: CONTENTS };
  const warning = `warn: Warning: today's build played differently. It ended with: ${JSON.stringify(CONTENTS)}`;
  assert.deepEqual(await report(async () => ({ lua, today: other, output })), {
    code: 0,
    lines: expected.toSpliced(5, 0, warning),
  });
});

test("prints only the error when there is no new save", async () => {
  const result = await report(async () => Promise.reject(new Error("no squirrels")));
  assert.deepEqual(result, { code: 1, lines: ["error: Error: the save was not changed. no squirrels"] });
});

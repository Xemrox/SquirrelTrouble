import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import {
  compare,
  describeSources,
  estimate,
  findOtherLoad,
  hasGame,
  judge,
  listPrograms,
  main,
  median,
  report,
  type Verdict,
} from "../benchmark.ts";
import type { Contents } from "../busy-save.ts";
import type { runIn } from "../lua-version.ts";

// No test starts the game, but the tool wants to know where it is.
process.env["FACTORIO_PATH"] ??= "factorio";

const CONTENTS: Contents = {
  tick: 5000,
  players: 1,
  squirrels: 100,
  lost_squirrels: 0,
  modes: { idle: 60 },
  states: { calm: 100 },
  belt_rides: 20,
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

interface Game {
  /** What the control.lua of the measured mod contains. */
  code: string;
  /** Counts from 0. */
  number: number;
  ticks: number;
}

interface Fake {
  /** The script time in ms per tick. */
  time?: (game: Game) => number;
  /** The time of the periodic refresh in ms per call. */
  refresh?: (game: Game) => number;
  before?: (game: Game) => Partial<Contents>;
  after?: (game: Game) => Partial<Contents>;
  result?: Record<string, unknown>;
}

const isToday = ({ code }: Game) => code.includes("today");

const writeMod = (folder: string, code: string) => {
  fs.mkdirSync(path.join(folder, "scripts/squirrels"), { recursive: true });
  fs.writeFileSync(path.join(folder, "control.lua"), code);
  fs.writeFileSync(path.join(folder, "scripts/squirrels/record.lua"), '---@alias SquirrelMode "idle"\n');
};

/** Stands in for the checkout, the build and the game. */
function createOptions(
  t: TestContext,
  { time = () => 1, refresh = () => 1, before = () => ({}), after = () => ({}), result = {} }: Fake = {},
) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "benchmark-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const parent = path.join(root, "checkout");
  const repo = path.join(parent, "SquirrelTrouble");
  const save = path.join(root, "save.zip");
  fs.writeFileSync(save, "save");
  writeMod(path.join(repo, "squirrel_madness"), "-- lua");
  const games: Game[] = [];
  const events: string[] = [];
  const run: typeof runIn = async ({ parent: folder }) => {
    events.push("game");
    const mod = path.join(folder, "mods/squirrel_madness");
    const options = fs.readFileSync(path.join(mod, "busy-save/options.lua"), "utf8");
    const ticks = Number(/ticks = (\d+)/.exec(options)?.[1]);
    const game = { code: fs.readFileSync(path.join(mod, "control.lua"), "utf8"), number: games.length, ticks };
    games.push(game);
    fs.mkdirSync(path.join(folder, "script-output"));
    fs.writeFileSync(path.join(folder, "factorio-current.log"), "");
    const line = `Duration: ${(time(game) * 1000).toFixed(6)}ms\n`;
    fs.writeFileSync(path.join(folder, "script-output/times.txt"), line.repeat(ticks / 1000));
    const calls = Number(/refreshes = (\d+)/.exec(options)?.[1]);
    fs.writeFileSync(path.join(folder, "script-output/refresh.txt"), `Duration: ${refresh(game) * calls}ms\n`);
    const content = {
      code: /code = "(\w+)"/.exec(options)?.[1],
      mods: { base: "", squirrel_madness: "" },
      ticks,
      queued: 25,
      before: { ...CONTENTS, ...before(game) },
      after: { ...CONTENTS, ...after(game) },
      ...result,
    };
    fs.writeFileSync(path.join(folder, "script-output/result.json"), JSON.stringify(content));
  };
  return {
    save,
    games,
    events,
    run,
    prepare: async () => ({ parent, repo, data: parent }),
    check: () => void events.push("check"),
    buildMod: (folder: string) => writeMod(folder, "-- today"),
    describe: () => ({ name: "abc1234", code: "" }),
    look: async () => {
      events.push("look");
      return 0;
    },
    create: async () => fs.writeFileSync(save, "new"),
  };
}

test("the median is the middle, or the mean of both in the middle", () => {
  assert.equal(median([9, 1, 2]), 2);
  assert.equal(median([9, 1, 2, 4]), 3);
});

test("the range leaves out a few of the lowest and highest differences", () => {
  // Of 12 differences, 2 on each side: 1 - 2 * (1 + 12 + 66) / 4096.
  const { middle, low, high, certainty } = estimate([500, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0, -500]);
  assert.deepEqual([middle, low, high], [4.5, 1, 8]);
  assert.equal(certainty.toFixed(4), "0.9614");
  // Of 6, nothing can be left out: 1 - 2 / 64.
  assert.deepEqual(estimate([6, 1, 2, 3, 4, 5]), { middle: 3.5, low: 1, high: 6, certainty: 0.96875 });
});

test("compares nothing with too few or broken numbers", () => {
  assert.throws(() => estimate([1, 2, 3, 4, 5]), /cannot compare/);
  assert.throws(() => estimate([1, 2, 3, 4, 5, NaN]), /cannot compare/);
});

const range = (low: number, high: number) => judge({ low, high, middle: (low + high) / 2, certainty: 0.95 });

test("decides only when the whole range is on one side of the limit", () => {
  assert.equal(range(-3, 10), "fast enough");
  assert.equal(range(10.1, 12), "too slow");
  assert.equal(range(-5, 10.1), "undecided");
  assert.equal(range(10, 30), "undecided");
});

const createEnd = (after: Partial<Contents> = {}, queued = 25) => ({ after: { ...CONTENTS, ...after }, queued });

const findOther = (after: Partial<Contents>, queued?: number) => findOtherLoad(createEnd(), createEnd(after, queued));

test("finds games with different work", () => {
  assert.deepEqual(findOther({ squirrels: 91, biters: 4, belt_rides: 11 }), []);
  assert.deepEqual(findOther({ squirrels: 89 }), ["squirrels 100 and 89"]);
  assert.deepEqual(findOther({ belt_rides: 9 }), ["belt rides 20 and 9"]);
  assert.deepEqual(findOther({ belt_rides: 41 }), ["belt rides 20 and 41"]);
  assert.deepEqual(findOther({ modes: {} }), ["idle squirrels 60 and 0"]);
  assert.deepEqual(findOther({}, 20), ["queued regions 25 and 20"]);
  assert.deepEqual(findOther({ biters: 3 }), ["biters 5 and 3"]);
  assert.deepEqual(findOther({ regions: 8 }), ["regions 9 and 8"]);
  // The last count that is still the same work.
  assert.deepEqual(findOther({ squirrels: 90, belt_rides: 10, modes: { idle: 45 } }, 23), []);
});

test("finds another game in the list of programs", () => {
  assert.ok(hasGame("bash\nfactorio\nps\n"));
  assert.ok(hasGame("bash\n/opt/bin/factorio\n"));
  assert.ok(hasGame('"System","4"\r\n"factorio.exe","812","Console"\r\n'));
  assert.ok(!hasGame("bash\nfactorio <defunct>\nnode\n"));
  assert.ok(!hasGame("bash\nnot-factorio\n"));
});

function createRepo(t: TestContext): { repo: string; write: (file: string, text: string) => void } {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "benchmark-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
  };
  git("init", "--quiet");
  write("src/a.ts", "a");
  write("squirrel_madness/a.lua", "a");
  write(".gitignore", "*.local.*\n");
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "--quiet", "-m", "a");
  return { repo, write };
}

test("names only the commit, when nothing changed that the build reads", (t) => {
  const { repo, write } = createRepo(t);
  write("notes.md", "not a part of the mod");
  write("tooling/x.local.ts", "ignored, and not a part of the mod");
  assert.match(describeSources(repo).name, /^[0-9a-f]{7,}$/);
});

for (const file of [
  "src/a.ts",
  "src/new.ts",
  "src/x.local.ts",
  "squirrel_madness/x.local.lua",
  "tsconfig.base.json",
  "pnpm-lock.yaml",
  "tooling/build-mod.ts",
  "tooling/line-printer.ts",
  "tooling/line-printer.mjs",
]) {
  test(`marks a change to ${file}, and notices a second one`, (t) => {
    const { repo, write } = createRepo(t);
    const clean = describeSources(repo);
    write(file, "first");
    const first = describeSources(repo);
    assert.match(first.name, /^[0-9a-f]{7,} with uncommitted changes$/);
    assert.notEqual(first.code, clean.code);
    write(file, "other");
    assert.notEqual(describeSources(repo).code, first.code);
  });
}

test("fails when the code changes during the build", async (t) => {
  const options = createOptions(t);
  let code = "a";
  const buildMod = (folder: string) => {
    options.buildMod(folder);
    code = "b";
  };
  await assert.rejects(
    main({ ...options, buildMod, describe: () => ({ name: "abc1234", code }) }),
    /changed during the build/,
  );
  assert.equal(options.games.length, 0);
});

test("measures both versions in turn, one game at a time, and looks for other programs around each", async (t) => {
  const options = createOptions(t, { time: (game) => (isToday(game) ? 1.05 : 1) + game.number / 1000 });
  const result = await main({ ...options, rounds: 6 });
  assert.deepEqual(
    options.games.map((game) => (isToday(game) ? "today" : "lua")).join(" "),
    "lua today today lua lua today today lua lua today today lua",
  );
  // The first look is before the build, and the last one after the last game.
  assert.deepEqual(options.events, [
    "look",
    ...Array.from({ length: 12 }, () => ["look", "game"]).flat(),
    "look",
    "check",
  ]);
  assert.equal(result.verdict, "fast enough");
  assert.ok(Math.abs(result.total.middle - 5) < 0.2);
  assert.deepEqual(result.warnings, []);
  assert.ok(options.games.every(({ ticks }) => ticks === 1000));
  const { parent } = await options.prepare();
  assert.ok(!fs.existsSync(parent));
});

test("the output shows times, spread, difference, versions and the result", async (t) => {
  const text = report(
    await main({
      ...createOptions(t, { time: (game) => (isToday(game) ? 1.2 : game.number === 0 ? 0.9 : 1) }),
      rounds: 6,
    }),
  );
  assert.match(text, /1\.000 {2}\(0\.900 to 1\.000\) {2}Lua c6a10cc, mod [0-9a-f]{16}/);
  assert.match(text, /1\.200 {2}\(1\.200 to 1\.200\) {2}today abc1234, mod [0-9a-f]{16}/);
  assert.match(text, /Difference: \+20\.0 %/);
  assert.match(text, /certainty of 96 %, .* from \+20\.0 % to \+33\.3 %\. So the second one is slower/);
  assert.match(text, /TOO SLOW/);
});

test("times that vary too much are no pass", async (t) => {
  const result = await main({
    ...createOptions(t, { time: (game) => (isToday(game) && game.number > 6 ? 1.3 : 1) }),
    rounds: 6,
  });
  assert.equal(result.verdict, "undecided");
  assert.match(report(result), /UNDECIDED, which is no pass/);
});

test("compares the Lua version with itself, and does not build", async (t) => {
  const options = createOptions(t);
  const result = await main({ ...options, same: true, buildMod: () => assert.fail("built") });
  const [first, second] = result.versions;
  assert.equal(first.code, second.code);
  assert.equal(options.games.length, 24);
});

test("adds a delay only to the copy of the second mod", async (t) => {
  const options = createOptions(t, { time: ({ code }) => (code.includes("for i = 1, 5000 do") ? 1.5 : 1) });
  const result = await main({ ...options, same: true, delay: 5000 });
  assert.equal(result.verdict, "too slow");
  assert.match(options.games[1]?.code ?? "", /for i = 1, 5000 do[^]*-- lua$/);
  assert.match(result.versions[1].name, /^Lua c6a10cc with 5000 steps more$/);
});

test("fails when the two versions are the same code", async (t) => {
  const options = createOptions(t);
  const { repo } = await options.prepare();
  const buildMod = (folder: string) => fs.cpSync(path.join(repo, "squirrel_madness"), folder, { recursive: true });
  await assert.rejects(main({ ...options, buildMod }), /expected two different mods/);
  assert.equal(options.games.length, 0);
});

test("allows that today's code ends the belt rides of the save when it loads it", async (t) => {
  const options = createOptions(t, { before: (game) => (isToday(game) ? { belt_rides: 0 } : {}) });
  assert.equal((await main({ ...options, rounds: 6 })).verdict, "fast enough");
});

const BAD_GAMES: [string, Fake, RegExp][] = [
  ["the game loaded other code", { result: { code: "other" } }, /does not belong to this run/],
  ["the games start differently", { before: (g) => (isToday(g) ? { stash_items: 1 } : {}) }, /different contents/],
  ["a version does not repeat its game", { after: ({ number }) => ({ stash_items: number }) }, /played differently/],
  ["the save lacks something", { before: () => ({ carrying: 0 }) }, /does not contain: carried loot/],
  ["the versions had different work", { after: (g) => (isToday(g) ? { regions: 5 } : {}) }, /work.*regions 9 and 5/],
];
for (const [name, fake, message] of BAD_GAMES) {
  test(`fails when ${name}`, async (t) => {
    await assert.rejects(main({ ...createOptions(t, fake), rounds: 6 }), message);
  });
}

test("fails when the mod changes between its games", async (t) => {
  const options = createOptions(t);
  let built = "";
  const buildMod = (folder: string) => options.buildMod((built = folder));
  const run: typeof runIn = async (...args) => {
    await options.run(...args);
    if (options.games.length === 2) fs.writeFileSync(path.join(built, "control.lua"), "-- today, but newer");
  };
  await assert.rejects(main({ ...options, buildMod, run }), /the game loaded [0-9a-f]{16}, not [0-9a-f]{16}/);
});

test("a slow periodic refresh is too slow, also when the time per tick is not", async (t) => {
  const result = await main({ ...createOptions(t, { refresh: (game) => (isToday(game) ? 1.5 : 1) }), rounds: 6 });
  assert.equal(judge(result.total), "fast enough");
  assert.equal(result.verdict, "too slow");
  const text = report(result);
  assert.match(text, /Periodic refresh in ms per call[^]*1\.500 {2}\(1\.500 to 1\.500\) {2}today[^]*\+50\.0 %/);
  assert.match(text, /TOO SLOW/);
});

test("when the times of the refresh vary too much, the time per tick decides, and a warning says so", async (t) => {
  const result = await main({
    ...createOptions(t, { refresh: (game) => (isToday(game) && game.number > 6 ? 1.3 : 1) }),
    rounds: 6,
  });
  assert.equal(result.verdict, "fast enough");
  assert.match(result.warnings.join(), /inside the range of the periodic refresh/);
});

test("warns when the versions played slightly differently", async (t) => {
  const options = createOptions(t, { after: (game) => (isToday(game) ? { stash_items: 91 } : {}) });
  const { warnings, verdict } = await main({ ...options, rounds: 6 });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0] ?? "", /played differently/);
  assert.equal(verdict, "fast enough");
});

const lookBusy = async () => 1.5;

test("on a busy machine, no result is a pass, but too slow stays too slow", async (t) => {
  const { warnings, verdict } = await main({ ...createOptions(t), rounds: 6, look: lookBusy });
  assert.match(warnings.join(), /used 1\.5 processors/);
  assert.equal(verdict, "undecided");
  const slow = createOptions(t, { time: (game) => (isToday(game) ? 2 : 1) });
  assert.equal((await main({ ...slow, rounds: 6, look: lookBusy })).verdict, "too slow");
});

test("stops as soon as another game runs", async (t) => {
  const options = createOptions(t);
  let looks = 0;
  const look = async () => (++looks > 3 ? assert.fail("another Factorio runs") : 0);
  await assert.rejects(main({ ...options, look }), /another Factorio runs/);
  assert.equal(options.games.length, 2);
});

test("fails when the checkout is not the Lua version any more", async (t) => {
  await assert.rejects(
    main({ ...createOptions(t), check: () => assert.fail("another commit"), rounds: 6 }),
    /another commit/,
  );
});

test("creates the save only when there is none", async (t) => {
  const options = createOptions(t);
  await main({ ...options, rounds: 6 });
  assert.equal(fs.readFileSync(options.save, "utf8"), "save");
  const empty = createOptions(t);
  fs.rmSync(empty.save);
  await main({ ...empty, rounds: 6 });
  assert.equal(fs.readFileSync(empty.save, "utf8"), "new");
});

test("refuses wrong options before it starts anything", async (t) => {
  for (const wrong of [
    { rounds: 7 },
    { rounds: 4 },
    { rounds: 102 },
    { rounds: NaN },
    { delay: NaN },
    { delay: -1 },
    { delay: 1.5 },
  ]) {
    const options = createOptions(t);
    await assert.rejects(main({ ...options, ...wrong }), /needs a/);
    assert.deepEqual(options.events, []);
  }
});

const TOOL = path.join(import.meta.dirname, "../benchmark.ts");

test("the command ends with 2 for wrong options", () => {
  for (const args of [["--rounds", "7"], ["--rounds", "x"], ["--delay", "x"], ["--unknown"]]) {
    const { status, stderr } = spawnSync(process.execPath, [TOOL, ...args], { encoding: "utf8" });
    assert.equal(status, 2);
    assert.match(stderr, /^Error: nothing was compared/m);
  }
});

/** A program that runs the command line with another `start`. */
const writeProgram = (start: string) => `
  import { runCommand } from ${JSON.stringify(pathToFileURL(TOOL).href)};
  import { runIn } from ${JSON.stringify(pathToFileURL(path.join(TOOL, "../lua-version.ts")).href)};
  await runCommand([], ${start});`;

test("the exit code tells the result", () => {
  const interval = { middle: 0, low: 0, high: 0, certainty: 1 };
  const versions = [1, 2].map(() => ({ name: "", folder: "", code: "", games: [] }));
  for (const [verdict, code] of [
    ["fast enough", 0],
    ["too slow", 1],
    ["undecided", 2],
  ] as const) {
    const result = JSON.stringify({ versions, total: interval, refresh: interval, verdict, warnings: [] });
    const program = writeProgram(`async () => (${result})`);
    const { status, stdout } = spawnSync(process.execPath, ["--input-type=module", "-e", program], {
      encoding: "utf8",
    });
    assert.equal(status, code);
    assert.match(stdout, /^Result: /m);
  }
});

// Windows has no signals. There, such a program just ends.
test(
  "after a signal, the command ends with 2, and its game ends too",
  { skip: process.platform === "win32" },
  async (t) => {
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
      const folder = fs.mkdtempSync(path.join(os.tmpdir(), "benchmark-"));
      t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
      const game = `require("fs").writeFileSync("started", String(process.pid)); setTimeout(() => {}, 60_000)`;
      const place = JSON.stringify({ parent: folder, repo: folder, data: folder });
      const program = writeProgram(`() => runIn(${place}, process.execPath, "-e", ${JSON.stringify(game)})`);
      const child = spawn(process.execPath, ["--input-type=module", "-e", program], { stdio: "ignore" });
      const ended = new Promise((resolve) => child.on("close", (code, by) => resolve(code ?? by)));
      const started = path.join(folder, "started");
      while (!fs.existsSync(started) || fs.readFileSync(started, "utf8") === "") await setTimeout(20);
      child.kill(signal);
      assert.equal(await ended, 2);
      const isRunning = () => {
        const { stdout } = spawnSync("ps", ["-o", "stat=", "-p", fs.readFileSync(started, "utf8")], {
          encoding: "utf8",
        });
        return /^[^Z\s]/.test(stdout);
      };
      for (let tries = 0; isRunning() && tries < 100; tries++) await setTimeout(20);
      assert.ok(!isRunning());
    }
  },
);

test("the list of the programs contains this one", () => {
  assert.match(listPrograms(), /node/i);
});

test("compares only versions with the same number of games", () => {
  const game = { code: "", mods: {}, ticks: 1, times: [1], refresh: 1, queued: 1, before: CONTENTS, after: CONTENTS };
  const [none, one, two] = [[], [game], [game, game]].map((games) => ({ name: "", folder: "", code: "", games }));
  for (const versions of [
    [none, one],
    [one, none],
    [one, two],
  ] as const) {
    assert.throws(() => compare([versions[0]!, versions[1]!], []), /each version needs the same number of games/);
  }
});

/** Puts programs with these names and outputs in front of the real ones, and hides the .env.local of this machine. */
function replacePrograms(t: TestContext, outputs: Record<string, string>): void {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "benchmark-"));
  for (const [name, output] of Object.entries(outputs)) {
    fs.writeFileSync(path.join(folder, name), `#!/bin/sh\nprintf '%s\\n' '${output}'\n`, { mode: 0o755 });
  }
  const before = { PATH: process.env["PATH"], FACTORIO_PATH: process.env["FACTORIO_PATH"] };
  process.env["PATH"] = `${folder}${path.delimiter}${before.PATH}`;
  process.env["FACTORIO_PATH"] = "factorio";
  const exists = fs.existsSync;
  t.mock.method(fs, "existsSync", (file: string) => !file.endsWith(".env.local") && exists(file));
  t.after(() => {
    Object.assign(process.env, before);
    fs.rmSync(folder, { recursive: true, force: true });
  });
}

const NO_SCRIPTS = { skip: process.platform === "win32" && "Windows cannot start such a script" };

test("with a game of Windows, the programs are those of Windows", NO_SCRIPTS, (t) => {
  replacePrograms(t, { ps: "of Linux", "tasklist.exe": "of Windows" });
  process.env["FACTORIO_PATH"] = "/opt/factorio.exe/factorio";
  assert.equal(listPrograms(), "of Linux\n");
  process.env["FACTORIO_PATH"] = "/mnt/c/factorio.exe";
  assert.equal(listPrograms(), "of Windows\n");
});

test("does not start while another game runs", NO_SCRIPTS, async (t) => {
  replacePrograms(t, { ps: "factorio" });
  const options = createOptions(t);
  await assert.rejects(main({ ...options, look: undefined }), /another Factorio runs on this machine/);
  assert.equal(options.games.length, 0);
});

test("counts the processors that other programs use", NO_SCRIPTS, async (t) => {
  replacePrograms(t, { ps: "bash" });
  // Of three processors, the first is busy the whole time, the second three quarters of it, and the third not at all.
  let [idle, reads] = [0, 0];
  t.mock.method(os, "cpus", () => {
    reads += 1;
    if (reads % 2 === 0) idle += 100;
    return [0, 0.25, 1].map((share) => ({
      model: "",
      speed: 1,
      times: { user: 7 + idle * (1 - share), nice: 0, sys: 0, irq: 0, idle: 5 + idle * share },
    }));
  });
  t.mock.method(globalThis, "setTimeout", (resolve: () => void) => setImmediate(resolve));
  const { warnings, verdict } = await main({ ...createOptions(t), look: undefined, rounds: 6 });
  assert.equal(verdict, "undecided");
  assert.deepEqual(warnings, ["other programs used 1.8 processors between the games, so this cannot be a pass."]);
});

test("a machine that is only a little busy can still give a pass", async (t) => {
  const { warnings, verdict } = await main({ ...createOptions(t), rounds: 6, look: async () => 0.5 });
  assert.deepEqual([warnings, verdict], [[], "fast enough"]);
});

const failToLook = async () => assert.fail("it starts");

test("accepts the smallest and the largest number of rounds", async (t) => {
  for (const rounds of [6, 100]) {
    await assert.rejects(main({ ...createOptions(t), rounds, delay: 1, look: failToLook }), /it starts/);
  }
});

test("a folder that cannot be deleted is only a warning", async (t) => {
  const options = createOptions(t);
  const { parent } = await options.prepare();
  const remove = fs.rmSync;
  t.mock.method(fs, "rmSync", (target: string, how?: fs.RmOptions) => {
    if (target === parent) throw new Error("another program has it open");
    remove(target, how);
  });
  const warn = t.mock.method(console, "warn", () => {});
  assert.equal((await main({ ...options, rounds: 6 })).verdict, "fast enough");
  assert.deepEqual(
    warn.mock.calls.map(({ arguments: [text] }): unknown => text),
    [`Could not delete ${parent}: Error: another program has it open`],
  );
});

test("says that creating the save takes time, but only then", async (t) => {
  const log = t.mock.method(console, "log", () => {});
  const options = createOptions(t);
  await main({ ...options, rounds: 6 });
  assert.equal(log.mock.callCount(), 0);
  fs.rmSync(options.save);
  const { parent, repo } = await options.prepare();
  writeMod(path.join(repo, "squirrel_madness"), "-- lua");
  assert.ok(fs.existsSync(parent));
  await main({ ...options, rounds: 6 });
  assert.match(String(log.mock.calls[0]?.arguments[0]), /no busy save yet/);
});

/** The report about games with these times per tick, in ms. The refresh always takes 2 ms. */
function reportTimes(first: number[], second: number[], verdict: Verdict = "fast enough", warnings: string[] = []) {
  const [one, two] = [first, second].map((times, index) => ({
    name: ["one", "two"][index]!,
    folder: "",
    code: ["c1", "c2"][index]!,
    games: times.map((time) => ({
      code: "",
      mods: {},
      ticks: 2,
      times: [time - 0.5, time + 0.5],
      refresh: 2,
      queued: 1,
      before: CONTENTS,
      after: CONTENTS,
    })),
  }));
  const result = compare([one!, two!], [0]);
  return report({ ...result, verdict, warnings }).split("\n");
}

test("the output names the faster version, and says when none is", () => {
  const rows = reportTimes([1, 1, 1, 1, 1, 1], [0.5, 0.75, 0.75, 0.75, 0.75, 0.9]);
  assert.deepEqual(rows, [
    "Script time in ms per tick, median of 6 games (lowest to highest):",
    "  1.000  (1.000 to 1.000)  one, mod c1",
    "  0.750  (0.500 to 0.900)  two, mod c2",
    "  Difference: -25.0 %, the median of the differences in each round.",
    "  With a certainty of 96 %, the true difference is from -50.0 % to -10.0 %. So the second one is faster.",
    "Periodic refresh in ms per call, median of 6 games (lowest to highest):",
    "  2.000  (2.000 to 2.000)  one, mod c1",
    "  2.000  (2.000 to 2.000)  two, mod c2",
    "  Difference: +0.0 %, the median of the differences in each round.",
    "  With a certainty of 96 %, the true difference is from +0.0 % to +0.0 %. This does not show which one is faster.",
    "Result: at most 10 % slower than Lua.",
  ]);
});

test("the output ends with the warnings and the result", () => {
  const same = [1, 1, 1, 1, 1, 1];
  assert.deepEqual(reportTimes(same, same, "undecided", ["first", "second"]).slice(-4), [
    "Warning: first",
    "Warning: second",
    "Result: UNDECIDED, which is no pass. These times cannot tell whether the limit of 10 % is kept.",
    "End all other programs, and measure longer, for example with --rounds 30.",
  ]);
  assert.equal(
    reportTimes(same, same, "too slow").at(-1),
    "Result: TOO SLOW. A whole range is above the limit of 10 %.",
  );
});

test("the command passes its options on, and shows any error", () => {
  const start = `(options) => { console.log(JSON.stringify(options)); throw "no Error"; }`;
  const run = (...args: string[]) => {
    const program = writeProgram(start).replace("runCommand([]", `runCommand(${JSON.stringify(args)}`);
    return spawnSync(process.execPath, ["--input-type=module", "-e", program], { encoding: "utf8" });
  };
  const all = run("--same", "--delay", "500", "--rounds", "8");
  assert.deepEqual(JSON.parse(all.stdout), { same: true, delay: 500, rounds: 8 });
  assert.deepEqual([all.status, all.stderr], [2, "Error: nothing was compared. no Error\n"]);
  assert.deepEqual(JSON.parse(run().stdout), {});
});

// Creates dist/busy-save-<version>.zip, a save in which the mod has much to do: `pnpm run create:busy-save`.
// The Lua version of the mod plays the game that becomes the save. Then that version and today's build load it and go on playing.
// The save is written only when it contains everything that it should, and when no game had an error.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { build, FOLDERS } from "./build-mod.ts";
import { LUA_COMMIT, prepareCheckout, readEnv, runIn } from "./lua-version.ts";

const ROOT = path.join(import.meta.dirname, "..");
const DRIVER = path.join(import.meta.dirname, "busy-save");
const MOD = "squirrel_madness";
// A save with a player, who has a character. A new map from the command line has no player.
const BASE_SAVE = path.join(ROOT, "node_modules/factorio-test-cli/headless-save.zip");
// Factorio turns on its own mods when the list does not name them.
const UNUSED_MODS = ["elevated-rails", "quality", "recycler", "space-age"];

// A game that never ends must not block the command.
const LIMIT = 5 * 60 * 1000;

export const TICKS = 10_000;
/** How often a game calls the periodic refresh for its own time. */
const REFRESHES = 300;

/** What tooling/busy-save/count.lua counts. */
export interface Contents {
  tick: number;
  players: number;
  squirrels: number;
  lost_squirrels: number;
  modes: Record<string, number>;
  states: Record<string, number>;
  belt_rides: number;
  carrying: number;
  filled_stashes: number;
  stash_items: number;
  stocked_feeders: number;
  empty_feeders: number;
  saplings: number;
  picked_nut_trees: number;
  regions: number;
  incidents: Record<string, number>;
  pending_waves: number;
  launched_waves: number;
  biters: number;
}

export interface Measurement {
  /** The fingerprint of the mod that the game loaded. */
  code: string;
  mods: Record<string, string>;
  ticks: number;
  before: Contents;
  after: Contents;
  /** The script time of the mod in ms per tick, one number for each 1000 ticks. */
  times: number[];
  /** The time of the periodic refresh, the handlers of on_nth_tick, in ms per call. It is also a small part of `times`. */
  refresh: number;
  /** How many regions one refresh put into the queue. */
  queued: number;
}

type Run = typeof runIn;

/** The modes that a squirrel can have, from the code of the mod. */
export function readModes(mod: string): string[] {
  const source = fs.readFileSync(path.join(mod, "scripts/squirrels/record.lua"), "utf8");
  const alias = /^---@alias SquirrelMode (.+)$/m.exec(source)?.[1] ?? "";
  const modes = [...alias.matchAll(/"([^"]+)"/g)].map((match) => match[1] ?? "");
  if (modes.length === 0) throw new Error(`found no modes of squirrels in ${mod}`);
  return modes;
}

/**
 * The names of what the save should contain, but does not. Belt rides are left out, because today's code ends the rides of an
 * older save when it loads it. create.lua makes sure that the save has some.
 */
export function findMissing(contents: Contents, modes: string[]): string[] {
  const kinds = ["death", "rough-handling", "relocation"];
  const wanted: [string, number | undefined][] = [
    ...modes.map((mode): [string, number | undefined] => [`mode ${mode}`, contents.modes[mode]]),
    ...kinds.map((kind): [string, number | undefined] => [`incident ${kind}`, contents.incidents[kind]]),
    ["connected player", contents.players],
    ["carried loot", contents.carrying],
    ["filled stash", contents.filled_stashes],
    ["stocked feeder", contents.stocked_feeders],
    ["empty feeder", contents.empty_feeders],
    ["sapling", contents.saplings],
    ["picked nut tree", contents.picked_nut_trees],
    ["pending wave", contents.pending_waves],
    ["launched wave", contents.launched_waves],
    ["biter", contents.biters],
  ];
  return wanted.filter(([, count]) => !(count !== undefined && count > 0)).map(([name]) => name);
}

/**
 * A text that is different for every other content of the folder. Source maps do not count, because they contain the path from
 * the output to the source, and the game does not read them.
 */
export function fingerprint(folder: string): string {
  const hash = createHash("sha256");
  const files = fs
    .readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.endsWith(".map"))
    .map((entry) => path.relative(folder, path.join(entry.parentPath, entry.name)).replaceAll("\\", "/"));
  for (const file of files.toSorted()) {
    const content = fs.readFileSync(path.join(folder, file));
    hash.update(`${file}\n${content.length}\n`).update(content);
  }
  return hash.digest("hex").slice(0, 16);
}

/**
 * Where the save of the current tools and of the installed Factorio is. The name changes with everything that the save
 * depends on, so that nobody measures an old save.
 */
export function findSave(factorio = readEnv()["FACTORIO_PATH"] ?? "factorio"): string {
  const hash = createHash("sha256").update(LUA_COMMIT);
  hash.update(execFileSync(factorio, ["--version"], { encoding: "utf8" }));
  for (const file of [BASE_SAVE, import.meta.filename, path.join(DRIVER, "create.lua")]) {
    hash.update(fs.readFileSync(file));
  }
  return path.join(ROOT, `dist/busy-save-${hash.digest("hex").slice(0, 8)}.zip`);
}

/** From WSL, the Factorio of Windows can run too, but it knows only the paths of Windows. */
const gamePath = (file: string, factorio: string): string =>
  process.platform === "linux" && factorio.endsWith(".exe")
    ? execFileSync("wslpath", ["-w", file], { encoding: "utf8" }).trim()
    : file;

interface Game {
  folder: string;
  /** The fingerprint of the mod in this folder, without our driver. */
  code: string;
  /** What the drivers wrote. */
  output: string;
  start: (option: string, save: string, ...args: string[]) => Promise<void>;
}

/** Copies the mod and one of our drivers into a new folder. A game there reads and writes no other files. */
function createGame(
  folder: string,
  mod: string,
  driver: string,
  options: Record<string, string | number>,
  run: Run,
): Game {
  const factorio = readEnv()["FACTORIO_PATH"];
  if (factorio === undefined) throw new Error("set FACTORIO_PATH in .env.local");
  // Never an old folder, because its results could look like new ones.
  fs.mkdirSync(folder);
  const copy = path.join(folder, "mods", MOD);
  fs.cpSync(mod, copy, { recursive: true });
  // Of the copy, because a build could change the original at the same time.
  const code = fingerprint(copy);
  fs.cpSync(DRIVER, path.join(copy, "busy-save"), { recursive: true });
  const fields = Object.entries({ ...options, code }).map(([key, value]) => `${key} = ${JSON.stringify(value)}`);
  fs.writeFileSync(path.join(copy, "busy-save/options.lua"), `return {${fields.join(", ")}}\n`);
  const control = path.join(copy, "control.lua");
  const lines = fs.readFileSync(control, "utf8");
  const load = `require("busy-save.${driver}")\n`;
  fs.writeFileSync(control, driver === "measure" ? load + lines : `${lines}\n${load}`);

  const mods = [
    ...["base", MOD].map((name) => ({ name, enabled: true })),
    ...UNUSED_MODS.map((name) => ({ name, enabled: false })),
  ];
  fs.writeFileSync(path.join(folder, "mods/mod-list.json"), JSON.stringify({ mods }));
  const config = path.join(folder, "config.ini");
  fs.writeFileSync(
    config,
    // In English, because the drivers write times in the language of the game.
    `[path]\nread-data=__PATH__executable__/../../data\nwrite-data=${gamePath(folder, factorio)}\n[general]\nlocale=en\n`,
  );
  const common = ["-c", gamePath(config, factorio), "--mod-directory", gamePath(path.join(folder, "mods"), factorio)];
  return {
    folder,
    code,
    output: path.join(folder, "script-output"),
    start: async (option, save, ...args) => {
      if (!fs.existsSync(save)) throw new Error(`${save} does not exist`);
      const files = args.map((arg) => (path.isAbsolute(arg) ? gamePath(arg, factorio) : arg));
      await run(
        { parent: folder, repo: folder, data: folder, limit: LIMIT },
        factorio,
        option,
        gamePath(save, factorio),
        ...files,
        ...common,
      );
    },
  };
}

/** Plays the busy save in a new folder, with the Lua version of the mod, and returns the path to the save. */
export async function playSave(folder: string, mod: string, run: Run = runIn): Promise<string> {
  const game = createGame(folder, mod, "create", {}, run);
  const [base, settings] = [path.join(folder, "base.zip"), path.join(folder, "server.json")];
  fs.copyFileSync(BASE_SAVE, base);
  const visibility = { public: false, lan: false };
  fs.writeFileSync(settings, JSON.stringify({ name: "busy save", description: "", visibility, auto_pause: false }));
  let failure: unknown = new Error("the game ended before it saved");
  try {
    // The headless game saves on command only as a server. Port 0 is any free port, so several can run.
    await game.start("--start-server", base, "--port", "0", "--bind", "127.0.0.1", "--server-settings", settings);
  } catch (error) {
    // The driver always ends the server with an error, but only after it wrote this file.
    failure = error;
  }
  if (!fs.existsSync(path.join(game.output, "saved"))) throw failure;
  const save = path.join(folder, "saves/_autosave-busy.zip");
  if (!fs.existsSync(save)) throw new Error(`the game did not write ${save}`);
  return save;
}

/** The times in ms that the game wrote. */
function readTimes(text: string): number[] {
  return [...text.matchAll(/^Duration: ([\d.]+)ms$/gm)].map((match) => Number(match[1]));
}

/**
 * Plays the save for some thousand ticks with a built mod, in a new folder. It fails when the game has any error, or when the
 * game loaded other code. The player is connected, unlike with the option `--benchmark` of Factorio, where the squirrels sleep.
 */
export async function measure(
  folder: string,
  mod: string,
  save: string,
  { ticks = TICKS, run = runIn }: { ticks?: number; run?: Run } = {},
): Promise<Measurement> {
  if (ticks < 1000 || ticks % 1000 !== 0) throw new Error(`the number of ticks must be a multiple of 1000: ${ticks}`);
  const game = createGame(folder, mod, "measure", { ticks, refreshes: REFRESHES }, run);
  // The game treats a save differently when a mod changed since. This makes every version a changed one, so that all have the
  // same start. A comment in a file for the data stage is enough.
  fs.appendFileSync(path.join(folder, "mods", MOD, "data.lua"), "\n-- measured\n");
  await game.start("--test-save", save);

  const log = fs.readFileSync(path.join(folder, "factorio-current.log"), "utf8");
  const errors = log.split("\n").filter((line) => /^\s*[\d.]+ (Error|Warning) /.test(line));
  if (errors.length > 0) throw new Error(`the game had errors:\n${errors.join("\n")}`);
  const file = path.join(game.output, "result.json");
  if (!fs.existsSync(file)) throw new Error(`the game ended without a result. Its log is in ${folder}`);
  const result: Omit<Measurement, "times" | "refresh"> = JSON.parse(fs.readFileSync(file, "utf8"));
  if (result.code !== game.code || result.ticks !== ticks)
    throw new Error(`the result does not belong to this run: ${file}`);
  const mods = Object.keys(result.mods).toSorted();
  if (!isDeepStrictEqual(mods, ["base", MOD])) throw new Error(`the game loaded other mods: ${mods.join(", ")}`);
  const times = readTimes(fs.readFileSync(path.join(game.output, "times.txt"), "utf8")).map((time) => time / 1000);
  if (times.length !== ticks / 1000) throw new Error(`the game measured ${times.length} times, not ${ticks / 1000}`);
  const [refresh] = readTimes(fs.readFileSync(path.join(game.output, "refresh.txt"), "utf8"));
  // Without work, the time would say nothing.
  if (refresh === undefined || !(result.queued > 0)) throw new Error("the periodic refresh of the mod did nothing");
  return { ...result, times, refresh: refresh / REFRESHES };
}

/** Whether two games started from the same save. Today's code ends the belt rides of an older save when it loads it. */
export const startsLike = (first: Contents, second: Contents): boolean =>
  isDeepStrictEqual({ ...first, belt_rides: 0 }, { ...second, belt_rides: 0 });

/** Throws when the save lacks something, or when the squirrels stop during the measurement. */
export function checkMeasurement({ before, after }: Measurement, modes: string[]): void {
  const missing = findMissing(before, modes);
  if (missing.length > 0) throw new Error(`the save does not contain: ${missing.join(", ")}`);
  if (before.lost_squirrels > 0) throw new Error(`the save has lost ${before.lost_squirrels} squirrels`);
  if (after.players === 0 || after.belt_rides === 0 || after.squirrels < before.squirrels * 0.9) {
    throw new Error(`the squirrels do not stay busy: ${JSON.stringify(after)}`);
  }
}

function buildToday(output: string): void {
  if (build({ ...FOLDERS, output }) !== 0) throw new Error("the build of today's mod failed");
}

/** Creates the save. Tests replace the options. */
export async function main({
  prepare = async () => prepareCheckout("busy-save", { prepare: async () => {} }),
  buildMod = buildToday,
  run = runIn,
  output = findSave(),
} = {}): Promise<{ lua: Measurement; today: Measurement; output: string }> {
  const { parent, repo } = await prepare();
  const [luaMod, todayMod] = [path.join(repo, MOD), path.join(parent, "today", MOD)];
  buildMod(todayMod);
  const save = await playSave(path.join(parent, "create"), luaMod, run);

  // Both games can run at the same time. When one fails, wait for the other game to end.
  const both = [
    measure(path.join(parent, "play-lua"), luaMod, save, { run }),
    measure(path.join(parent, "play-today"), todayMod, save, { run }),
  ] as const;
  await Promise.allSettled(both);
  const [lua, today] = await Promise.all(both);
  const modes = readModes(luaMod);
  checkMeasurement(lua, modes);
  checkMeasurement(today, modes);
  if (!startsLike(lua.before, today.before)) throw new Error("the two versions count different contents");

  // Renaming is one step, so nobody finds half a save.
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const draft = `${output}.${process.pid}.new`;
  try {
    fs.copyFileSync(save, draft);
    fs.renameSync(draft, output);
  } finally {
    fs.rmSync(draft, { force: true });
  }
  try {
    fs.rmSync(parent, { recursive: true, force: true });
  } catch (error) {
    // For example, Windows does not delete a file that another program has open. The save is complete anyway.
    console.warn(`Could not delete ${parent}: ${String(error)}`);
  }
  return { lua, today, output };
}

const show = (times: number[]) => times.map((time) => time.toFixed(2)).join(" ");

/** Creates the save, and prints what it contains or why there is no new one. Returns the exit code. Tests replace the options. */
export async function createAndReport(
  create: typeof main = main,
  { log, warn, error: fail }: Pick<Console, "log" | "warn" | "error"> = console,
): Promise<number> {
  try {
    const { lua, today, output } = await create();
    log(`Contents of the save: ${JSON.stringify(lua.before)}`);
    log(`After ${TICKS} ticks: ${JSON.stringify(lua.after)}`);
    log(`Script time in ms per tick, for each 1000 ticks:`);
    log(`  Lua version   ${show(lua.times)}  (mod ${lua.code})`);
    log(`  today's build ${show(today.times)}  (mod ${today.code})`);
    if (!isDeepStrictEqual(lua.after, today.after)) {
      warn(`Warning: today's build played differently. It ended with: ${JSON.stringify(today.after)}`);
    }
    log(`Wrote ${path.relative(process.cwd(), output)}, ${Math.round(fs.statSync(output).size / 1000)} KB`);
    return 0;
  } catch (error) {
    fail(`Error: the save was not changed. ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) process.exitCode = await createAndReport();

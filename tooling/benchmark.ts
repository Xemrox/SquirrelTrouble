// Compares the script time of today's code with the Lua version on the busy save: `pnpm run benchmark`.
// `--same` compares the Lua version with itself. `--delay <steps>` adds an empty loop to each tick of the second mod.
// `--rounds <number>` measures longer.
// Exit codes: 0 when today's code is fast enough, 1 when it is too slow, 2 when the numbers do not tell, or after an error.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { build, FOLDERS } from "./build-mod.ts";
import {
  checkMeasurement,
  main as createSave,
  findSave,
  fingerprint,
  measure,
  readModes,
  startsLike,
  type Contents,
  type Measurement,
} from "./busy-save.ts";
import { checkCommit, LUA_COMMIT, prepareCheckout, readEnv, runIn, type Checkout } from "./lua-version.ts";

const ROOT = path.join(import.meta.dirname, "..");
const MOD = "squirrel_madness";

/** How much slower than Lua today's code may be, in percent. */
const LIMIT = 10;
/** Each round is one game with each version. docs/typescript.md says why these numbers. */
const ROUNDS = 12;
const MOST_ROUNDS = 100;
const TICKS = 1000;
/** Above this mean number of processors that other programs use, no result is a pass. */
const BUSY = 0.5;

export interface Interval {
  /** The median of the differences, in percent. */
  middle: number;
  low: number;
  high: number;
  /** How likely the true difference is between `low` and `high`, from 0 to 1. */
  certainty: number;
}

export type Verdict = "fast enough" | "too slow" | "undecided";

export function median(values: number[]): number {
  const sorted = values.toSorted((a, b) => a - b);
  const half = sorted.length / 2;
  return ((sorted[Math.ceil(half) - 1] ?? NaN) + (sorted[Math.floor(half)] ?? NaN)) / 2;
}

/**
 * Leaves out as many of the lowest and highest differences as it can, and stays at least 95 % certain. So a few disturbed
 * rounds do no harm. Each difference is below the true median as often as above it, like a coin. This alone gives the
 * certainty, so it does not matter how the noise is distributed.
 */
export function estimate(differences: number[]): Interval {
  const count = differences.length;
  if (count < 6 || !differences.every(Number.isFinite)) throw new Error(`cannot compare ${differences.join(", ")}`);
  const sorted = differences.toSorted((a, b) => a - b);
  // The chance that at most `skip` differences are on one side of the true median.
  let [skip, ways, chance] = [0, 1, 1 / 2 ** count];
  for (;;) {
    ways *= (count - skip) / (skip + 1);
    const next = chance + ways / 2 ** count;
    if (2 * next > 0.05) break;
    [skip, chance] = [skip + 1, next];
  }
  const [low, high] = [sorted[skip] ?? NaN, sorted[count - 1 - skip] ?? NaN];
  return { middle: median(sorted), low, high, certainty: 1 - 2 * chance };
}

export function judge({ low, high }: Interval, limit = LIMIT): Verdict {
  if (high <= limit) return "fast enough";
  return low > limit ? "too slow" : "undecided";
}

/** The counts that decide how much the mod has to do, and by which share they may differ. Small counts vary more. */
const LOAD: [string, number, (game: Pick<Measurement, "after" | "queued">) => number][] = [
  ["squirrels", 0.1, ({ after }) => after.squirrels],
  ["regions", 0.1, ({ after }) => after.regions],
  ["biters", 0.25, ({ after }) => after.biters],
  ["idle squirrels", 0.25, ({ after }) => after.modes["idle"] ?? 0],
  ["belt rides", 0.5, ({ after }) => after.belt_rides],
  ["queued regions", 0.1, ({ queued }) => queued],
];

/** The counts in which two games differ so much that their times cannot be compared. */
export const findOtherLoad = (
  first: Pick<Measurement, "after" | "queued">,
  second: Pick<Measurement, "after" | "queued">,
): string[] =>
  LOAD.map(([name, share, read]) => ({ name, share, counts: [read(first), read(second)] }))
    .filter(({ share, counts }) => Math.max(...counts) - Math.min(...counts) > share * Math.max(...counts))
    .map(({ name, counts }) => `${name} ${counts.join(" and ")}`);

/** The programs that run now, as text. On WSL, the game can be a program of Windows. */
export function listPrograms(): string {
  const windows = process.platform === "win32" || readEnv()["FACTORIO_PATH"]?.endsWith(".exe") === true;
  return windows
    ? execFileSync("tasklist.exe", ["/FO", "CSV", "/NH"], { encoding: "utf8" })
    : execFileSync("ps", ["-A", "-o", "comm="], { encoding: "utf8" });
}

/** Whether a game is in the list. A game that ended can stay there as `<defunct>`. */
export const hasGame = (programs: string): boolean =>
  programs.split("\n").some((line) => /^"?(.*\/)?factorio/i.test(line) && !line.includes("<defunct>"));

const readProcessors = () =>
  os.cpus().map(({ times }) => ({ idle: times.idle, all: Object.values(times).reduce((a, b) => a + b) }));

/** How many processors are busy now. This also works on Windows, where the load average is always 0. */
async function countBusy(): Promise<number> {
  const start = readProcessors();
  await new Promise((resolve) => setTimeout(resolve, 200));
  const shares = readProcessors().map(({ idle, all }, index) => {
    const from = start[index] ?? { idle: 0, all: 0 };
    return 1 - (idle - from.idle) / Math.max(all - from.all, 1);
  });
  return shares.reduce((a, b) => a + b, 0);
}

/** Throws when another game runs, and returns how many processors other programs use. Call it while our own game does not run. */
async function lookAround(): Promise<number> {
  if (hasGame(listPrograms())) throw new Error("another Factorio runs on this machine. End it, and start again");
  return countBusy();
}

function buildToday(output: string): void {
  if (build({ ...FOLDERS, output }) !== 0) throw new Error("the build of today's mod failed");
}

/** What the build copies or compiles. It does not know which files Git ignores. */
const CODE = ["src", MOD];
/** Everything else that changes the built mod. */
const BUILD = [
  "tsconfig.base.json",
  "pnpm-lock.yaml",
  ...["build-mod.ts", "line-printer.mjs", "line-printer.ts"].map((file) => `tooling/${file}`),
];

export interface Sources {
  /** The commit, with a marker when files changed since. */
  name: string;
  /** Is different after every change. */
  code: string;
}

export function describeSources(repo = ROOT): Sources {
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  const changes =
    git("status", "--porcelain", "--ignored", "--", ...CODE) + git("status", "--porcelain", "--", ...BUILD);
  const files = BUILD.map((file) => path.join(repo, file)).filter((file) => fs.existsSync(file));
  const code = [
    ...CODE.map((folder) => fingerprint(path.join(repo, folder))),
    ...files.map((file) => fs.readFileSync(file, "utf8")),
  ];
  const commit = git("rev-parse", "--short", "HEAD");
  return { name: commit + (changes === "" ? "" : " with uncommitted changes"), code: JSON.stringify(code) };
}

interface Version {
  /** What the version is, for the output. */
  name: string;
  folder: string;
  code: string;
  games: Measurement[];
}

const createVersion = (name: string, folder: string): Version => ({
  name,
  folder,
  code: fingerprint(folder),
  games: [],
});

export interface Comparison {
  versions: [Version, Version];
  /** The difference in the script time per tick. */
  total: Interval;
  /** The difference in the time of one periodic refresh. */
  refresh: Interval;
  verdict: Verdict;
  warnings: string[];
}

/** The script time in ms per tick of a whole game. */
const readTotal = ({ times }: Measurement): number => times.reduce((a, b) => a + b, 0) / times.length;
const readRefresh = ({ refresh }: Measurement): number => refresh;

/** Compares the two games of each round, because the machine was the most similar then. */
export function compare(versions: [Version, Version], busy: number[]): Comparison {
  const [first, second] = versions;
  const [one, two] = [first.games[0], second.games[0]];
  if (one === undefined || two === undefined || first.games.length !== second.games.length) {
    throw new Error("each version needs the same number of games");
  }
  const other = findOtherLoad(one, two);
  if (other.length > 0) throw new Error(`the versions had different work, so no comparison: ${other.join(", ")}`);
  const estimateFrom = (read: (game: Measurement) => number): Interval => {
    const base = first.games.map(read);
    return estimate(second.games.map((game, round) => (read(game) / (base[round] ?? NaN) - 1) * 100));
  };
  const [total, refresh] = [estimateFrom(readTotal), estimateFrom(readRefresh)];
  const warnings: string[] = [];
  if (!isDeepStrictEqual(one.after, two.after)) {
    warnings.push(
      `the versions played differently. They ended with:\n  ${JSON.stringify(one.after)}\n  ${JSON.stringify(two.after)}`,
    );
  }
  if (judge(refresh) === "undecided") {
    warnings.push(
      `the limit of ${LIMIT} % is inside the range of the periodic refresh. Only the time per tick decided. Measure longer.`,
    );
  }
  let verdict: Verdict = judge(refresh) === "too slow" ? "too slow" : judge(total);
  const mean = busy.reduce((a, b) => a + b, 0) / busy.length;
  if (mean > BUSY) {
    warnings.push(`other programs used ${mean.toFixed(1)} processors between the games, so this cannot be a pass.`);
    if (verdict === "fast enough") verdict = "undecided";
  }
  return { versions, total, refresh, verdict, warnings };
}

export interface Options {
  /** Compares the Lua version with itself. */
  same?: boolean;
  /** How many steps the empty loop has, which the second mod runs in each tick. */
  delay?: number;
  rounds?: number;
}

/** Runs before the code of the mod, so that the mod registers its handler of on_tick with a loop in front. */
const DELAY = `
local register = script.on_event
script.on_event = function(events, handler, filters)
  if events ~= defines.events.on_tick then
    return register(events, handler, filters)
  end
  register(events, function(event)
    local x = 0
    for i = 1, STEPS do
      x = x + i
    end
    handler(event)
  end)
end
`;

function checkOptions(delay: number, rounds: number): void {
  if (!Number.isInteger(delay) || delay < 0) throw new Error("--delay needs a whole number of steps");
  // An even number, so that each version is the first one equally often.
  if (!Number.isInteger(rounds) || rounds < 6 || rounds > MOST_ROUNDS || rounds % 2 !== 0) {
    throw new Error(`--rounds needs an even number from 6 to ${MOST_ROUNDS}`);
  }
}

interface SecondOptions {
  same: boolean;
  delay: number;
  buildMod: (output: string) => void;
  describe: () => Sources;
}

/** Creates the mod in the folder that the Lua version is compared with: the mod of today, or the Lua version again. */
function createSecond(lua: Version, folder: string, { same, delay, buildMod, describe }: SecondOptions): Version {
  let { name } = lua;
  if (same) {
    fs.cpSync(lua.folder, folder, { recursive: true });
  } else {
    const sources = describe();
    buildMod(folder);
    if (!isDeepStrictEqual(describe(), sources)) throw new Error("the code changed during the build. Start again");
    name = `today ${sources.name}`;
  }
  if (delay > 0) {
    const control = path.join(folder, "control.lua");
    fs.writeFileSync(control, DELAY.replace("STEPS", String(delay)) + fs.readFileSync(control, "utf8"));
  }
  const second = createVersion(delay > 0 ? `${name} with ${delay} steps more` : name, folder);
  const equal = same && delay === 0;
  if ((lua.code === second.code) !== equal) {
    throw new Error(`expected ${equal ? "the same mod twice" : "two different mods"}: ${lua.code}, ${second.code}`);
  }
  return second;
}

interface RoundOptions {
  rounds: number;
  look: () => Promise<number>;
  /** The folder for each game. */
  place: string;
  save: string;
  run: typeof runIn;
}

/** Plays the games of both versions in turns. Returns how busy the machine was before each game. */
async function playRounds(
  [lua, second]: [Version, Version],
  { rounds, look, place, save, run }: RoundOptions,
): Promise<number[]> {
  const modes = readModes(lua.folder);
  const busy: number[] = [];
  let start: Contents | undefined;
  for (let round = 0; round < rounds; round++) {
    // Each second round starts with the other version. So a machine that slowly changes its speed favors none of them.
    for (const version of round % 2 === 0 ? [lua, second] : [second, lua]) {
      busy.push(await look());
      const game = await measure(place, version.folder, save, { ticks: TICKS, run });
      if (game.code !== version.code) throw new Error(`the game loaded ${game.code}, not ${version.code}`);
      checkMeasurement(game, modes);
      start ??= game.before;
      if (!startsLike(game.before, start)) throw new Error("the games started with different contents");
      // The game is deterministic. So this finds a mistake of ours, and never noise.
      if (!isDeepStrictEqual(game.after, (version.games[0] ?? game).after)) {
        throw new Error(`two games with the same mod played differently: ${version.name}`);
      }
      version.games.push(game);
      fs.rmSync(place, { recursive: true, force: true });
    }
  }
  return busy;
}

/** Runs one game after the other. Tests replace all options except the first three. */
export async function main({
  same = false,
  delay = 0,
  rounds = ROUNDS,
  prepare = async () => prepareCheckout("benchmark", { prepare: async () => {} }),
  check = checkCommit,
  buildMod = buildToday,
  describe = describeSources,
  look = lookAround,
  save: givenSave,
  create = async (): Promise<unknown> => createSave(),
  run = runIn,
}: Options & {
  prepare?: () => Promise<Checkout>;
  check?: (checkout: Checkout) => void;
  buildMod?: (output: string) => void;
  describe?: () => Sources;
  look?: () => Promise<number>;
  save?: string;
  create?: () => Promise<unknown>;
  run?: typeof runIn;
} = {}): Promise<Comparison> {
  checkOptions(delay, rounds);
  await look();
  const save = givenSave ?? findSave();
  if (!fs.existsSync(save)) {
    console.log("There is no busy save yet. Creating it takes up to a minute more.");
    await create();
  }

  const checkout = await prepare();
  const lua = createVersion(`Lua ${LUA_COMMIT.slice(0, 7)}`, path.join(checkout.repo, MOD));
  const second = createSecond(lua, path.join(checkout.parent, "second", MOD), { same, delay, buildMod, describe });
  const place = path.join(checkout.parent, "game");
  const busy = await playRounds([lua, second], { rounds, look, place, save, run });
  busy.push(await look());
  check(checkout);
  const result = compare([lua, second], busy);
  try {
    fs.rmSync(checkout.parent, { recursive: true, force: true });
  } catch (error) {
    // For example, Windows does not delete a file that another program has open. A later run deletes it.
    console.warn(`Could not delete ${checkout.parent}: ${String(error)}`);
  }
  return result;
}

const percent = (value: number) => `${value < 0 ? "" : "+"}${value.toFixed(1)} %`;

const ENDS: Record<Verdict, string> = {
  "fast enough": `Result: at most ${LIMIT} % slower than Lua.`,
  "too slow": `Result: TOO SLOW. A whole range is above the limit of ${LIMIT} %.`,
  undecided:
    `Result: UNDECIDED, which is no pass. These times cannot tell whether the limit of ${LIMIT} % is kept.\n` +
    `End all other programs, and measure longer, for example with --rounds 30.`,
};

function describeTimes(
  title: string,
  versions: [Version, Version],
  read: (game: Measurement) => number,
  { middle, low, high, certainty }: Interval,
): string[] {
  const rows = versions.map(({ name, code, games }) => {
    const times = games.map(read);
    const spread = `${Math.min(...times).toFixed(3)} to ${Math.max(...times).toFixed(3)}`;
    return `  ${median(times).toFixed(3)}  (${spread})  ${name}, mod ${code}`;
  });
  const clear = low > 0 ? "slower" : high < 0 ? "faster" : undefined;
  return [
    `${title}, median of ${versions[0].games.length} games (lowest to highest):`,
    ...rows,
    `  Difference: ${percent(middle)}, the median of the differences in each round.`,
    `  With a certainty of ${Math.floor(certainty * 100)} %, the true difference is from ${percent(low)} to ${percent(high)}.` +
      ` ${clear === undefined ? "This does not show which one is faster." : `So the second one is ${clear}.`}`,
  ];
}

export function report({ versions, total, refresh, verdict, warnings }: Comparison): string {
  return [
    ...describeTimes("Script time in ms per tick", versions, readTotal, total),
    ...describeTimes("Periodic refresh in ms per call", versions, readRefresh, refresh),
    ...warnings.map((warning) => `Warning: ${warning}`),
    ENDS[verdict],
  ].join("\n");
}

const EXIT_CODES: Record<Verdict, number> = { "fast enough": 0, "too slow": 1, undecided: 2 };

/** The command line. It sets the exit code of this program. Tests replace `start`. */
export async function runCommand(
  args: string[],
  start: (options: Options) => Promise<Comparison> = main,
): Promise<void> {
  // Before runIn() registers its own, which end with 1. But 1 means too slow. The game ends in both cases.
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => process.exit(2));
  try {
    const { values } = parseArgs({
      args,
      options: { same: { type: "boolean" }, delay: { type: "string" }, rounds: { type: "string" } },
    });
    const result = await start({
      same: values.same,
      delay: values.delay === undefined ? undefined : Number(values.delay),
      rounds: values.rounds === undefined ? undefined : Number(values.rounds),
    });
    console.log(report(result));
    process.exitCode = EXIT_CODES[result.verdict];
  } catch (error) {
    console.error(`Error: nothing was compared. ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  }
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) await runCommand(process.argv.slice(2));

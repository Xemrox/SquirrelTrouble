// Builds the mod, and runs FactorioTest with it on every system: `node scripts/test-factorio.js run [options] [filter...]`.
// Other scripts build through buildMod(), start a run through run(), and find its files in DATA.
// test-mutation.sh starts FactorioTest itself, and judges the end of the game with checkGameEndedWell().
const { execFileSync, spawn: spawnBeside, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { parseEnv } = require("node:util");
const { findLateRequires, printFindings, readMod } = require("./check-lua-rules.js");

const ROOT = path.join(__dirname, "..");
const DATA = path.join(ROOT, require("../factorio-test.json").dataDirectory);
const CLI = "node_modules/factorio-test-cli/cli.js";
const BUILD = ["tooling/build-mod.ts", "--tests"];
const BUILT_MOD = "./dist/squirrel_madness";
const WINDOWS_NODE = "/mnt/c/Program Files/nodejs";

// The system variables and .env.local. The file wins, so that a checkout can use its own Factorio.
function readEnv(file = path.join(ROOT, ".env.local")) {
  return { ...process.env, ...(fs.existsSync(file) ? parseEnv(fs.readFileSync(file, "utf8")) : {}) };
}

const currentSystem = () => ({ platform: process.platform, release: os.release() });
const isWsl = ({ platform, release }) => platform === "linux" && /microsoft/i.test(release);
const toWindowsPath = (file) => execFileSync("wslpath", ["-w", file], { encoding: "utf8" }).trim();

// Returns the Node that builds and that runs FactorioTest, and its variables.
// In WSL, the Factorio of Windows needs the Node of Windows. It also builds, because the Node of WSL does not see when a program of Windows saves a file.
function chooseNode({ env = readEnv(), system = currentSystem() }) {
  if (!isWsl(system) || !env.FACTORIO_PATH?.endsWith(".exe")) return { node: process.execPath, env };
  // The PATH does not always contain it.
  const PATH = env.PATH.includes(WINDOWS_NODE) ? env.PATH : `${env.PATH}:${WINDOWS_NODE}`;
  return { node: "node.exe", env: { ...env, PATH } };
}

// FACTORIO_PLAYER_DATA names a player-data.json with a Factorio login. factorio-test-cli finds it only in this folder.
function linkPlayerData(source, home = os.homedir(), symlink = fs.symlinkSync) {
  if (!fs.existsSync(source)) throw new Error(`FACTORIO_PLAYER_DATA does not exist: ${source}`);
  const link = path.join(home, ".factorio/player-data.json");
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.rmSync(link, { force: true });
  symlink(source, link);
}

// Factorio ignores prototype fields that it does not know, for example misspelled
// ones. factorio-test.json makes it list them in its log; any entry fails the run.
function checkUnusedPrototypeFields(logFile) {
  const log = fs.readFileSync(logFile, "utf8");
  if (!log.includes("Finished checking unused prototype data")) {
    console.error(`Error: no check for unused prototype fields in ${logFile}`);
    return 1;
  }
  const unused = log.match(/Value ROOT.* was not used\./g);
  if (unused) {
    console.log(unused.join("\n"));
    console.error("Error: Factorio does not use the prototype fields above");
    return 1;
  }
  return 0;
}

// When the game stops after the tests, FactorioTest already has the results and calls the run a success.
function checkGameEndedWell(logFile) {
  const log = fs.readFileSync(logFile, "utf8");
  // Only an entry of Factorio itself, not one that a mod wrote with log(). The stack trace shows that the error comes from Lua code.
  const error = log.split(/^(?= *\d+\.\d{3} )/m)
    .find((entry) => /^ *\d+\.\d{3} Error /.test(entry) && entry.includes("stack traceback:"));
  // Without a window, Factorio writes that the run passed. This is missing after a crash too. A game with a window does not write it.
  // A log without the arguments of the game is not complete, so it does not show a window either.
  const hasWindow = log.includes(" Program arguments: ") && !/ "--test-(save|scenario)" /.test(log);
  if (hasWindow ? !error : /^ *\d+\.\d{3} Info .*: Test passed at tick /m.test(log)) return 0;
  if (error) console.log(error.trim());
  console.error(error
    ? "Error: the error above stopped the game, although the tests ended. For its TypeScript lines, run `pnpm run translate-error`"
    : `Error: the game crashed or was stopped after the tests, see ${logFile}`);
  return 1;
}

// FactorioTest calls a run in which no test ran a success, for example with a typing mistake in the filter.
// Without an output file, or after the watch mode, there are no new results to check.
function checkSomeTestPassed(results, modifiedBefore) {
  if (modifiedAt(results) === modifiedBefore) return 0;
  if (JSON.parse(fs.readFileSync(results, "utf8")).summary.passed > 0) return 0;
  console.error("Error: no test passed. Does the filter match the name of a test? It is a Lua pattern, so write `.` for a space.");
  return 1;
}

const modifiedAt = (file) => fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs;

// Returns the exit code. The tests replace the options, which stand for the system and for everything outside of this script.
function run([subcommand, ...options], {
  sources = readMod(), env: givenEnv, system = currentSystem(), data = DATA,
  spawn = spawnSync, convertPath = toWindowsPath, linkLogin = linkPlayerData,
} = {}) {
  // Temporary code often starts without a lint run, so the check for this crash runs here too.
  const lateRequires = findLateRequires(sources);
  if (lateRequires.length > 0) {
    printFindings(lateRequires);
    console.error("Error: Factorio was not started, because the require above would crash it");
    return 1;
  }

  const { node, env } = chooseNode({ env: givenEnv, system });
  const leavesWsl = node === "node.exe";
  if (!leavesWsl && system.platform !== "win32" && env.FACTORIO_PLAYER_DATA) linkLogin(env.FACTORIO_PLAYER_DATA);

  // Without a path, factorio-test-cli searches for Factorio.
  const factorio = leavesWsl ? convertPath(env.FACTORIO_PATH) : env.FACTORIO_PATH;
  // The path comes first, because an option such as --factorio-args takes all values after it.
  // Not through npx or pnpm: after `pnpm install` on Windows, its launchers start the Node of Windows in WSL.
  const args = [CLI, subcommand, ...(factorio ? ["--factorio-path", factorio] : []), ...options];

  const results = path.join(data, "test-results.json");
  const modifiedBefore = modifiedAt(results);
  const { status, error } = spawn(node, args, { cwd: ROOT, env, stdio: "inherit" });
  if (error) throw error;
  if (status !== 0) return status ?? 1;
  const log = path.join(data, "factorio-current.log");
  return checkSomeTestPassed(results, modifiedBefore) || checkGameEndedWell(log) || checkUnusedPrototypeFields(log);
}

const isWatch = (arg) => /^(--watch|-\w*w\w*)$/.test(arg);

// Builds the mod in BUILT_MOD. `args` are more options for the build. Returns the exit code.
function buildMod({ args = [], spawn = spawnSync, ...others } = {}) {
  const { node, env } = chooseNode(others);
  const { status, error } = spawn(node, [...BUILD, ...args], { cwd: ROOT, env, stdio: "inherit" });
  if (error) throw error;
  if (status === 0) return 0;
  console.error("Error: no test started, because the build of the mod failed");
  return status ?? 1;
}

// Builds after each change, until this script ends. When something kills this script, the pipe closes, and that stops the builder.
function startBuilder(start, others) {
  const { node, env } = chooseNode(others);
  return start(node, [...BUILD, "--watch", "--stop-with-parent"], { cwd: ROOT, env, stdio: ["pipe", "inherit", "inherit"] });
}

// Builds the mod before the run, and in watch mode also after each change. Returns the exit code.
function main([subcommand, ...options], { start = spawnBeside, ...others } = {}) {
  const status = buildMod(others);
  if (status !== 0) return status;

  const builder = options.some(isWatch) ? startBuilder(start, others) : undefined;
  try {
    // The path comes first, so that another --mod-path wins.
    return run([subcommand, "--mod-path", BUILT_MOD, ...options], others);
  } finally {
    builder?.kill();
  }
}

module.exports = { BUILT_MOD, DATA, buildMod, checkGameEndedWell, linkPlayerData, main, readEnv, run };

if (require.main === module) process.exitCode = main(process.argv.slice(2));

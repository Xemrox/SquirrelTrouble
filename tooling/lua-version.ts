// Prepares the Lua version of the mod in a folder of its own, so that other tools can measure it.
// Each checkout has its own parent folder, because the tests write to `../.factorio-test`. So checkouts can run at the same time.
// Every checkout is new. So a run that was stopped cannot leave wrong files for the next one.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import { findData } from "./check-test-names.ts";

const ROOT = path.join(import.meta.dirname, "..");
const DAY = 24 * 60 * 60 * 1000;

/** The last commit in which all utility modules were Lua. Its tag is `lua-final`. */
export const LUA_COMMIT = "c6a10cc1110b9830fc2865ec2f969d5572b3c061";

export interface Checkout {
  /** Contains only this checkout and what it writes. Delete it when you are done. */
  parent: string;
  repo: string;
  /** The folder of FactorioTest, with its mod in `mods/`. */
  data: string;
  /** How long one command may take, in ms. */
  limit?: number;
}

const git = (repo: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** The variables of the system and of .env.local, as in tooling/test-factorio.ts. They contain the path to Factorio. */
export function readEnv(file = path.join(ROOT, ".env.local")): NodeJS.ProcessEnv {
  const own = fs.existsSync(file) ? parseEnv(fs.readFileSync(file, "utf8")) : {};
  const env = { ...process.env, ...own };
  const factorio = env["FACTORIO_PATH"];
  // A relative path starts at our checkout, not at the one in which the command runs. A name alone is searched in the PATH.
  if (factorio !== undefined && /[\\/]/.test(factorio)) env["FACTORIO_PATH"] = path.resolve(ROOT, factorio);
  // The checkout already has the FactorioTest mod. So it needs no login, which two runs would link at the same time.
  return { ...env, CI: "1", FACTORIO_PLAYER_DATA: undefined };
}

const running = new Set<ChildProcess>();

/** Ends a command together with everything that it started, such as the game. Windows ends only the command itself. */
function stop(child: ChildProcess): void {
  try {
    if (process.platform === "win32" || child.pid === undefined) child.kill();
    else process.kill(-child.pid, "SIGKILL");
  } catch {
    // It ended in the meantime.
  }
}

/** Without this, a game would go on running after someone stopped this program. */
function stopCommandsAtExit(): void {
  if (process.listeners("exit").includes(stopAll)) return;
  process.on("exit", stopAll);
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => process.exit(1));
}

const stopAll = () => running.forEach(stop);

/** Runs a command in the checkout. Its output goes to a file, and a failure throws the end of it. */
export async function runIn(
  { parent, repo, limit = 15 * 60 * 1000 }: Checkout,
  command: string,
  ...args: string[]
): Promise<void> {
  const log = path.join(parent, "output.log");
  const output = fs.openSync(log, "a");
  stopCommandsAtExit();
  let timer: NodeJS.Timeout | undefined;
  try {
    const status = await new Promise((resolve, reject) => {
      // On Windows, pnpm is a script, which only a shell can start.
      const shell = process.platform === "win32" && command === "pnpm";
      // In a process group of its own, so that stop() reaches everything that the command starts.
      const detached = process.platform !== "win32";
      const child = spawn(command, args, {
        cwd: repo,
        env: readEnv(),
        stdio: ["ignore", output, output],
        shell,
        detached,
      });
      running.add(child);
      timer = setTimeout(() => {
        reject(new Error(`${command} did not end within ${limit / 1000} s. All output is in ${log}`));
        stop(child);
      }, limit);
      child
        .on("error", reject)
        .on("close", (code, signal) => resolve(code ?? signal))
        .on("close", () => running.delete(child));
    });
    if (status === 0) return;
    const end = fs.readFileSync(log, "utf8").trimEnd().split("\n").slice(-30).join("\n");
    throw new Error(`${[command, ...args].join(" ")} failed with ${String(status)}. All output is in ${log}\n${end}`);
  } finally {
    clearTimeout(timer);
    fs.closeSync(output);
  }
}

/** Throws when the checkout has another commit, or changed files. */
export function checkCommit({ repo }: Checkout, commit = LUA_COMMIT): void {
  const head = git(repo, "rev-parse", "HEAD");
  if (head !== commit) throw new Error(`${repo} is at ${head}, not at ${commit}`);
  const changes = git(repo, "status", "--porcelain");
  if (changes !== "") throw new Error(`${repo} has changed files:\n${changes}`);
}

/** Deletes the checkouts of runs that failed or were stopped long ago. */
function removeOld(folder: string): void {
  for (const name of fs.readdirSync(folder)) {
    const entry = path.join(folder, name);
    const created = fs.statSync(entry, { throwIfNoEntry: false })?.mtimeMs ?? Infinity;
    if (created < Date.now() - DAY) fs.rmSync(entry, { recursive: true, force: true });
  }
}

const install = (checkout: Checkout) => runIn(checkout, "pnpm", "install", "--frozen-lockfile", "--prefer-offline");

/** Tests replace the options. */
export async function prepareCheckout(
  name: string,
  { commit = LUA_COMMIT, source = ROOT, folder = path.join(ROOT, "../.lua-version"), prepare = install } = {},
): Promise<Checkout> {
  fs.mkdirSync(folder, { recursive: true });
  removeOld(folder);
  const parent = fs.mkdtempSync(path.join(folder, `${name}-`));
  const repo = path.join(parent, "SquirrelTrouble");
  fs.mkdirSync(repo);

  git(repo, "init", "--quiet");
  git(repo, "fetch", "--quiet", "--depth=1", findSource(source, commit), commit);
  git(repo, "-c", "advice.detachedHead=false", "checkout", "--quiet", commit);

  const checkout = { parent, repo, data: findData(repo) };
  const mods = path.join(checkout.data, "mods");
  fs.mkdirSync(mods, { recursive: true });
  const zips = path.join(repo, "tools/factorio-test");
  for (const zip of fs.readdirSync(zips).filter((file) => file.endsWith(".zip"))) {
    fs.copyFileSync(path.join(zips, zip), path.join(mods, zip));
  }
  await prepare(checkout);
  checkCommit(checkout, commit);
  return checkout;
}

/** A shallow clone does not contain the commit, so it comes from GitHub then. */
function findSource(source: string, commit: string): string {
  try {
    git(source, "cat-file", "-e", `${commit}^{commit}`);
    return source;
  } catch {
    return git(source, "remote", "get-url", "origin");
  }
}

// Installs the headless Factorio for Linux: `node tooling/install-factorio.ts <target dir>`.
// The program is then <target dir>/factorio/bin/x64/factorio. A second run downloads nothing.
//
// It runs before `pnpm install`, so it uses no package, and imports only files that use none.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { isStarted } from "./is-started.ts";
import { runChild, runStoppable } from "./stoppable.ts";

const VERSION_FILE = path.join(import.meta.dirname, "../tools/factorio-version.sh");
const PROGRAM = "bin/x64/factorio";
// Its text names the installed version. The folder gets it before its final name, so an installation that has it is complete.
const MARKER = ".installed-by-squirrel-madness";
const USAGE = "Usage: node tooling/install-factorio.ts <target dir>";

interface Release {
  version: string;
  sha256: string;
}

/** The tests replace them. */
export interface Options {
  platform?: NodeJS.Platform;
  versionFile?: string;
  spawn?: typeof runChild;
  /** Stops the download or the unpacking. */
  signal?: AbortSignal | undefined;
  out?: Pick<Console, "log" | "error">;
}

/** The file is the only place with the version. */
function readRelease(file: string): Release {
  const text = fs.readFileSync(file, "utf8");
  const version = /^FACTORIO_VERSION=(\d+\.\d+\.\d+)$/m.exec(text)?.[1];
  const sha256 = /^FACTORIO_SHA256=([0-9a-f]{64})$/m.exec(text)?.[1];
  if (!version || !sha256) throw new Error(`no version and checksum of Factorio in ${file}`);
  return { version, sha256 };
}

const markerOf = ({ version, sha256 }: Release) => `${version} ${sha256}\n`;

/** Returns whether this version is installed. It throws when the folder is not from this script, because it can hold saves or mods. */
function isInstalled(folder: string, release: Release): boolean {
  if (!fs.lstatSync(folder, { throwIfNoEntry: false })) return false;
  const marker = path.join(folder, MARKER);
  if (!fs.existsSync(marker))
    throw new Error(`${folder} exists, but this script did not install it. Move it away, or choose another folder`);
  return fs.readFileSync(marker, "utf8") === markerOf(release) && fs.existsSync(path.join(folder, PROGRAM));
}

async function hashFile(file: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(fs.createReadStream(file), hash);
  return hash.digest("hex");
}

/** Downloads, checks and unpacks Factorio in the folder `work`. Returns the folder of the complete installation. */
async function prepare(work: string, release: Release, { spawn = runChild, signal }: Options): Promise<string> {
  const archive = path.join(work, "factorio.tar.xz");
  const url = `https://factorio.com/get-download/${release.version}/headless/linux64`;
  // Not with fetch(), because it ignores HTTPS_PROXY.
  const download = await spawn("curl", ["-sSfL", "--retry", "3", "-o", archive, url], { stdio: "inherit" }, signal);
  if (download.status !== 0) throw new Error(`the download of ${url} failed`);
  const sha256 = await hashFile(archive);
  if (sha256 !== release.sha256)
    throw new Error(`the download has the SHA-256 ${sha256}, but ${release.sha256} is expected. It was deleted`);

  const unpacked = await spawn("tar", ["-xJf", archive, "-C", work], { stdio: "inherit" }, signal);
  if (unpacked.status !== 0) throw new Error("tar could not unpack the download. It needs the program xz");
  const folder = path.join(work, "factorio");
  if (!fs.existsSync(path.join(folder, PROGRAM))) throw new Error(`the download contains no factorio/${PROGRAM}`);
  fs.writeFileSync(path.join(folder, MARKER), markerOf(release));
  return folder;
}

async function install(target: string, options: Options): Promise<void> {
  const { versionFile = VERSION_FILE, spawn = runChild, signal, out = console } = options;
  const release = readRelease(versionFile);
  const folder = path.join(target, "factorio");
  const program = path.join(folder, PROGRAM);
  if (isInstalled(folder, release)) {
    out.log(`Factorio ${release.version} is already installed: ${program}`);
    return;
  }
  for (const tool of ["curl", "tar"]) {
    const { error } = await spawn(tool, ["--version"], { stdio: "ignore" }, signal);
    if (error) throw new Error(`cannot start ${tool}. Install it first`, { cause: error });
  }

  fs.mkdirSync(target, { recursive: true });
  // In the target, because only a folder on the same disk can get its final name in one step.
  const work = fs.mkdtempSync(path.join(target, ".factorio-install-"));
  try {
    out.log(`Downloading Factorio ${release.version}`);
    const complete = await prepare(work, release, options);
    // After a stop, tar can have ended well anyway.
    signal?.throwIfAborted();
    if (fs.existsSync(folder)) {
      // The game writes its saves and mods into its own folder, so nothing deletes the old version.
      const old = fs.mkdtempSync(path.join(target, "factorio-old-"));
      // Windows cannot rename a folder to one that exists, not even to an empty one.
      fs.rmdirSync(old);
      fs.renameSync(folder, old);
      out.log(`Moved the old installation to ${old}`);
    }
    fs.renameSync(complete, folder);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
  out.log(`Installed Factorio ${release.version}: ${program}`);
}

/** Returns the exit code. */
export async function main(args: readonly string[], options: Options = {}): Promise<number> {
  const { platform = process.platform, signal, out = console } = options;
  const [target] = args;
  if (!target || args.length > 1 || target.startsWith("-")) {
    out.error(USAGE);
    return 1;
  }
  if (platform !== "linux") {
    out.error("Error: this script installs Factorio for Linux, so it runs only on Linux and in WSL");
    return 1;
  }
  try {
    await install(path.resolve(target), options);
    return 0;
  } catch (error) {
    // After a stop, the last line says so.
    if (!signal?.aborted) out.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

if (isStarted(import.meta)) {
  void runStoppable((signal) => main(process.argv.slice(2), { signal }), "Factorio: stopped, not installed");
}

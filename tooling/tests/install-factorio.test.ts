import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { main, type Options } from "../install-factorio.ts";

const ROOT = path.join(import.meta.dirname, "../..");
const PROGRAM = "factorio/bin/x64/factorio";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

function write(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

interface StandIn extends Pick<Options, "platform" | "signal"> {
  /** The version that the repository names. Its download holds the text `game <version>`. */
  version?: string;
  /** The checksum that the repository names, instead of the one of this version. */
  checksum?: string;
  /** What curl downloads instead. */
  download?: string;
  curlStatus?: number;
  tarStatus?: number;
  /** What tar writes into its folder. */
  unpacked?: string;
  /** This program does not exist. */
  missing?: string;
  duringTar?: () => void;
}

/** Stands in for the network and for tar. Returns a function that installs into the same target each time. */
function setUp(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "install-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const target = path.join(root, "new/games");
  const read = (file: string) => fs.readFileSync(path.join(target, file), "utf8");

  async function install(standIn: StandIn = {}, args = [target]) {
    const { version = "2.1.28", curlStatus = 0, tarStatus = 0, unpacked = PROGRAM, missing, duringTar } = standIn;
    const archive = `game ${version}`;
    const versionFile = path.join(root, "version.sh");
    write(
      versionFile,
      `# The version\nFACTORIO_VERSION=${version}\nFACTORIO_SHA256=${standIn.checksum ?? sha256(archive)}\n`,
    );
    const started: string[][] = [];
    const spawn: Options["spawn"] = async (command, given, _options, signal) => {
      assert.equal(signal, standIn.signal, `a stop also ends ${command}`);
      if (command === missing) return { status: null, error: new Error("ENOENT") };
      if (given[0] === "--version") return { status: 0 };
      started.push([command, ...given]);
      if (command === "curl") {
        fs.writeFileSync(given[given.indexOf("-o") + 1]!, standIn.download ?? archive);
        return { status: curlStatus };
      }
      const folder = given[given.indexOf("-C") + 1]!;
      write(path.join(folder, unpacked), fs.readFileSync(given[1]!, "utf8"));
      duringTar?.();
      return { status: tarStatus };
    };
    const lines: string[] = [];
    const errors: string[] = [];
    const exitCode = await main(args, {
      platform: standIn.platform ?? "linux",
      signal: standIn.signal,
      versionFile,
      spawn,
      out: { log: (line: string) => lines.push(line), error: (line: string) => errors.push(line) },
    });
    return { exitCode, lines, errors, started, programs: started.map(([command]) => command) };
  }
  return { root, target, read, install };
}

test("the first run creates the folder, and leaves only the installed version there", async (t) => {
  const { target, read, install } = setUp(t);

  const { exitCode, lines, errors, started } = await install();

  assert.deepEqual([exitCode, errors], [0, []]);
  assert.deepEqual(lines, ["Downloading Factorio 2.1.28", `Installed Factorio 2.1.28: ${path.join(target, PROGRAM)}`]);
  assert.equal(read(PROGRAM), "game 2.1.28");
  assert.deepEqual(fs.readdirSync(target), ["factorio"]);
  const [curl = [], tar = []] = started;
  const [archive = "", url] = curl.slice(-2);
  assert.equal(url, "https://factorio.com/get-download/2.1.28/headless/linux64");
  assert.deepEqual(curl.slice(0, -2), ["curl", "-sSfL", "--retry", "3", "-o"]);
  assert.deepEqual(tar, ["tar", "-xJf", archive, "-C", path.dirname(archive)]);
});

test("a second run downloads nothing, needs no curl, and changes nothing", async (t) => {
  const { target, read, install } = setUp(t);
  await install();
  write(path.join(target, "factorio/saves/mine.zip"), "save");

  const { exitCode, lines, programs } = await install({ missing: "curl" });

  assert.deepEqual([exitCode, programs], [0, []]);
  assert.deepEqual(lines, [`Factorio 2.1.28 is already installed: ${path.join(target, PROGRAM)}`]);
  assert.equal(read("factorio/saves/mine.zip"), "save");
});

test("another version in the repository is downloaded, and the old installation keeps its saves", async (t) => {
  const { target, read, install } = setUp(t);
  await install();
  write(path.join(target, "factorio/saves/mine.zip"), "save");

  const { exitCode, lines } = await install({ version: "2.1.29" });

  assert.equal(exitCode, 0);
  assert.equal(read(PROGRAM), "game 2.1.29");
  const [folder, old = "", ...others] = fs.readdirSync(target).toSorted();
  assert.deepEqual([folder, others], ["factorio", []]);
  assert.match(old, /^factorio-old-/);
  assert.equal(lines[1], `Moved the old installation to ${path.join(target, old)}`);
  assert.equal(read(`${old}/saves/mine.zip`), "save");
  assert.deepEqual((await install({ version: "2.1.29" })).programs, []);
});

test("the old installation also moves on Windows, which renames nothing to a folder that exists", async (t) => {
  const { target, read, install } = setUp(t);
  await install();
  const rename = fs.renameSync;
  t.mock.method(fs, "renameSync", (from: string, to: string) => {
    assert.equal(fs.existsSync(to), false, `${to} exists`);
    rename(from, to);
  });

  const { exitCode, errors } = await install({ version: "2.1.29" });

  assert.deepEqual([exitCode, errors], [0, []]);
  assert.equal(read(PROGRAM), "game 2.1.29");
  assert.equal(fs.readdirSync(target).length, 2);
});

test("the same version with another checksum is not taken for installed", async (t) => {
  const { read, install } = setUp(t);
  await install();

  const { exitCode, programs } = await install({ download: "new build", checksum: sha256("new build") });

  assert.deepEqual([exitCode, programs], [0, ["curl", "tar"]]);
  assert.equal(read(PROGRAM), "new build");
});

test("an installation without its program is not complete, so it is replaced", async (t) => {
  const { target, read, install } = setUp(t);
  await install();
  fs.rmSync(path.join(target, PROGRAM));

  assert.deepEqual((await install()).programs, ["curl", "tar"]);

  assert.equal(read(PROGRAM), "game 2.1.28");
});

test("a folder that the script did not create stays as it is, because it can hold saves", async (t) => {
  const { target, read, install } = setUp(t);
  write(path.join(target, PROGRAM), "by hand");

  const { exitCode, errors, programs } = await install();

  assert.deepEqual([exitCode, programs], [1, []]);
  assert.deepEqual(errors, [
    `Error: ${path.join(target, "factorio")} exists, but this script did not install it. Move it away, or choose another folder`,
  ]);
  assert.equal(read(PROGRAM), "by hand");
  assert.deepEqual(fs.readdirSync(target), ["factorio"]);
});

// Windows creates a link only with special rights.
test("a link to a missing folder stays as it is", { skip: process.platform === "win32" }, async (t) => {
  const { root, target, install } = setUp(t);
  fs.mkdirSync(target, { recursive: true });
  const folder = path.join(target, "factorio");
  fs.symlinkSync(path.join(root, "other-disk"), folder);

  const { exitCode, programs } = await install();

  assert.deepEqual([exitCode, programs], [1, []]);
  assert.equal(fs.readlinkSync(folder), path.join(root, "other-disk"));
});

test("a download with a wrong checksum is deleted before anything unpacks it", async (t) => {
  const { target, install } = setUp(t);

  const { exitCode, errors, programs } = await install({ download: "broken" });

  assert.deepEqual([exitCode, programs], [1, ["curl"]]);
  assert.deepEqual(errors, [
    `Error: the download has the SHA-256 ${sha256("broken")}, but ${sha256("game 2.1.28")} is expected. It was deleted`,
  ]);
  assert.deepEqual(fs.readdirSync(target), []);
  assert.equal((await install()).exitCode, 0, "the next run starts from the beginning");
});

const FAILURES: [name: string, standIn: StandIn, message: RegExp][] = [
  ["download", { curlStatus: 22 }, /^Error: the download of https:\/\/factorio\.com\/.* failed$/],
  ["unpacking", { tarStatus: 2 }, /^Error: tar could not unpack the download\. It needs the program xz$/],
  ["content", { unpacked: "other/file" }, /^Error: the download contains no factorio\/bin\/x64\/factorio$/],
];

for (const [name, standIn, message] of FAILURES) {
  test(`when the ${name} fails, the old installation stays, and nothing else does`, async (t) => {
    const { target, read, install } = setUp(t);
    await install();

    const { exitCode, errors } = await install({ version: "2.1.29", ...standIn });

    assert.deepEqual([exitCode, errors.length], [1, 1]);
    assert.match(errors[0]!, message);
    assert.deepEqual(fs.readdirSync(target), ["factorio"]);
    assert.equal(read(PROGRAM), "game 2.1.28");
  });
}

for (const missing of ["curl", "tar"]) {
  test(`without ${missing}, the script says so before the download`, async (t) => {
    const { target, install } = setUp(t);

    const { exitCode, errors, programs } = await install({ missing });

    assert.deepEqual([exitCode, errors], [1, [`Error: cannot start ${missing}. Install it first`]]);
    assert.deepEqual([programs, fs.existsSync(target)], [[], false]);
  });
}

test("on another system, the script says that it is for Linux", async (t) => {
  const { target, install } = setUp(t);
  for (const platform of ["win32", "darwin"] as const) {
    const { exitCode, errors } = await install({ platform });
    assert.deepEqual(
      [exitCode, errors],
      [1, ["Error: this script installs Factorio for Linux, so it runs only on Linux and in WSL"]],
    );
  }
  assert.equal(fs.existsSync(target), false);
});

test("wrong arguments show the usage", async (t) => {
  const { install } = setUp(t);
  for (const args of [[], [""], ["a", "b"], ["--help"]]) {
    const { exitCode, errors, programs } = await install({}, args);
    assert.deepEqual([exitCode, errors], [1, ["Usage: node tooling/install-factorio.ts <target dir>"]]);
    assert.deepEqual(programs, []);
  }
});

test("a stop during the unpacking installs nothing and leaves no files, also when tar still ended well", async (t) => {
  const { target, install } = setUp(t);
  const stop = new AbortController();

  const { exitCode, lines, errors } = await install({ signal: stop.signal, duringTar: () => stop.abort() });

  assert.deepEqual([exitCode, lines, errors], [1, ["Downloading Factorio 2.1.28"], []]);
  assert.deepEqual(fs.readdirSync(target), []);
});

test("a file without a version or a checksum is an error", async (t) => {
  const { root, target } = setUp(t);
  const versionFile = path.join(root, "bad.sh");
  for (const text of ["FACTORIO_VERSION=2.1.28\n", `FACTORIO_SHA256=${sha256("")}\n`]) {
    fs.writeFileSync(versionFile, text);
    const errors: string[] = [];
    const out = { log: (line: string) => assert.fail(line), error: (line: string) => errors.push(line) };
    assert.equal(
      await main([target], { platform: "linux", versionFile, spawn: () => assert.fail("too late"), out }),
      1,
    );
    assert.deepEqual(errors, [`Error: no version and checksum of Factorio in ${versionFile}`]);
  }
});

test("the script runs in a new checkout without packages, and reads the version of the repository", (t) => {
  const { root } = setUp(t);
  for (const file of ["package.json", "install-factorio.ts", "is-started.ts", "stoppable.ts"].map(
    (name) => `tooling/${name}`,
  ))
    write(path.join(root, file), fs.readFileSync(path.join(ROOT, file), "utf8"));
  const versions = "tools/factorio-version.sh";
  write(path.join(root, versions), fs.readFileSync(path.join(ROOT, versions), "utf8"));
  // Without a PATH, it finds no curl, so it cannot use the network.
  const start = (...args: string[]) =>
    spawnSync(process.execPath, ["tooling/install-factorio.ts", ...args], {
      cwd: root,
      // The copies write no coverage, which counts only for the original files.
      env: { ...process.env, NODE_V8_COVERAGE: undefined, PATH: "" },
      encoding: "utf8",
    });

  const usage = start();
  assert.equal(usage.status, 1);
  // Some versions of Node print a warning about TypeScript before it.
  assert.match(usage.stderr, /^Usage: node tooling\/install-factorio\.ts <target dir>$/m);
  const noCurl = start("games");
  assert.equal(noCurl.status, 1);
  assert.match(noCurl.stderr, process.platform === "linux" ? /^Error: cannot start curl\./m : /only on Linux/);
});

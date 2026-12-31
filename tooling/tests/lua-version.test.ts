import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { type Checkout, checkCommit, prepareCheckout, readEnv, runIn } from "../lua-version.ts";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], {
    cwd,
    encoding: "utf8",
  }).trim();

function commitAll(repo: string, message: string): string {
  git(repo, "add", ".");
  git(repo, "commit", "--quiet", "-m", message);
  return git(repo, "rev-parse", "HEAD");
}

/** Creates a repository with an old and a new commit. */
function createSource(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lua-version-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const source = path.join(root, "source");
  fs.mkdirSync(path.join(source, "tools/factorio-test"), { recursive: true });
  git(source, "init", "--quiet");
  fs.writeFileSync(path.join(source, "factorio-test.json"), '{ "dataDirectory": "../.factorio-test" }');
  fs.writeFileSync(path.join(source, "tools/factorio-test/README.md"), "");
  fs.writeFileSync(path.join(source, "tools/factorio-test/factorio-test_1.0.0.zip"), "zip");
  fs.writeFileSync(path.join(source, "version"), "old");
  const commit = commitAll(source, "old");
  fs.writeFileSync(path.join(source, "version"), "new");
  commitAll(source, "new");
  return { root, options: { commit, source, folder: path.join(root, "checkouts"), prepare: async () => {} } };
}

test("checks out the old commit with the FactorioTest mod, each time in a new folder", async (t) => {
  const { root, options } = createSource(t);

  const first = await prepareCheckout("a", options);
  fs.writeFileSync(path.join(first.data, "test-results.json"), "old results");
  const second = await prepareCheckout("a", options);

  assert.equal(fs.readFileSync(path.join(second.repo, "version"), "utf8"), "old");
  assert.notEqual(first.parent, second.parent);
  assert.equal(path.dirname(second.parent), path.join(root, "checkouts"));
  assert.equal(second.data, path.join(second.parent, ".factorio-test"));
  assert.deepEqual(fs.readdirSync(second.data), ["mods"]);
  assert.deepEqual(fs.readdirSync(path.join(second.data, "mods")), ["factorio-test_1.0.0.zip"]);
});

test("gets only the commit itself, and not the history before it", async (t) => {
  const { options } = createSource(t);
  const commit = git(options.source, "rev-parse", "HEAD");

  const { repo } = await prepareCheckout("a", { ...options, commit });

  assert.equal(git(repo, "rev-list", "--count", "HEAD"), "1");
});

/** Puts a small program in the place of pnpm, so that a test needs no network. It writes each argument to a line of its own. */
function replacePnpm(t: TestContext, root: string): void {
  const programs = path.join(root, "programs");
  fs.mkdirSync(programs);
  fs.writeFileSync(path.join(programs, "pnpm"), '#!/bin/sh\nprintf "%s\\n" "$@" > ../arguments\n', { mode: 0o755 });
  const before = process.env["PATH"];
  t.after(() => (process.env["PATH"] = before));
  process.env["PATH"] = `${programs}${path.delimiter}${before}`;
}

test("installs the packages of the lock file", { skip: process.platform === "win32" }, async (t) => {
  const { root, options } = createSource(t);
  const { prepare: _, ...defaults } = options;
  replacePnpm(t, root);

  const { parent } = await prepareCheckout("a", defaults);

  assert.match(fs.readFileSync(path.join(parent, "arguments"), "utf8"), /^install\n--frozen-lockfile\n/);
});

test("pnpm gets an argument with spaces in one piece", { skip: process.platform === "win32" }, async (t) => {
  const { root, options } = createSource(t);
  const checkout = await prepareCheckout("a", options);
  replacePnpm(t, root);

  await runIn(checkout, "pnpm", "run", "two words; $HOME");

  assert.equal(fs.readFileSync(path.join(checkout.parent, "arguments"), "utf8"), "run\ntwo words; $HOME\n");
});

test("gets the commit from origin when a shallow clone does not contain it", async (t) => {
  const { root, options } = createSource(t);
  const shallow = path.join(root, "shallow");
  git(root, "clone", "--quiet", "--depth=1", pathToFileURL(options.source).href, shallow);

  const { repo } = await prepareCheckout("a", { ...options, source: shallow });

  assert.equal(fs.readFileSync(path.join(repo, "version"), "utf8"), "old");
});

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 60 * 60 * 1000);

test("removes checkouts that are older than a day", async (t) => {
  const { options } = createSource(t);
  const { parent } = await prepareCheckout("a", options);
  const { parent: recent } = await prepareCheckout("a", options);
  fs.utimesSync(parent, hoursAgo(25), hoursAgo(25));
  fs.utimesSync(recent, hoursAgo(23), hoursAgo(23));

  await prepareCheckout("b", options);

  assert.equal(fs.existsSync(parent), false);
  assert.equal(fs.existsSync(recent), true);
});

test("goes on when another run deletes its checkout during the cleanup", async (t) => {
  const { root, options } = createSource(t);
  fs.mkdirSync(options.folder);
  // The folder lists this link, but nothing is behind it. A junction needs no special rights on Windows.
  fs.symlinkSync(path.join(root, "deleted"), path.join(options.folder, "gone"), "junction");

  const { repo } = await prepareCheckout("a", options);

  assert.equal(fs.readFileSync(path.join(repo, "version"), "utf8"), "old");
});

test("refuses a checkout with another commit or with changed files", async (t) => {
  const { options } = createSource(t);
  const checkout = await prepareCheckout("a", options);

  checkCommit(checkout, options.commit);
  assert.throws(() => checkCommit(checkout), /not at c6a10cc/);
  fs.writeFileSync(path.join(checkout.repo, "version"), "changed");
  assert.throws(() => checkCommit(checkout, options.commit), /changed files/);
});

const fail = async () => Promise.reject(new Error("no network"));
const change = async ({ repo }: { repo: string }) => fs.writeFileSync(path.join(repo, "new-file"), "");

test("fails when the installation fails or changes files", async (t) => {
  const { options } = createSource(t);
  await assert.rejects(prepareCheckout("a", { ...options, prepare: fail }), /no network/);
  await assert.rejects(prepareCheckout("a", { ...options, prepare: change }), /changed files/);
});

test("runs a command in the checkout, and shows its output when it fails", async (t) => {
  const { options } = createSource(t);
  const checkout = await prepareCheckout("a", options);

  await runIn(checkout, process.execPath, "-e", "fs.writeFileSync('here', process.env.CI)");
  assert.equal(fs.readFileSync(path.join(checkout.repo, "here"), "utf8"), "1");
  await assert.rejects(
    runIn(checkout, process.execPath, "-e", "console.log('the reason'); process.exit(3)"),
    /failed with 3[^]*the reason/,
  );
  await assert.rejects(runIn(checkout, "no-such-command"), /ENOENT/);
});

test("a failure shows the end of a long output, and the file has all of it", async (t) => {
  const { options } = createSource(t);
  const checkout = await prepareCheckout("a", options);
  await runIn(checkout, process.execPath, "-e", "console.log('earlier command')");
  const code = "for (let i = 1; i <= 40; i += 1) console.log(`line ${i}`); process.exit(3)";

  const error: unknown = await runIn(checkout, process.execPath, "-e", code).catch((reason: unknown) => reason);

  assert.ok(error instanceof Error);
  assert.ok(error.message.startsWith(`${process.execPath} -e for (let i`), error.message);
  const shown = error.message.split("\n").slice(1);
  assert.deepEqual([shown.length, shown[0], shown.at(-1)], [30, "line 11", "line 40"]);
  const log = path.join(checkout.parent, "output.log");
  assert.ok(error.message.includes(`All output is in ${log}`), error.message);
  assert.match(fs.readFileSync(log, "utf8"), /^earlier command\nline 1\n[^]*line 40\n$/);
});

test("a command that a signal ended is a failure", { skip: process.platform === "win32" }, async (t) => {
  const { options } = createSource(t);
  const checkout = await prepareCheckout("a", options);

  await assert.rejects(runIn(checkout, "sh", "-c", "kill -TERM $$"), /failed with SIGTERM/);
});

const countListeners = () => ["exit", "SIGINT", "SIGTERM", "SIGHUP"].map((name) => process.listenerCount(name));

test("many commands do not add more and more listeners to the program", async (t) => {
  const { options } = createSource(t);
  const checkout = await prepareCheckout("a", options);
  await runIn(checkout, process.execPath, "-e", "");
  const before = countListeners();

  await runIn(checkout, process.execPath, "-e", "");

  assert.deepEqual(countListeners(), before);
});

test("reads the path to Factorio from .env.local, which wins over the system", (t) => {
  const { root } = createSource(t);
  const file = path.join(root, ".env.local");
  fs.writeFileSync(file, "FACTORIO_PATH=/game\nPATH=/own\nFACTORIO_PLAYER_DATA=/login");

  const env = readEnv(file);

  assert.equal(env["FACTORIO_PATH"], path.resolve("/game"));
  assert.equal(env["PATH"], "/own");
  assert.equal(env["FACTORIO_PLAYER_DATA"], undefined);
  assert.equal(readEnv(path.join(root, "missing"))["PATH"], process.env["PATH"]);
});

test("resolves a relative path to Factorio from our checkout, but not a name alone", (t) => {
  const { root } = createSource(t);
  const file = path.join(root, ".env.local");
  fs.writeFileSync(file, "FACTORIO_PATH=../game/factorio");
  assert.equal(readEnv(file)["FACTORIO_PATH"], path.join(import.meta.dirname, "../../../game/factorio"));
  fs.writeFileSync(file, "FACTORIO_PATH=factorio");
  assert.equal(readEnv(file)["FACTORIO_PATH"], "factorio");
});

const isAlive = (pid: number): boolean => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

async function waitFor(condition: () => boolean): Promise<void> {
  const end = Date.now() + 10_000;
  while (!condition()) {
    if (Date.now() > end) throw new Error("this took too long");
    // It waits until something changes.
    await setTimeout(20);
  }
}

/** Returns the process id that the shell of a test writes to `pid` for its "game". */
async function readGame(folder: string): Promise<number> {
  const file = path.join(folder, "pid");
  await waitFor(() => fs.existsSync(file) && fs.readFileSync(file, "utf8").endsWith("\n"));
  return Number(fs.readFileSync(file, "utf8"));
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  test(
    `ends the game when someone stops the program with ${signal}`,
    { skip: process.platform === "win32" },
    async (t) => {
      const { root } = createSource(t);
      // The shell starts the "game" as a second process, as pnpm does.
      const script = `
    import { runIn } from ${JSON.stringify(pathToFileURL(path.join(import.meta.dirname, "../lua-version.ts")).href)};
    await runIn({ parent: ${JSON.stringify(root)}, repo: ${JSON.stringify(root)}, data: "" }, "sh", "-c", "sleep 60 & echo $! > pid; wait");`;
      const program = spawn(process.execPath, ["--input-type=module", "-e", script]);
      t.after(() => program.kill("SIGKILL"));
      const game = await readGame(root);
      assert.equal(isAlive(game), true);

      const ended = once(program, "exit", { signal: AbortSignal.timeout(10_000) });
      program.kill(signal);

      await waitFor(() => !isAlive(game));
      // It writes its coverage at its end. Ending it before would leave a damaged file, and then Node reports no coverage at all.
      await ended;
    },
  );
}

test("ends the game when the command takes too long", { skip: process.platform === "win32" }, async (t) => {
  const { root } = createSource(t);
  const checkout: Checkout = { parent: root, repo: root, data: "", limit: 500 };

  const command = runIn(checkout, "sh", "-c", "sleep 60 & echo $! > pid; wait");
  await assert.rejects(command, /^Error: sh did not end within 0\.5 s\. All output is in .*output\.log$/);

  const game = await readGame(root);
  await waitFor(() => !isAlive(game));
});

test("stops a command that does not end", async (t) => {
  const { options } = createSource(t);
  const checkout = await prepareCheckout("a", options);
  const endless = runIn({ ...checkout, limit: 200 }, process.execPath, "-e", "setInterval(() => {}, 1000)");
  await assert.rejects(endless, /did not end within 0\.2 s/);
});

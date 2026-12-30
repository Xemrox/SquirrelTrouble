import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { getEventListeners } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { runChild } from "../stoppable.ts";

const MODULE = path.join(import.meta.dirname, "../stoppable.ts");
const NO_SIGNALS = process.platform === "win32" && "Windows has no signals";

const isRunning = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function waitFor(condition: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (condition()) return;
    await setTimeout(50);
  }
  assert.fail(`It did not happen: ${what}`);
}

/** Starts a command whose task runs two bash scripts, one after the other, and stops it during the first one. */
async function stopCommand(folder: string, signal: NodeJS.Signals, script: string) {
  const command = path.join(folder, "command.mts");
  fs.writeFileSync(
    command,
    `import { runChild, runStoppable } from ${JSON.stringify(MODULE)};
await runStoppable(async (signal) => {
  const options = { cwd: ${JSON.stringify(folder)}, stdio: "inherit" };
  await runChild("bash", ["-c", ${JSON.stringify(script)}], options, signal);
  await runChild("bash", ["-c", "touch second"], options, signal);
  return 0;
}, "stopped");
`,
  );
  const child = spawn(process.execPath, [command], { stdio: ["ignore", "pipe", "inherit"] });
  let output = "";
  child.stdout.on("data", (data) => (output += String(data)));
  const ended = new Promise<number | null>((resolve) => child.on("close", resolve));
  const pids = path.join(folder, "pids");
  await waitFor(
    () => fs.existsSync(pids) && fs.readFileSync(pids, "utf8").split("\n").length === 3,
    "both have started",
  );
  child.kill(signal);
  const status = await ended;
  return { status, output, pids: fs.readFileSync(pids, "utf8").trim().split("\n").map(Number) };
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  test(
    `${signal} only to the command ends all that it started, and it ends with exit code 1`,
    { skip: NO_SIGNALS },
    async (t) => {
      const folder = fs.mkdtempSync(path.join(os.tmpdir(), "stoppable-"));
      t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
      // Like a game, the inner programs ignore a polite request. One of them has a process group of its own.
      const inner = `trap "" TERM INT HUP; echo $$ >> pids; while true; do sleep 0.1; done`;
      const script = `trap "touch cleaned" EXIT; bash -c '${inner}' & setsid bash -c '${inner}'; wait; touch after`;
      const { status, output, pids } = await stopCommand(folder, signal, script);

      assert.deepEqual([status, output], [1, "stopped\n"]);
      await waitFor(() => !pids.some(isRunning), "the inner programs ended");
      assert.ok(fs.existsSync(path.join(folder, "cleaned")), "the script could delete its files");
      assert.ok(!fs.existsSync(path.join(folder, "after")));
      assert.ok(!fs.existsSync(path.join(folder, "second")), "nothing else started");
    },
  );
}

const code = (text: string) => runChild(process.execPath, ["-e", text], { stdio: "ignore" });

test("a program gives its exit code, and a missing one an error", async () => {
  assert.deepEqual(await code("process.exitCode = 3"), { status: 3 });
  assert.deepEqual(await code(""), { status: 0 });
  const { status, error } = await runChild("this-program-does-not-exist", [], {});
  assert.equal(status, null);
  assert.match(String(error), /ENOENT/);
});

/** Runs a program with this task for `runStoppable`. */
function runTask(task: string) {
  const program = `import { runStoppable } from ${JSON.stringify(pathToFileURL(MODULE).href)};
await runStoppable(${task}, "stopped");`;
  const { status, stdout, stderr } = spawnSync(process.execPath, ["--input-type=module", "-e", program], {
    encoding: "utf8",
  });
  return { status, stdout, stderr };
}

test("a signal while the task calculates at its end counts too", { skip: NO_SIGNALS }, () => {
  // The task ends before Node looks for signals again.
  const { status, stdout } = runTask(`async () => { process.kill(process.pid, "SIGTERM"); return 0; }`);
  assert.deepEqual([status, stdout], [1, "stopped\n"]);
});

test("without a signal, the command ends with the exit code of its task, and does not say that it stopped", () => {
  assert.deepEqual(runTask("async () => 3"), { status: 3, stdout: "", stderr: "" });
  assert.deepEqual(runTask("async () => 0"), { status: 0, stdout: "", stderr: "" });
});

test("an error of the task stays visible", () => {
  const { status, stdout, stderr } = runTask(`async () => { throw new Error("the disk is full"); }`);
  assert.deepEqual([status, stdout], [1, ""]);
  assert.match(stderr, /the disk is full/);
});

test(
  "an error that follows from the signal is not shown, but the reason reaches the task",
  { skip: NO_SIGNALS },
  () => {
    const { status, stdout, stderr } = runTask(`async (signal) => {
  const timer = setTimeout(() => {}, 60_000);
  process.kill(process.pid, "SIGHUP");
  await new Promise((resolve) => signal.addEventListener("abort", resolve));
  console.log(signal.reason.message);
  clearTimeout(timer);
  throw new Error("the build failed");
}`);
    assert.deepEqual([status, stdout, stderr], [1, "Stopped by SIGHUP\nstopped\n", ""]);
  },
);

const WAIT = ["-e", "setTimeout(() => {}, 60_000)"];

test("a program does not start after the stop", async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "stoppable-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const ended = await runChild(
    process.execPath,
    ["-e", "fs.writeFileSync('started', '')"],
    { cwd: folder },
    AbortSignal.abort(),
  );
  assert.deepEqual(ended, { status: null });
  assert.deepEqual(fs.readdirSync(folder), []);
});

test("after its end, a stop does not reach a program any more", async () => {
  // Its number can belong to another program then.
  const stop = new AbortController();
  const running = runChild(process.execPath, ["-e", ""], { stdio: "ignore" }, stop.signal);
  assert.equal(getEventListeners(stop.signal, "abort").length, 1);
  assert.deepEqual(await running, { status: 0 });
  assert.equal(getEventListeners(stop.signal, "abort").length, 0);
});

test("a stop of a program that could not start does no harm", async () => {
  const stop = new AbortController();
  const running = runChild("this-program-does-not-exist", [], {}, stop.signal);
  stop.abort();
  assert.match(String((await running).error), /ENOENT/);
});

test("a system without ps still ends the program itself", { skip: NO_SIGNALS }, async (t) => {
  const before = process.env["PATH"];
  t.after(() => (process.env["PATH"] = before));
  const stop = new AbortController();
  const running = runChild(process.execPath, WAIT, { stdio: "ignore" }, stop.signal);
  process.env["PATH"] = "/this-folder-does-not-exist";
  stop.abort();
  assert.deepEqual(await running, { status: null });
});

test("on Windows, only the program itself gets the stop", { skip: NO_SIGNALS }, async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "stoppable-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const inner = path.join(folder, "inner");
  const stop = new AbortController();
  const running = runChild("bash", ["-c", `sleep 60 & echo $! > ${inner}; wait`], { stdio: "ignore" }, stop.signal);
  await waitFor(() => fs.existsSync(inner) && fs.readFileSync(inner, "utf8").endsWith("\n"), "the inner one started");
  const pid = Number(fs.readFileSync(inner, "utf8"));
  t.after(() => process.kill(pid, "SIGKILL"));

  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { ...platform, value: "win32" });
  t.after(() => Object.defineProperty(process, "platform", platform));
  stop.abort();
  assert.deepEqual(await running, { status: null });
  assert.ok(isRunning(pid), "Ctrl+C reaches the others there");
});

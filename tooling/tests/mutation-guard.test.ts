import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";

const GUARD = pathToFileURL(path.join(import.meta.dirname, "../mutation-guard.ts")).href;
const ONLY_LINUX = { skip: process.platform !== "linux" && "only Linux shows the variables of other programs" };

/** Runs the code in a file with this name, with the guard, and returns what it prints. `other` is a program that the file did not start. */
function run(
  t: TestContext,
  name: string,
  code: string,
  before: string[] = [],
): { output: string; isOtherRunning: boolean } {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "guard-"));
  // In a mutation run, this test has an owner itself, and NODE_OPTIONS loads the real guard, which would hide a mistake of the changed one.
  const { MUTATION_TEST_OWNER: _, NODE_OPTIONS: __, ...env } = process.env;
  const other = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { env, stdio: "ignore" });
  t.after(() => {
    other.kill("SIGKILL");
    fs.rmSync(folder, { recursive: true, force: true });
  });
  const file = path.join(folder, name);
  fs.writeFileSync(file, `const other = ${other.pid};\n${code}`);
  const { stdout, stderr } = spawnSync(process.execPath, [...before, "--import", GUARD, file], {
    env,
    encoding: "utf8",
  });
  assert.equal(stderr, "");
  const state = fs.readFileSync(`/proc/${other.pid}/stat`, "utf8").replace(/.*\) /, "")[0];
  return { output: stdout.trim(), isOtherRunning: state !== "Z" };
}

const TRY = `const attempt = (pid, signal) => {
  try { return process.kill(pid, signal); } catch (error) { return error.code; }
};
`;

test("a test cannot end a program that it did not start, a group, or all programs", ONLY_LINUX, (t) => {
  // Without the guard, this stand-in answers, so that a mistake in the guard ends nothing.
  const noSignals = ["--import", "data:text/javascript,process.kill = () => 'sent'"];
  const code = `${TRY}console.log([other, -other, 0, -1, 1, NaN].map((pid) => attempt(pid, "SIGKILL")).join());`;
  assert.equal(run(t, "a.test.js", code, noSignals).output, Array(6).fill("EPERM").join());
});

test("a program that a test started cannot end others either", ONLY_LINUX, (t) => {
  const inner = `${TRY}console.log(attempt(Number(process.argv[1]), "SIGKILL"))`;
  const args = JSON.stringify(["--import", GUARD, "-e", inner]);
  const code = `const { execFileSync } = require("node:child_process");
console.log(String(execFileSync(process.execPath, [...${args}, String(other)])));`;
  assert.deepEqual(run(t, "a.test.js", code), { output: "EPERM", isOtherRunning: true });
});

test("a test can end what it started, also a group, and ask whether any program runs", ONLY_LINUX, (t) => {
  const code = `${TRY}const { spawn } = require("node:child_process");
const start = () => spawn("sleep", ["60"], { detached: true, stdio: "ignore" });
const children = [start(), start()];
const signals = children.map((child) => new Promise((resolve) => child.on("exit", (_, signal) => resolve(signal))));
setTimeout(() => {
  const results = [attempt(children[0].pid, "SIGKILL"), attempt(-children[1].pid, "SIGTERM"), attempt(process.pid, "SIGCONT"), attempt(other, 0)];
  Promise.all(signals).then((ended) => console.log([...results, ...ended].join()));
}, 200);`;
  assert.deepEqual(run(t, "a.test.js", code), {
    output: "true,true,true,true,SIGKILL,SIGTERM",
    isOtherRunning: true,
  });
});

test("Stryker, which is no test, can end programs as before", ONLY_LINUX, (t) => {
  const code = `${TRY}console.log(attempt(other, "SIGKILL"));`;
  assert.deepEqual(run(t, "stryker.js", code).output, "true");
});

test("a refused signal is an error that names the program", ONLY_LINUX, (t) => {
  const code = `try { process.kill(other, "SIGKILL"); } catch (error) { console.log(error.message.replace(other, "N")); }`;
  assert.equal(run(t, "a.test.ts", code).output, "A test did not start program N, so it cannot send a signal to it");
});

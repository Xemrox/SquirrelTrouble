// Protects the computer from changed copies of our code. The mutation tests load this file into each process with `node --import`. A
// change can turn "end the programs that I started" into "end all programs", so `process.kill` only reaches programs that the test started.
// It does not cover a program such as `kill`, which our code does not use.
import fs from "node:fs";

// Each program inherits it from the test that started it. One that gets other variables counts as not started by the test.
const NAME = "MUTATION_TEST_OWNER";

if (/\.test\.[jt]s$/.test(process.argv[1] ?? "")) process.env[NAME] ??= String(process.pid);
const owner = process.env[NAME];

function isOurs(pid: number): boolean {
  if (pid === process.pid) return true;
  try {
    // 0 means the own group, which can contain the shell of the user, and has no such file. -1 means every program. It reads the
    // file of the first program of the system, which no test started.
    return fs
      .readFileSync(`/proc/${Math.abs(pid)}/environ`, "utf8")
      .split("\0")
      .includes(`${NAME}=${owner}`);
  } catch {
    return false;
  }
}

// Stryker itself has no owner. Only Linux and WSL show the variables of other programs. Windows needs no guard, because our code looks for
// programs to end only on other systems. macOS would need one, but the mod is not developed there.
if (owner !== undefined && process.platform === "linux") {
  const kill = process.kill.bind(process);
  process.kill = (pid, signal) => {
    // The signal 0 only asks whether the program runs.
    if (signal === 0 || isOurs(pid)) return kill(pid, signal);
    throw Object.assign(new Error(`A test did not start program ${pid}, so it cannot send a signal to it`), {
      code: "EPERM",
    });
  };
}

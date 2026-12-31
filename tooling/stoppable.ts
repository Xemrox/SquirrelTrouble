// Lets a command stop cleanly. pnpm reports a command that a signal ended as a success, so such a command must end with an exit code.
import { spawn, spawnSync, type ChildProcess, type SpawnOptions } from "node:child_process";
import { setImmediate } from "node:timers/promises";

const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/** Sets the exit code of this process to the result of the task. After a signal it is 1, and the message is the last line. */
export async function runStoppable(task: (signal: AbortSignal) => Promise<number>, message: string): Promise<void> {
  const stop = new AbortController();
  // They stay until the process ends, so that no signal can end it in another way.
  for (const signal of SIGNALS) process.on(signal, () => stop.abort(new Error(`Stopped by ${signal}`)));
  try {
    process.exitCode = await task(stop.signal);
  } catch (error) {
    if (!stop.signal.aborted) throw error;
  }
  // Node gives us a signal only between two steps. Without a full round, one that came while the task calculated would be lost.
  await setImmediate();
  await setImmediate();
  if (stop.signal.aborted) {
    console.log(message);
    process.exitCode = 1;
  }
}

function send(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(pid, signal);
  } catch {
    // It has already ended.
  }
}

/** Returns everything that the process started, also through other processes. */
function findDescendants(root: number): number[] {
  // Without `ps`, there is no output, but the types of Node do not say so.
  const listed: { stdout: string | null } = spawnSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" });
  const processes = (listed.stdout ?? "")
    .trim()
    .split("\n")
    .map((row) => row.trim().split(/\s+/).map(Number));
  const found = [root];
  for (const parent of found) {
    for (const [pid, ppid] of processes) if (ppid === parent && pid !== undefined) found.push(pid);
  }
  return found.slice(1);
}

/** Ends everything that the process started, and asks the process itself to end, so that it can delete its files. */
function stopTree(child: ChildProcess): void {
  const { pid } = child;
  if (pid === undefined) return;
  if (process.platform === "win32") {
    // Ctrl+C reaches all programs in the window there.
    child.kill();
    return;
  }
  // A stopped process starts no other one, so this finds all of them.
  const stopped = new Set<number>();
  send(pid, "SIGSTOP");
  for (;;) {
    const others = findDescendants(pid).filter((other) => !stopped.has(other));
    if (others.length === 0) break;
    for (const other of others) {
      send(other, "SIGSTOP");
      stopped.add(other);
    }
  }
  send(pid, "SIGTERM");
  for (const other of stopped) send(other, "SIGKILL");
  send(pid, "SIGCONT");
}

export interface Ended {
  /** The exit code, or null when the program did not start or a signal ended it. */
  status: number | null;
  error?: Error;
}

/** Runs a program until it ends. The signal stops it with everything that it started. */
export async function runChild(
  command: string,
  args: string[],
  options: SpawnOptions,
  signal?: AbortSignal,
): Promise<Ended> {
  if (signal?.aborted) return { status: null };
  const child = spawn(command, args, options);
  const stop = () => stopTree(child);
  signal?.addEventListener("abort", stop);
  try {
    return await new Promise<Ended>((resolve) => {
      child.on("error", (error) => resolve({ status: null, error }));
      child.on("exit", (status) => resolve({ status }));
    });
  } finally {
    signal?.removeEventListener("abort", stop);
  }
}

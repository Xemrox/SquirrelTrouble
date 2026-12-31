// Decides how many changes the mutation tests try at the same time.
import os from "node:os";

const MEMORY = 2 * 1024 ** 3;
const FEWEST = 4;

interface Machine {
  threads: number;
  freeMemory: number;
}

const currentMachine = (): Machine => ({ threads: os.availableParallelism(), freeMemory: os.freemem() });

/** Half of the threads, because a game or a test that compiles uses more than one. Each worker also needs 2 GB of free memory. */
export function chooseWorkers({ threads, freeMemory }: Machine = currentMachine()): number {
  return Math.max(FEWEST, Math.floor(Math.min(threads / 2, freeMemory / MEMORY)));
}

/** Returns the number in the variable WORKERS, or without it the one that fits the machine. */
export function readWorkers(value = process.env["WORKERS"], choose = chooseWorkers): number {
  if (value === undefined) return choose();
  const workers = Number(value);
  if (!Number.isInteger(workers) || workers < 1) {
    throw new Error(`WORKERS must be the number of changes at the same time, for example 4, and not "${value}"`);
  }
  return workers;
}

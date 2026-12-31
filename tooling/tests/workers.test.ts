import assert from "node:assert/strict";
import { test } from "node:test";
import { chooseWorkers, readWorkers } from "../workers.ts";

const GB = 1024 ** 3;

test("half of the threads work, when there is enough memory", () => {
  assert.equal(chooseWorkers({ threads: 24, freeMemory: 30 * GB }), 12);
  assert.equal(chooseWorkers({ threads: 13, freeMemory: 30 * GB }), 6);
});

test("each worker needs 2 GB of free memory", () => {
  assert.equal(chooseWorkers({ threads: 24, freeMemory: 17 * GB }), 8);
});

test("a small machine still gets four", () => {
  assert.equal(chooseWorkers({ threads: 2, freeMemory: 30 * GB }), 4);
  assert.equal(chooseWorkers({ threads: 24, freeMemory: GB }), 4);
});

test("without values, this machine counts", () => {
  assert.ok(chooseWorkers() >= 4);
});

test("the variable WORKERS wins over the machine", (t) => {
  const before = process.env["WORKERS"];
  t.after(() => {
    if (before === undefined) delete process.env["WORKERS"];
    else process.env["WORKERS"] = before;
  });
  process.env["WORKERS"] = "2";
  assert.equal(
    readWorkers(undefined, () => 9),
    2,
  );
  delete process.env["WORKERS"];
  assert.equal(
    readWorkers(undefined, () => 9),
    9,
  );
  assert.equal(readWorkers("1"), 1);
});

test("the number must be a positive integer", () => {
  for (const value of ["0", "-1", "1.5", "many", ""]) assert.throws(() => readWorkers(value), /WORKERS must be/, value);
});

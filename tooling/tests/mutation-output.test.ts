import assert from "node:assert/strict";
import { test } from "node:test";
import { ALL, OutputReader } from "../mutation/output.ts";

const event = (type: string, values: object = {}) => `FACTORIO-TEST-EVENT:${JSON.stringify({ type, ...values })}`;
const testOf = (path: string) => ({ test: { path, source: { file: "__squirrel_madness__/tests/a_test.ts" } } });
const start = (path: string) => event("testStarted", testOf(path));
const pass = (path: string) => event("testPassed", testOf(path));
const enter = (path: string) => event("describeBlockEntered", { block: { path } });
const leave = (path: string) => event("describeBlockFinished", { block: { path } });
const reach = (id: string) => `MUTATION:reached ${id}`;
const steps = (count: number) => `MUTATION:steps ${count}`;

const SUCCESS = "  36.268 Info RunTest.cpp:105: Test passed at tick 78686";

function read(...lines: string[]) {
  let time = 0;
  const reader = new OutputReader(() => (time += 5));
  for (const line of lines) reader.add(line);
  return reader.reading;
}

test("a change belongs to the test in which it was reached", () => {
  const { reached } = read(
    reach("load"),
    event("testRunStarted"),
    enter("A"),
    reach("before"),
    start("A > 1"),
    reach("first"),
    reach("both"),
    pass("A > 1"),
    reach("between"),
    start("A > 2"),
    reach("both"),
    event("stepStarted", testOf("A > 2")),
    reach("step"),
    pass("A > 2"),
    reach("after"),
    leave("A"),
    event("testRunFinished"),
  );
  assert.deepEqual(Object.fromEntries([...reached].map(([id, places]) => [id, [...places]])), {
    load: [ALL],
    before: ["A"],
    first: ["A > 1"],
    both: ["A > 1", "A > 2"],
    between: ["A > 1", "A > 2"],
    step: ["A > 2"],
    after: ["A"],
  });
});

test("a change that is reached only after the last test belongs to all tests", () => {
  const { reached } = read(
    start("A > 1"),
    reach("both"),
    pass("A > 1"),
    event("testRunFinished"),
    reach("both"),
    reach("x"),
    SUCCESS,
  );
  assert.deepEqual([[...reached.get("both")!], [...reached.get("x")!]], [["A > 1"], [ALL]]);
});

test("skipped tests do not hide which tests come before and after the tick", () => {
  for (const type of ["testSkipped", "testTodo"]) {
    const skip = event(type, testOf("A > skipped"));
    const { reached } = read(enter("A"), start("A > 1"), pass("A > 1"), reach("x"), skip, start("A > 2"));
    assert.deepEqual([...reached.get("x")!], ["A > 1", "A > 2"], type);
  }
});

test("each passed test has its file, its time, and its largest number of steps", () => {
  const { passed, otherSteps } = read(
    steps(8),
    event("testRunStarted"),
    enter("A"),
    start("A > 1"),
    steps(1),
    steps(2),
    event("stepStarted", testOf("A > 1")),
    pass("A > 1"),
    start("A > 2"),
    pass("A > 2"),
  );
  const file = "__squirrel_madness__/tests/a_test.ts";
  assert.deepEqual(passed, [
    { path: "A > 1", file, ms: 5, steps: 3 },
    { path: "A > 2", file, ms: 5, steps: 0 },
  ]);
  assert.equal(otherSteps, 10);
});

test("failures of tests, of hooks, and while the tests load are all found", () => {
  const { failures, failed, finished } = read(
    event("testFailed", { ...testOf("A > 1"), errors: ["Expected 1"] }),
    event("describeBlockFailed", { block: { path: "A" }, errors: ["Error running afterAll"] }),
    event("loadError", { error: "no module" }),
    "FACTORIO-TEST-RESULT:failed",
  );
  assert.deepEqual(failures, ["A > 1: Expected 1", "A: Error running afterAll", "Loading the tests: no module"]);
  assert.equal(failed, "A > 1");
  assert.equal(finished, false);
});

test("only a run whose result is `passed`, and that Factorio ends without an error, is finished", () => {
  assert.equal(read("FACTORIO-TEST-RESULT:passed", SUCCESS).finished, true);
  assert.equal(read("FACTORIO-TEST-RESULT:passed").finished, false);
  assert.equal(read(SUCCESS).finished, false);
  const error = OUR_ERRORS["in an event"].split("\n");
  const after = read("FACTORIO-TEST-RESULT:passed", ...error);
  assert.equal(after.finished, false);
  assert.match(after.error ?? "", /non-recoverable/);
  for (const result of ["failed", "bailed:failed", "loadError", "passed:focused", "could not auto start"]) {
    assert.equal(read(`FACTORIO-TEST-RESULT:${result}`, SUCCESS).finished, false, result);
  }
});

test("only a crash of Factorio itself is a crash", () => {
  // Real output of Factorio 2.1.28 after SIGSEGV, and after SIGTERM.
  const crash = [
    "   3.991 Error CrashHandler.cpp:614: Received SIGSEGV",
    "Factorio crashed. Generating symbolized stacktrace",
  ];
  assert.equal(read(...crash).crashed, true);
  assert.equal(read("   3.993 Error RunTest.cpp:85: Stopped before the test finished").crashed, false);
});

test("the messages of the switch are found", () => {
  assert.deepEqual([read().active, read().endless], [false, false]);
  const { active, endless } = read("MUTATION:active", "MUTATION:endless");
  assert.deepEqual([active, endless], [true, true]);
  for (const [message, expected] of [
    ["MUTATION:active", [true, false]],
    ["MUTATION:endless", [false, true]],
    [reach("1"), [false, false]],
    [steps(1), [false, false]],
  ] as const) {
    const reading = read(message);
    assert.deepEqual([reading.active, reading.endless], expected, message);
  }
});

// Real output of Factorio 2.1.28.
const OUR_ERRORS = {
  "while the control stage loads": `   0.472 Error RunTest.cpp:67: Error loading scenario: squirrel_madness 0.1.0 errored when running a required file.

__squirrel_madness__/control.lua:1: boom
stack traceback:
	[C]: in function 'error'
	__squirrel_madness__/control.lua:1: in main chunk
   0.496 Goodbye`,
  "while the data stage loads": `   0.204 Error Util.cpp:81: Failed to load mod "squirrel_madness": __squirrel_madness__/data.lua:1: attempt to index local 'x' (a nil value)
stack traceback:
	__squirrel_madness__/data.lua:1: in main chunk`,
  "in a prototype": `   0.431 Error Util.cpp:81: Error while loading recipe prototype "q" (recipe): Value must be a list or dictionary in property tree at ROOT.recipe.q.ingredients
Modifications: Squirrel Madness`,
  "in an event": `   1.030 Error RunTest.cpp:101: Error at tick 7587: The mod Squirrel Madness (0.1.0) caused a non-recoverable error.
Please report this error to the mod author.

Error while running event squirrel_madness::on_nth_tick(1)
__squirrel_madness__/control.lua:1: Require can't be used outside of control.lua parsing.
stack traceback:
	[C]: in function 'require'`,
};

for (const [name, output] of Object.entries(OUR_ERRORS)) {
  test(`an error of the mod ${name} is found`, () => {
    const { error } = read(...output.split("\n"));
    assert.match(error ?? "", /Error /);
    assert.doesNotMatch(error ?? "", /Goodbye/);
  });
}

test("an error of the system is not an error of the mod", () => {
  for (const line of [
    "   0.010 Error Util.cpp:81: Couldn't create lock file /tmp/data/.lock: No space left on device",
    "   0.010 Error Util.cpp:81: Hosting multiplayer game failed: Binding IP address failed: Address already in use",
    "   0.010 Error Util.cpp:81: __squirrel_madness__/graphics/nut.png: No space left on device",
    "   0.010 Loading mod squirrel_madness 0.1.0 (data.lua)\n__squirrel_madness__/data.lua\nstack traceback:",
  ]) {
    assert.equal(read(...line.split("\n")).error, undefined, line);
  }
});

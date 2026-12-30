import assert from "node:assert/strict";
import { test } from "node:test";
import { findProblem, findTests, judge, NO_CHANGE, splitTests, testChange } from "../mutation/changes.ts";
import type { Game } from "../mutation/game.ts";
import { ALL, OutputReader, type PassedTest, type Reading } from "../mutation/output.ts";

const testOf = (path: string, { file = "other_test.lua", ms = 1 } = {}): PassedTest => ({
  path,
  file: `__squirrel_madness__/tests/${file}`,
  ms,
  steps: 0,
});
const OWN = testOf("util.a > own", { file: "util/a_test.ts" });
const FAST = testOf("b > fast");
const SLOW = testOf("b > slow", { ms: 5000 });
const TESTS = [SLOW, FAST, OWN];
const TEST_FILE = "tests/util/a_test";

const read = (values: Partial<Reading>): Reading => ({ ...new OutputReader().reading, ...values });
const gameOf = (values: Partial<Reading>, others: Partial<Game> = {}): Game => ({
  reading: read(values),
  stuck: false,
  output: "last line",
  ...others,
});
const passing = (tests: PassedTest[], values: Partial<Reading> = {}) =>
  gameOf({ passed: tests, finished: true, active: true, ...values });

const suiteOf = (...places: string[]) =>
  read({ passed: TESTS, finished: true, reached: new Map([["1", new Set(places)]]) });

const unreached = (tests: PassedTest[]) => passing(tests, { active: false });
const crash = () => gameOf({ active: true });
/** The change was not on yet. */
const crashEarly = () => gameOf({});

const failing =
  (name: string, active = true) =>
  () =>
    gameOf({ active, failures: [`${name}: wrong`], failed: name });

/** Plays the given games one after the other, and tells which tests they got. */
function playing(...games: ((tests: PassedTest[]) => Game)[]) {
  const runs: [change: string, tests: string][] = [];
  const checked = new Map<string, Promise<boolean>>();
  const play = async (change: string, tests?: PassedTest[]) => {
    runs.push([change, tests?.map(({ path }) => path).join() ?? "all"]);
    const next = games.shift();
    assert.ok(next, `unexpected game: ${JSON.stringify(runs)}`);
    return next(tests ?? TESTS);
  };
  return { runs, test: (suite: Reading) => testChange(play, suite, "1", TEST_FILE, checked) };
}

test("a test reaches a change itself, with its group, or because all tests do", () => {
  const find = (...places: string[]) => findTests(suiteOf(...places), "1").map(({ path }) => path);
  assert.deepEqual(find("b > fast"), ["b > fast"]);
  assert.deepEqual(find("b"), ["b > slow", "b > fast"]);
  assert.deepEqual(find("b > f"), []);
  assert.deepEqual(
    find(ALL),
    TESTS.map(({ path }) => path),
  );
  assert.deepEqual(findTests(suiteOf(ALL), "2"), []);
});

test("the tests of the module run first, and the slow ones last", () => {
  assert.deepEqual(splitTests(TESTS, TEST_FILE), [[OWN], [FAST], [SLOW]]);
  assert.deepEqual(splitTests([SLOW], TEST_FILE), [[SLOW]]);
  const sameEnd = testOf("c", { file: "data/util/a_test.ts" });
  assert.deepEqual(splitTests([sameEnd, OWN], TEST_FILE), [[OWN], [sameEnd]]);
});

test("the first part with a failure ends the change", async () => {
  const { runs, test: run } = playing(passing, failing("b > fast"), unreached);
  assert.deepEqual(await run(suiteOf(ALL)), { status: "Killed", reason: "b > fast: wrong" });
  assert.deepEqual(runs, [
    ["1", "util.a > own"],
    ["1", "b > fast"],
    [NO_CHANGE, "b > fast"],
  ]);
});

test("a change survives when all tests that reach it pass", async () => {
  const { runs, test: run } = playing(passing, passing);
  assert.equal((await run(suiteOf("util.a", "b > slow"))).status, "Survived");
  assert.deepEqual(runs, [
    ["1", "util.a > own"],
    ["1", "b > slow"],
  ]);
});

test("a change that no test reaches is not noticed, and needs no game", async () => {
  assert.equal((await playing().test(suiteOf())).status, "NoCoverage");
});

test("a change that the selected tests did not reach this time runs with all tests", async () => {
  const { runs, test: run } = playing(unreached, failing("b > slow"));
  assert.equal((await run(suiteOf("b > fast"))).status, "Killed");
  assert.deepEqual(runs, [
    ["1", "b > fast"],
    ["1", "all"],
  ]);
});

test("a failed test, an error of the mod, and an endless loop are three ways to notice a change", () => {
  assert.deepEqual(judge(gameOf({ active: true, failures: ["a: wrong", "b"] }), TESTS), {
    status: "Killed",
    reason: "a: wrong",
  });
  assert.deepEqual(judge(gameOf({ active: true, error: "Error in control.lua" }), TESTS), {
    status: "Killed",
    reason: "Error in control.lua",
  });
  assert.deepEqual(judge(gameOf({ active: true, endless: true, failures: ["loop"] }), TESTS), {
    status: "Timeout",
    reason: "endless loop",
  });
});

test("nothing counts as noticed when the change was not turned on, or as passed when a test is missing", () => {
  const unclear: Record<string, Game> = {
    "a failed test without the change": gameOf({ failures: ["a: wrong"] }),
    "an error without the change": gameOf({ error: "Error" }),
    "an endless loop without the change": gameOf({ endless: true }),
    "a crash": gameOf({ active: true }),
    "a game that does not end": gameOf({ active: true }, { stuck: true }),
    "no test": gameOf({ active: true, finished: true }),
    "only some tests": passing([OWN]),
    "a run that is not finished": passing(TESTS, { finished: false }),
  };
  for (const [name, game] of Object.entries(unclear)) assert.equal(judge(game, TESTS), undefined, name);
  assert.equal(judge(passing(TESTS), TESTS), "passed");
  assert.equal(judge(passing([]), []), undefined, "a run of no tests");
});

test("a failed test also runs without the change, but only once, and after the same tests as before", async () => {
  const { runs, test: run } = playing(failing("b > fast"), unreached, failing("b > fast"));
  for (let round = 0; round < 2; round++) assert.equal((await run(suiteOf("b > fast"))).status, "Killed");
  assert.deepEqual(runs, [
    ["1", "b > fast"],
    [NO_CHANGE, "b > fast"],
    ["1", "b > fast"],
  ]);
  const second = playing(passing, failing("b > slow"), unreached);
  await second.test(suiteOf("b > slow", "util.a"));
  assert.deepEqual(second.runs.at(-1), [NO_CHANGE, "b > slow"]);
});

test("all tests of a part run without the change when a whole group of them failed", async () => {
  const { runs, test: run } = playing(failing("util.a"), unreached);
  await run(suiteOf("util.a"));
  assert.deepEqual(runs.at(-1), [NO_CHANGE, "util.a > own"]);
});

test("a test that needs other tests before it proves nothing alone, so all tests run", async () => {
  const caught = playing(failing("b > fast"), crashEarly, failing("b > fast", false), failing("b > slow"));
  assert.deepEqual(await caught.test(suiteOf("b > fast")), { status: "Killed", reason: "b > slow: wrong" });
  assert.deepEqual(caught.runs.at(-1), ["1", "all"]);
  const missed = playing(failing("b > fast"), failing("b > fast", false), passing);
  assert.equal((await missed.test(suiteOf("b > fast"))).status, "Survived");
});

test("a check without the change that never ends well stops the command", async () => {
  const { test: run } = playing(failing("b > fast"), crashEarly, crashEarly, crashEarly);
  await assert.rejects(run(suiteOf("b > fast")), /ended 3 times without a result[^]*last line/);
});

test("a game without a clear end is repeated", async () => {
  const { runs, test: run } = playing(crashEarly, crashEarly, failing("b"), unreached);
  assert.equal((await run(suiteOf("b"))).status, "Killed");
  assert.equal(runs.length, 4);
});

test("a crash that comes each time with the change, and not without it, is caused by the change", async () => {
  for (const [stuck, status] of [
    [false, "Killed"],
    [true, "Timeout"],
  ] as const) {
    const end = () => gameOf({ active: true }, { stuck });
    const { runs, test: run } = playing(end, end, end, unreached);
    assert.equal((await run(suiteOf("b > fast"))).status, status);
    assert.deepEqual(runs.at(-1), [NO_CHANGE, "b > fast"]);
  }
});

test("a crash that also comes without the change, or before it is on, stops the command", async () => {
  await assert.rejects(
    playing(crash, crash, crash, crash).test(suiteOf("b")),
    /ended 3 times without a result.*\nlast line/,
  );
  await assert.rejects(playing(crash, crashEarly, crash).test(suiteOf("b")), /ended 3 times without a result/);
});

const suite = passing(TESTS, { active: false });

test("the build with the changes is good when it runs the same tests as the normal build", () => {
  assert.equal(findProblem(suite, passing(TESTS.toReversed())), undefined);
});

test("a test that fails without a change stops the command, and the message says on which build", () => {
  const failed = gameOf({ passed: [OWN], failures: ["b > fast: Expected 1"] });
  assert.match(
    findProblem(failed, failed)!,
    /^1 tests failed on the normal build:\n {2}b > fast: Expected 1\nFix the tests/,
  );
  assert.match(
    findProblem(suite, failed)!,
    /^1 tests failed on the build with the changes:[^]*TypeScriptToLua wrote other/,
  );
  assert.match(findProblem(suite, gameOf({ error: "Error loading" }))!, /Error loading/);
});

test("a run that did not end, or without tests, stops the command", () => {
  for (const game of [gameOf({}), passing([]), passing(TESTS, { finished: false })]) {
    assert.match(findProblem(suite, game)!, /did not end on the build with the changes[^]*last line/);
    assert.match(findProblem(game, suite)!, /did not end on the normal build/);
  }
});

test("a test that runs only on one build stops the command", () => {
  assert.match(findProblem(suite, passing([OWN, FAST]))!, /Missing: 1\n {2}b > slow\n/);
  assert.match(findProblem(passing([OWN, FAST]), suite)!, /Missing: 0\n\nOnly there: 1\n {2}b > slow/);
});

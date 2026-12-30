import assert from "node:assert/strict";
import { test } from "node:test";
import { createTester, findProblem, findTests, judge, NO_CHANGE, splitTests } from "../mutation/changes.ts";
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
const crash = () => gameOf({ active: true, crashed: true });
/** The system or a person stopped the game. */
const killed = () => gameOf({ active: true });
const endless = () => gameOf({ active: true, endless: true });
const stuck = () => gameOf({ active: true }, { stuck: true });
const broken = () => gameOf({ active: true, error: "Error in control.lua" });
/** The change was not on yet. */
const crashEarly = () => gameOf({});

const early = () => gameOf({ failures: ["b > fast: needs others"], failed: "b > fast" });

const failing =
  (name: string, active = true) =>
  () =>
    gameOf({ active, failures: [`${name}: wrong`], failed: name });

/** Plays the given games one after the other, and tells which tests they got. */
function playing(...games: ((tests: PassedTest[]) => Game)[]) {
  const runs: [change: string, tests: string, patient?: "patient"][] = [];
  const play = async (change: string, tests?: PassedTest[], isPatient = false) => {
    const names = tests?.map(({ path }) => path).join() ?? "all";
    runs.push(isPatient ? [change, names, "patient"] : [change, names]);
    const next = games.shift();
    assert.ok(next, `unexpected game: ${JSON.stringify(runs)}`);
    return next(tests ?? TESTS);
  };
  let tester: ReturnType<typeof createTester> | undefined;
  return {
    runs,
    // The first suite counts for all changes.
    test: (suite: Reading, change = "1") => (tester ??= createTester(play, suite, TEST_FILE))(change),
  };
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
    "a crash": crash(),
    "a game that was stopped": killed(),
    "a game that does not end": gameOf({ active: true }, { stuck: true }),
    "no test": gameOf({ active: true, finished: true }),
    "only some tests": passing([OWN]),
    "a run that is not finished": passing(TESTS, { finished: false }),
  };
  for (const [name, game] of Object.entries(unclear)) assert.equal(judge(game, TESTS), undefined, name);
  for (const values of [{ failures: ["a: wrong"] }, { error: "Error" }, { endless: true }]) {
    assert.equal(judge(gameOf(values), TESTS), "early", JSON.stringify(values));
  }
  assert.equal(judge(passing(TESTS), TESTS), "passed");
  assert.equal(judge(passing(TESTS, { error: "Error after the tests" }), TESTS) === "passed", false);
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
  await assert.rejects(run(suiteOf("b > fast")), /ended 3 times without a result, also without a change[^]*last line/);
});

test("a game without a clear end is repeated", async () => {
  const { runs, test: run } = playing(crashEarly, crashEarly, failing("b"), unreached);
  assert.equal((await run(suiteOf("b"))).status, "Killed");
  assert.equal(runs.length, 4);
});

test("a crash that comes each time with the change, and not without it, is caused by the change", async () => {
  for (const [isStuck, status] of [
    [false, "Killed"],
    [true, "Timeout"],
  ] as const) {
    const end = () => gameOf({ active: true, crashed: !isStuck }, { stuck: isStuck });
    const { runs, test: run } = playing(end, end, end, unreached);
    assert.equal((await run(suiteOf("b > fast"))).status, status);
    assert.deepEqual(runs.at(-1), [NO_CHANGE, "b > fast"]);
  }
});

test("a crash that also comes without the change, or before it is on, stops the command", async () => {
  await assert.rejects(
    playing(crash, crash, crash, crash).test(suiteOf("b")),
    /ended 3 times without a result that the change explains[^]*last line/,
  );
  await assert.rejects(playing(crash, crashEarly, crash).test(suiteOf("b")), /ended 3 times without a result/);
});

test("a game that the system stops each time proves nothing, also when it passes without the change", async () => {
  await assert.rejects(playing(killed, killed, killed, unreached).test(suiteOf("b")), /ended 3 times without a result/);
  await assert.rejects(playing(crash, killed, crash, unreached).test(suiteOf("b")), /ended 3 times without a result/);
});

test("a change with much more work is not an endless loop, so the tests decide after a patient run", async () => {
  const { runs, test: run } = playing(endless, passing);
  assert.equal((await run(suiteOf("b > fast"))).status, "Survived");
  assert.deepEqual(runs, [
    ["1", "b > fast"],
    ["1", "b > fast", "patient"],
  ]);
  assert.equal((await playing(endless, failing("b > fast"), unreached).test(suiteOf("b > fast"))).status, "Killed");
});

test("a loop that also a patient run does not end is a timeout", async () => {
  for (const end of [endless, stuck]) {
    const { status, reason } = await playing(endless, end, unreached).test(suiteOf("b > fast"));
    assert.deepEqual([status, reason], ["Timeout", "endless loop"]);
  }
});

test("an error or a loop that also comes without the change, because other tests did not run, proves nothing", async () => {
  for (const games of [[broken], [endless, endless]]) {
    const without = () => gameOf({ error: "Error in control.lua" });
    const { runs, test: run } = playing(...games, without, passing);
    assert.equal((await run(suiteOf("b"))).status, "Survived");
    assert.deepEqual(runs.slice(-2), [
      [NO_CHANGE, "b > fast"],
      ["1", "all"],
    ]);
  }
  assert.equal((await playing(broken, unreached).test(suiteOf("b > fast"))).status, "Killed");
});

test("the check without the change counts only for the same tests before the failed one", async () => {
  // `b > fast` needs `b > slow`, but only the first change is reached there too.
  const first = { ...SLOW, ms: 1 };
  const suite = read({
    passed: [first, FAST],
    finished: true,
    reached: new Map([
      ["1", new Set(["b"])],
      ["2", new Set(["b > fast"])],
    ]),
  });
  const { runs, test: run } = playing(failing("b > fast"), unreached, failing("b > fast"), early, passing);
  assert.equal((await run(suite)).status, "Killed");
  assert.equal((await run(suite, "2")).status, "Survived");
  assert.deepEqual(runs.slice(1), [
    [NO_CHANGE, "b > slow,b > fast"],
    ["2", "b > fast"],
    [NO_CHANGE, "b > fast"],
    ["2", "all"],
  ]);
});

test("a test that fails before the change is on needs others, so all tests run", async () => {
  const { runs, test: run } = playing(early, failing("b > slow"));
  assert.equal((await run(suiteOf("b > fast"))).status, "Killed");
  assert.deepEqual(runs.at(-1), ["1", "all"]);
  await assert.rejects(
    playing(early, early, early, early).test(suiteOf("b > fast")),
    /failed before the change was on:\nb > fast: needs others$/,
  );
});

test("when whole groups of tests run, all their tests count", async () => {
  const names = Array.from({ length: 400 }, (_, index) => testOf(`tests > group > does something with ${index}`));
  const slow = testOf("tests > group > slow", { ms: 5000 });
  const other = testOf("tests > other > slow");
  const suite = read({
    passed: [...names, slow, other],
    reached: new Map([["1", new Set(names.map(({ path }) => path))]]),
  });
  const { runs, test: run } = playing(passing);
  assert.equal((await run(suite)).status, "Survived");
  assert.equal(runs[0]![1], [...names, slow].map(({ path }) => path).join());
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

// Decides for each change of a module whether the tests notice it. See measure.ts for the whole process.
import { findSelected, type Game } from "./game.ts";
import { ALL, type PassedTest, type Reading } from "./output.ts";

/** The words of Stryker. No test reaches a change without coverage, so it is a survivor too. */
export type Status = "Killed" | "Timeout" | "Survived" | "NoCoverage";

export interface Verdict {
  status: Status;
  /** Which test noticed the change, or what else happened. */
  reason: string;
}

/**
 * Runs the tests, or all tests, with this change turned on. A patient run gives the code ten times more work and time before it
 * counts as endless.
 */
export type Play = (change: string, tests?: PassedTest[], isPatient?: boolean) => Promise<Game>;

// No change has this id.
export const NO_CHANGE = "none";
const ATTEMPTS = 3;
const SLOW = 1000;

/** Returns the tests that reach the change. */
export function findTests({ passed, reached }: Pick<Reading, "passed" | "reached">, change: string): PassedTest[] {
  const places = [...(reached.get(change) ?? [])];
  return passed.filter(({ path }) =>
    places.some((place) => place === ALL || path === place || path.startsWith(`${place} > `)),
  );
}

/** Splits the tests into the parts that run one after the other: those of the module, the other fast ones, and the slow ones. */
export function splitTests(tests: PassedTest[], testFile: string): PassedTest[][] {
  const isOwn = ({ file }: PassedTest) => file.replace(/\.\w+$/, "").endsWith(`/${testFile}`);
  const others = tests.filter((test) => !isOwn(test));
  const parts = [tests.filter(isOwn), others.filter(({ ms }) => ms < SLOW), others.filter(({ ms }) => ms >= SLOW)];
  return parts.filter((part) => part.length > 0);
}

/**
 * Returns the result of a game. "early" means that something went wrong before the change was on, so not because of it.
 * Undefined means that the reason for the end is not clear.
 */
export function judge({ reading, stuck }: Game, tests: PassedTest[]): Verdict | "passed" | "early" | undefined {
  const reason = reading.failures[0] ?? reading.error;
  if (!reading.active && (reading.endless || reason !== undefined)) return "early";
  if (reading.endless) return { status: "Timeout", reason: "endless loop" };
  if (reason !== undefined) return { status: "Killed", reason };
  const passed = new Set(reading.passed.map(({ path }) => path));
  const isComplete = !stuck && reading.finished && tests.length > 0 && tests.every(({ path }) => passed.has(path));
  return isComplete ? "passed" : undefined;
}

/** For an error that stops the command. */
function describeEnd({ reading, output }: Game): string {
  const reason = reading.failures[0] ?? reading.error;
  return reason === undefined
    ? `The last lines of its output:\n${output}`
    : `It failed before the change was on:\n${reason}`;
}

const keyOf = (tests: PassedTest[]) => tests.map(({ path }) => path).join("\n");

/** Returns a function that runs only the tests that reach a change, until one of them notices it. */
export function createTester(play: Play, suite: Reading, testFile: string): (change: string) => Promise<Verdict> {
  // Which tests pass without a change when only they run. The key holds all of them, because a test can need another one.
  const controls = new Map<string, Promise<boolean>>();

  /** Fails when each game ends without a clear reason, for example because the system stops it. */
  const passesAlone = async (tests: PassedTest[]): Promise<boolean> => {
    let game: Game;
    let attempt = 0;
    do {
      game = await play(NO_CHANGE, tests);
      const result = judge(game, tests);
      if (result !== undefined) return result === "passed";
    } while (++attempt < ATTEMPTS);
    throw new Error(`The game ended ${ATTEMPTS} times without a result, also without a change. ${describeEnd(game)}`);
  };

  /** Checks that the tests pass without the change. Otherwise they need tests that did not run, so their result proves nothing. */
  const isProven = (tests: PassedTest[], failed: string | undefined): Promise<boolean> => {
    const whole = controls.get(keyOf(tests));
    if (whole) return whole;
    // A test that fails ends the game, so later tests do not matter.
    const index = tests.findIndex(({ path }) => path === failed);
    const before = index === -1 ? tests : tests.slice(0, index + 1);
    const key = keyOf(before);
    const known = controls.get(key);
    if (known) return known;
    const result = passesAlone(before);
    controls.set(key, result);
    return result;
  };

  /** Repeats a game that ends without a clear reason. */
  const playUntilClear = async (change: string, tests?: PassedTest[]) => {
    const expected = tests ?? suite.passed;
    const games: Game[] = [];
    let game: Game;
    do {
      game = await play(change, tests);
      let isPatient = false;
      // More work than usual is not an endless loop. So the code gets much more time, and then the tests decide.
      if (game.reading.active && game.reading.endless) {
        game = await play(change, tests, true);
        isPatient = true;
      }
      const result = judge(game, expected);
      if (result !== undefined && (result !== "early" || tests)) return { game, result };
      if (isPatient && game.stuck && game.reading.active) {
        const verdict: Verdict = { status: "Timeout", reason: "endless loop" };
        return { game, result: verdict };
      }
      games.push(game);
    } while (games.length < ATTEMPTS);
    // When this happens each time with the change, and not without it, the change is the reason. But a game that the system or a
    // person stopped proves nothing.
    const isOwn = games.every(({ reading, stuck }) => reading.active && (stuck || reading.crashed));
    if (isOwn && judge(await play(NO_CHANGE, tests), expected) === "passed") {
      controls.set(keyOf(expected), Promise.resolve(true));
      const result: Verdict = game.stuck
        ? { status: "Timeout", reason: "The game did not end" }
        : { status: "Killed", reason: "The game crashed" };
      return { game, result };
    }
    throw new Error(`The game ended ${ATTEMPTS} times without a result that the change explains. ${describeEnd(game)}`);
  };

  return async (change) => {
    const tests = findTests(suite, change);
    if (tests.length === 0) return { status: "NoCoverage", reason: "No test reaches this change" };
    const survived: Verdict = { status: "Survived", reason: `${tests.length} tests reach this change, and pass` };

    let isReached = false;
    for (const part of splitTests(tests, testFile)) {
      const selected = findSelected(part, suite.passed);
      const { game, result } = await playUntilClear(change, selected);
      if (typeof result === "object" && (await isProven(selected, game.reading.failed))) return result;
      if (result !== "passed") {
        isReached = false;
        break;
      }
      isReached ||= game.reading.active;
    }
    if (isReached) return survived;
    // The tests need others that did not run. Or the change was not reached, for example in code that runs only every 60 ticks.
    // All tests together need no check without the change, because the first run was one.
    const { result } = await playUntilClear(change);
    return typeof result === "object" ? result : survived;
  };
}

const list = (lines: string[]) =>
  lines
    .slice(0, 10)
    .map((line) => `  ${line}`)
    .join("\n");
const without = (names: string[], others: string[]) => {
  const known = new Set(others);
  return names.filter((name) => !known.has(name));
};
const pathsOf = ({ reading }: Game) => reading.passed.map(({ path }) => path);

/**
 * Returns why the build with the changes cannot be used, or undefined. While no change is on, it must run the same tests
 * as the normal build, and all must pass.
 */
export function findProblem(normal: Game, changed: Game): string | undefined {
  for (const [name, { reading, output }] of Object.entries({
    "normal build": normal,
    "build with the changes": changed,
  })) {
    const failures = [...reading.failures, ...(reading.error === undefined ? [] : [reading.error])];
    if (failures.length > 0) {
      const help =
        name === "normal build"
          ? "Fix the tests first. `pnpm test` shows the same failures."
          : `No change was on, and the normal build passes the same tests. So a test fails sometimes, or TypeScriptToLua wrote other
Lua code because of the changes. Run the command again. When the same tests fail, find the line of the module that they test,
and write it in a simpler way: use a variable that has a type, write a template string instead of \`+\`, or divide a very long
expression.`;
      return `${failures.length} tests failed on the ${name}:\n${list(failures)}\n${help}`;
    }
    if (!reading.finished || reading.passed.length === 0) {
      return `The tests did not end on the ${name}. The last lines of the output:\n${output}`;
    }
  }
  const [expected, found] = [pathsOf(normal), pathsOf(changed)];
  const [missing, added] = [without(expected, found), without(found, expected)];
  if (missing.length + added.length > 0) {
    return `The build with the changes does not run the same tests as the normal build.
Missing: ${missing.length}\n${list(missing)}\nOnly there: ${added.length}\n${list(added)}`;
  }
  return undefined;
}

// Decides for each change of a module whether the tests notice it. See measure.ts for the whole process.
import type { Game } from "./game.ts";
import { ALL, type PassedTest, type Reading } from "./output.ts";

/** The words of Stryker. No test reaches a change without coverage, so it is a survivor too. */
export type Status = "Killed" | "Timeout" | "Survived" | "NoCoverage";

export interface Verdict {
  status: Status;
  /** Which test noticed the change, or what else happened. */
  reason: string;
}

/** Runs the tests, or all tests, with this change turned on. */
export type Play = (change: string, tests?: PassedTest[]) => Promise<Game>;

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

/** Returns the result of a game, or undefined when the reason for its end is not clear. */
export function judge({ reading, stuck }: Game, tests: PassedTest[]): Verdict | "passed" | undefined {
  // Without the change, the code is that of the first run, where all tests passed. So something else went wrong.
  if (reading.active) {
    if (reading.endless) return { status: "Timeout", reason: "endless loop" };
    if (reading.failures[0] !== undefined) return { status: "Killed", reason: reading.failures[0] };
    if (reading.error !== undefined) return { status: "Killed", reason: reading.error };
  }
  const passed = new Set(reading.passed.map(({ path }) => path));
  const isComplete = !stuck && reading.finished && tests.length > 0 && tests.every(({ path }) => passed.has(path));
  return isComplete ? "passed" : undefined;
}

/**
 * Repeats a game that ends without a clear reason, for example because the system stopped it. When this happens each time with
 * the change, and not without it, the change is the reason.
 */
async function playUntilClear(play: Play, change: string, tests: PassedTest[], isAll: boolean) {
  const selected = isAll ? undefined : tests;
  const games: Game[] = [];
  while (games.length < ATTEMPTS) {
    const game = await play(change, selected);
    games.push(game);
    const result = judge(game, tests);
    if (result !== undefined) return { game, result };
  }
  const game = games.at(-1)!;
  const isReached = games.every(({ reading }) => reading.active);
  if (!isReached || judge(await play(NO_CHANGE, selected), tests) !== "passed") {
    throw new Error(
      `The game ended ${ATTEMPTS} times without a result, and the change is not the reason. The last lines of its output:\n${game.output}`,
    );
  }
  const result: Verdict = game.stuck
    ? { status: "Timeout", reason: "The game did not end" }
    : { status: "Killed", reason: "The game crashed" };
  return { game, result };
}

/**
 * Returns whether a failed test passes without the change, after the same tests as before. Otherwise it needs a test that did
 * not run, so its failure proves nothing.
 */
async function passesWithoutChange(play: Play, failed: string, tests: PassedTest[]): Promise<boolean> {
  const index = tests.findIndex(({ path }) => path === failed);
  // When a group of tests fails and not a single test, all tests run again.
  const before = index === -1 ? tests : tests.slice(0, index + 1);
  let output = "";
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const game = await play(NO_CHANGE, before);
    if (judge(game, before) === "passed") return true;
    if (game.reading.failures.length > 0) return false;
    output = game.output;
  }
  throw new Error(`The game ended ${ATTEMPTS} times without a result. The last lines of its output:\n${output}`);
}

/**
 * Runs only the tests that reach the change, until one fails. `checked` holds the failed tests that also ran without a change,
 * so that this happens once for each test.
 */
export async function testChange(
  play: Play,
  suite: Reading,
  change: string,
  testFile: string,
  checked: Map<string, Promise<boolean>>,
): Promise<Verdict> {
  const tests = findTests(suite, change);
  if (tests.length === 0) return { status: "NoCoverage", reason: "No test reaches this change" };
  const survived: Verdict = { status: "Survived", reason: `${tests.length} tests reach this change, and pass` };
  // Without a change, the first run already proved that all of them pass.
  const runAll = async (): Promise<Verdict> => {
    const { result } = await playUntilClear(play, change, suite.passed, true);
    return result === "passed" ? survived : result;
  };

  let isReached = false;
  for (const part of splitTests(tests, testFile)) {
    const { game, result } = await playUntilClear(play, change, part, false);
    const { active, failed } = game.reading;
    if (result !== "passed") {
      if (result.status !== "Killed" || failed === undefined) return result;
      if (!checked.has(failed)) checked.set(failed, passesWithoutChange(play, failed, part));
      return (await checked.get(failed)) ? result : runAll();
    }
    isReached ||= active;
  }
  // For example, code that runs only every 60 ticks: with fewer tests, no test can be running then.
  return isReached ? survived : runAll();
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
  const [expected, found] = [normal, changed].map(({ reading }) => reading.passed.map(({ path }) => path));
  const [missing, added] = [without(expected!, found!), without(found!, expected!)];
  if (missing.length + added.length > 0) {
    return `The build with the changes does not run the same tests as the normal build.
Missing: ${missing.length}\n${list(missing)}\nOnly there: ${added.length}\n${list(added)}`;
  }
  return undefined;
}

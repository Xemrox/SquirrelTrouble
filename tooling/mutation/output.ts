// Reads what Factorio prints during a run of the tests: the events of FactorioTest, the messages of switch.lua, and errors.

export const EVENT = "FACTORIO-TEST-EVENT:";
const RESULT = "FACTORIO-TEST-RESULT:";
const SWITCH = "MUTATION:";
// Factorio writes it at the very end. FactorioTest already calls a run a success before the last things that the game does.
const SUCCESS = /^\s*\d+\.\d{3} Info .*: Test passed at tick /;
const LOG_LINE = /^\s*\d+\.\d{3} /;
const ERROR_LINE = /^\s*\d+\.\d{3} Error /;
// Such an error comes from the code of our mod or from its prototypes, and not from the system, for example a full disk.
const isOurs = (text: string) =>
  (text.includes("__squirrel_madness__/") && text.includes("stack traceback:")) ||
  /^Modifications: .*Squirrel Madness/m.test(text);
/** Stands for all tests, for example for code that runs while the mod loads. */
export const ALL = "";

export interface PassedTest {
  path: string;
  /** For example `__squirrel_madness__/tests/util/position_test.ts`. */
  file: string;
  ms: number;
  /** The largest number of steps in one tick, see switch.lua. */
  steps: number;
}

export interface Reading {
  /** Tests in the order of the run. */
  passed: PassedTest[];
  failures: string[];
  /** The path of the test, or of the group of tests, with the first failure. */
  failed: string | undefined;
  /** The mod itself stopped the game with this error. */
  error: string | undefined;
  /** The change was reached and turned on. */
  active: boolean;
  endless: boolean;
  /** Factorio itself crashed. It writes this also in the log, but not when the system or a person stops it. */
  crashed: boolean;
  /** All tests ran, and none failed. */
  finished: boolean;
  /** The changes that were reached, with the tests or groups of tests in which this happened. */
  reached: Map<string, Set<string>>;
  /** The largest number of steps outside of the tests. */
  otherSteps: number;
}

interface TestInfo {
  path: string;
  source?: { file: string };
}

interface BlockInfo {
  path: string;
}

/** All events that FactorioTest prints, and "loading", which stands for the time before the first one. */
type TestEvent =
  | { type: "testStarted" | "stepStarted" | "testPassed" | "testSkipped" | "testTodo"; test: TestInfo }
  | { type: "testFailed"; test: TestInfo; errors: string[] }
  | { type: "describeBlockEntered" | "describeBlockFinished"; block: BlockInfo }
  | { type: "describeBlockFailed"; block: BlockInfo; errors: string[] }
  | { type: "loadError"; error: string }
  | { type: "testRunStarted" | "testRunFinished" | "testRunCancelled" | "loading" };

/** Collects the output of one game, line by line. */
export class OutputReader {
  readonly reading: Reading = {
    passed: [],
    failures: [],
    failed: undefined,
    error: undefined,
    active: false,
    endless: false,
    crashed: false,
    finished: false,
    reached: new Map(),
    otherSteps: 0,
  };
  private isPassed = false;
  private last: TestEvent = { type: "loading" };
  private lastTest = ALL;
  private pending: string[] = [];
  private steps = 0;
  private startedAt = 0;
  private errorLines: string[] = [];
  private inError = false;
  private readonly now: () => number;

  constructor(now: () => number = () => performance.now()) {
    this.now = now;
  }

  add(line: string): void {
    if (line.startsWith(EVENT)) {
      const event = JSON.parse<TestEvent>(line.slice(EVENT.length));
      this.addEvent(event);
    } else if (line.startsWith(SWITCH)) this.addMessage(line.slice(SWITCH.length));
    else if (line.startsWith(RESULT)) this.isPassed = line === `${RESULT}passed`;
    else if (SUCCESS.test(line)) this.finish();
    if (line.startsWith("Factorio crashed.")) this.reading.crashed = true;
    this.addError(line);
  }

  private finish(): void {
    this.reading.finished = this.isPassed;
    // Code that runs only after the last event, for example in the tick after the last test. Any test can be the reason.
    for (const id of this.pending) {
      if (!this.reading.reached.has(id)) this.reading.reached.set(id, new Set([ALL]));
    }
  }

  private addError(line: string): void {
    if (LOG_LINE.test(line)) this.inError = ERROR_LINE.test(line);
    if (!this.inError) return;
    this.errorLines.push(line.trim());
    const text = this.errorLines.join("\n");
    if (isOurs(text)) this.reading.error = text;
  }

  private addMessage(message: string): void {
    const [kind, value = ""] = message.split(" ");
    if (kind === "active") this.reading.active = true;
    if (kind === "endless") this.reading.endless = true;
    if (kind === "reached") this.pending.push(value);
    // The switch prints a number only when it is larger by a quarter than the one before.
    if (kind === "steps") this.steps = Math.max(this.steps, Math.ceil(1.25 * Number(value)));
  }

  private addEvent(event: TestEvent): void {
    // Nothing of the mod runs between the events of skipped tests.
    if (event.type === "testSkipped" || event.type === "testTodo") return;
    const inTest = this.last.type === "testStarted" || this.last.type === "stepStarted";
    this.addReached(this.findPlaces(event, inTest));
    this.last = event;

    if (event.type === "testPassed") this.addPassed(event.test);
    else if (!inTest) this.reading.otherSteps = Math.max(this.reading.otherSteps, this.takeSteps());
    if (event.type === "testStarted") {
      this.lastTest = event.test.path;
      this.startedAt = this.now();
    }
    this.addFailure(event);
  }

  /** The changes that were reached since the last event belong to these tests or groups of tests. */
  private addReached(places: string[]): void {
    for (const id of this.pending) {
      const known = this.reading.reached.get(id) ?? new Set();
      for (const place of places) known.add(place);
      this.reading.reached.set(id, known);
    }
    this.pending = [];
  }

  private addPassed({ path, source }: TestInfo): void {
    const ms = this.now() - this.startedAt;
    this.reading.passed.push({ path, file: source?.file ?? "", ms, steps: this.takeSteps() });
  }

  /** Returns the number of steps, and starts to count again. */
  private takeSteps(): number {
    const { steps } = this;
    this.steps = 0;
    return steps;
  }

  private addFailure(event: TestEvent): void {
    const found = "errors" in event ? event.errors : "error" in event ? [event.error] : [];
    if (found.length === 0) return;
    // The outermost group has no name.
    const name = ("test" in event && event.test.path) || ("block" in event && event.block.path) || "Loading the tests";
    this.reading.failures.push(`${name}: ${found.join("\n")}`);
    this.reading.failed ??= name;
  }

  /** Returns the tests, or the group of tests, in which the mod ran since the last event. */
  private findPlaces(event: TestEvent, inTest: boolean): string[] {
    if (inTest) return [this.lastTest];
    // The hooks before all tests of a group.
    if (this.last.type === "describeBlockEntered") return [this.last.block.path];
    // The tick between two tests. What happens there can matter for both.
    if (event.type === "testStarted") return [this.lastTest, event.test.path];
    // The hooks after all tests of a group, or before all tests, while the mod loads.
    return ["block" in event ? event.block.path : ALL];
  }
}

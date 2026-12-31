import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { check, main, parseLcov, scoreFunctions, scoreMod, type Options, type ScoredFunction } from "../check-crap.ts";
import type { MeasuredFunction } from "../functions.ts";
import { hashCode } from "../typescript-coverage.ts";

const FILE = "src/scripts/a.ts";

function fn(name: string, complexity: number, start: number, end: number): MeasuredFunction {
  return { file: FILE, name, complexity, start, end };
}

function score(functions: MeasuredFunction[], lines: [line: number, hits: number][]) {
  const lcov = `SF:${FILE}\n${lines.map(([line, hits]) => `DA:${line},${hits}`).join("\n")}\nend_of_record\n`;
  return scoreFunctions(functions, parseLcov(lcov));
}

/** Returns the score of the first function. */
function scoreFirst(...args: Parameters<typeof score>) {
  const [first] = score(...args);
  assert.ok(first);
  return first;
}

test("the coverage has the hits of each line, and nothing else from the report", () => {
  const report =
    "TN:\nSF:a.lua\nDA:2,7\nBRDA:2,1,0,1\nDA:3,0\nLF:2\nLH:1\nend_of_record\nSF:b.lua\nDA:1,1\nend_of_record\n";
  assert.deepEqual(parseLcov(report), {
    "a.lua": new Map([
      [2, 7],
      [3, 0],
    ]),
    "b.lua": new Map([[1, 1]]),
  });
});

test("CRAP equals the complexity when every line is covered", () => {
  const result = scoreFirst(
    [fn("M.run", 5, 1, 4)],
    [
      [2, 1],
      [3, 7],
      [4, 1],
    ],
  );
  assert.equal(result.coverage, 1);
  assert.equal(result.crap, 5);
});

test("CRAP uses the covered share of the lines", () => {
  const result = scoreFirst(
    [fn("M.run", 4, 1, 4)],
    [
      [2, 1],
      [3, 0],
    ],
  );
  assert.equal(result.coverage, 0.5);
  assert.equal(result.crap, 6);
});

test("the last line of a function that returns before it does not count", () => {
  const result = scoreFirst(
    [fn("M.run", 5, 1, 3)],
    [
      [2, 1],
      [3, 0],
    ],
  );
  assert.equal(result.coverage, 1);
  assert.equal(result.crap, 5);
});

test("a function without coverage data counts as not covered", () => {
  // Line 1 defines the function. It runs when the module loads, not when the function is called.
  const result = scoreFirst([fn("M.run", 5, 1, 4)], [[1, 1]]);
  assert.equal(result.coverage, 0);
  assert.equal(result.crap, 30);
});

test("lines of an inner function do not count for the outer function", () => {
  const results = score(
    [fn("(anonymous)", 2, 3, 5), fn("M.run", 2, 1, 7)],
    [
      [2, 1],
      [4, 0],
      [5, 0],
      [7, 1],
    ],
  );
  assert.deepEqual(
    results.map((r) => [r.name, r.coverage]),
    [
      ["(anonymous)", 0],
      ["M.run", 1],
    ],
  );
});

test("the line that defines an inner function belongs to the outer function", () => {
  const outer = scoreFirst(
    [fn("M.run", 2, 1, 7), fn("(anonymous)", 2, 3, 5)],
    [
      [2, 1],
      [3, 1],
      [4, 0],
      [5, 0],
      [6, 0],
    ],
  );
  assert.deepEqual([outer.hit, outer.lines], [2, 3]);
});

test("functions that start or end in the same line keep their own lines", () => {
  const lines: [number, number][] = [
    [2, 1],
    [3, 0],
    [4, 1],
    [5, 1],
  ];
  const sameEnd = score([fn("outer", 1, 1, 5), fn("inner", 1, 3, 5)], lines);
  assert.deepEqual(
    sameEnd.map((f) => [f.name, f.hit, f.lines]),
    [
      ["outer", 1, 2],
      ["inner", 2, 2],
    ],
  );
  const sameStart = score([fn("outer", 1, 1, 5), fn("inner", 1, 1, 3)], lines);
  assert.deepEqual(
    sameStart.map((f) => [f.name, f.hit, f.lines]),
    [
      ["outer", 2, 2],
      ["inner", 1, 1],
    ],
  );
});

test("a function in another file does not take lines away", () => {
  const other = { ...fn("other", 1, 2, 4), file: "src/scripts/b.ts" };
  const result = scoreFirst(
    [fn("M.run", 1, 1, 5), other],
    [
      [2, 1],
      [3, 1],
      [4, 1],
    ],
  );
  assert.equal(result.lines, 3);
});

test("a function in one line counts this line", () => {
  assert.deepEqual(
    score([fn("M.run", 1, 1, 1)], [[1, 3]]).map((f) => [f.hit, f.lines]),
    [[1, 1]],
  );
  assert.deepEqual(
    score([fn("M.run", 1, 1, 1)], []).map((f) => [f.hit, f.lines]),
    [[0, 1]],
  );
});

test("a function in one line does not count the lines before it", () => {
  assert.deepEqual(
    score(
      [fn("M.run", 1, 3, 3)],
      [
        [1, 1],
        [2, 0],
        [3, 3],
        [4, 0],
      ],
    ).map((f) => [f.hit, f.lines]),
    [[1, 1]],
  );
});

test("an empty function that no test calls counts as not covered", () => {
  const result = scoreFirst([fn("M.run", 1, 1, 2)], []);
  assert.deepEqual([result.lines, result.coverage, result.crap], [0, 0, 2]);
});

function tempFolder(t: TestContext): string {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "crap-"));
  t.after(() => fs.rmSync(folder, { recursive: true }));
  return folder;
}

const measured = { file: FILE, name: "find", complexity: 4, start: 1, end: 3, lines: 2, hit: 1, shared: false };

// Adds a module to the mod, and the functions that the last coverage run found. Returns the path of these functions.
function addModule(root: string, functions = [measured], unused: string[] = []): string {
  fs.mkdirSync(path.join(root, "src/scripts"), { recursive: true });
  fs.writeFileSync(path.join(root, FILE), "export function find(a) {\n  return a?.b?.c?.d;\n}\n");
  const file = path.join(root, "functions.json");
  fs.writeFileSync(file, JSON.stringify({ hashes: hashCode(root), unused, functions }));
  return file;
}

test("a function gets its score from the lines that the coverage run found", (t) => {
  const root = tempFolder(t);
  assert.deepEqual(scoreMod(root, addModule(root, [measured], [FILE])), {
    unused: [FILE],
    functions: [{ ...measured, coverage: 0.5, crap: 6 }],
  });
});

test("missing or empty results are an error, and do not count as code without findings", (t) => {
  const root = tempFolder(t);
  const incomplete = /No complete coverage in .*\.json\. Run `pnpm run test:coverage` first\./;
  assert.throws(() => scoreMod(root, path.join(root, "none.json")), incomplete);
  const file = addModule(root);
  const complete = fs.readFileSync(file, "utf8");
  const broken = [
    "",
    complete.slice(0, 40),
    "[]",
    ...["hashes", "unused", "functions"].map((key) => complete.replace(key, "other")),
  ];
  for (const text of broken) {
    fs.writeFileSync(file, text);
    assert.throws(() => scoreMod(root, file), incomplete, text);
  }
  assert.throws(() => scoreMod(root, addModule(root, [])), /Found no functions/);
});

test("code that is newer than the coverage is an error, because a new function would be missing", (t) => {
  const root = tempFolder(t);
  const file = addModule(root);
  fs.writeFileSync(path.join(root, "src/scripts/new.ts"), "export const run = () => 1;\n");
  const changed = /src\/scripts\/ changed after the coverage run\. Run `pnpm run test:coverage` first/;
  assert.throws(() => scoreMod(root, file), changed);
  fs.rmSync(path.join(root, "src/scripts/new.ts"));
  scoreMod(root, file);
  // Also an edit inside of a line, which moves no function.
  fs.writeFileSync(path.join(root, FILE), "export function find(a) {\n  return a?.b?.c?.e;\n}\n");
  assert.throws(() => scoreMod(root, file), changed);
});

test("without coverage the command prints what to run", (t) => {
  const root = tempFolder(t);
  const errors: string[] = [];
  const none = path.join(root, "none");
  const exitCode = main({
    root,
    coverage: none,
    out: { log: (text: string) => assert.fail(text), error: (text: string) => errors.push(text) },
  });
  assert.equal(exitCode, 1);
  assert.deepEqual(errors, [`Error: No complete coverage in ${none}. Run \`pnpm run test:coverage\` first.`]);
});

test("a function that shares its Lua line gets advice that helps, because tests cannot", () => {
  const { lines } = check([{ ...scored("find", 30), shared: true }]);
  assert.match(
    lines[2]!,
    /limit 15\. It shares a line of the generated Lua code .* Give the inner function a name in a statement of its own\.$/,
  );
});

const scored = (name: string, crap: number): ScoredFunction => ({
  ...fn(name, 5, 12, 20),
  lines: 0,
  hit: 0,
  coverage: 0.256,
  crap,
});

test("the report shows the score, the complexity, the coverage, and the place of a function", () => {
  const { passed, lines } = check([scored("M.run", 15)]);
  assert.equal(passed, true);
  assert.deepEqual(lines, [
    "  CRAP   CC   Cov  Function",
    "  15.0    5   26%  M.run (src/scripts/a.ts:12)",
    "CRAP check: 1 functions, 0 above 15",
  ]);
});

test("the report shows only the first 15 functions, and counts all of them", () => {
  const { lines } = check(Array.from({ length: 20 }, (_, i) => scored(`f${i}`, 1)));
  assert.equal(lines.length, 17);
  assert.match(lines[15]!, /f14 /);
  assert.match(lines[16]!, /^CRAP check: 20 functions/);
});

test("the check fails for each function above the limit, and names its place", () => {
  const { passed, lines } = check([scored("M.bad", 15.1), scored("M.limit", 15)]);
  assert.equal(passed, false);
  assert.deepEqual(lines.slice(3), [
    `${FILE}:12: CRAP score of M.bad is 15.1, limit 15. Add tests or make the function simpler.`,
    "CRAP check: 2 functions, 1 above 15",
  ]);
});

test("GitHub Actions gets a message that it shows at the line of the function", () => {
  const { lines } = check([scored("M.new", 30)], "true");
  assert.equal(
    lines[2],
    "::error file=src/scripts/a.ts,line=12::CRAP score of M.new is 30, limit 15. Add tests or make the function simpler.",
  );
});

test("the command prints the report, and its exit code says whether the check passed", (t) => {
  const root = tempFolder(t);
  const run = (options: Options) => {
    const output: string[] = [];
    const out = { log: (text: string) => output.push(text), error: (text: string) => assert.fail(text) };
    const exitCode = main({ root, onGitHub: undefined, out, ...options });
    return [exitCode, ...output.join("\n").split("\n")];
  };
  const good = { ...measured, name: "good", complexity: 2, start: 5, hit: 2 };

  assert.deepEqual(run({ coverage: addModule(root, [good, measured]) }), [
    0,
    "  CRAP   CC   Cov  Function",
    `   6.0    4   50%  find (${FILE}:1)`,
    `   2.0    2  100%  good (${FILE}:5)`,
    "CRAP check: 2 functions, 0 above 15",
  ]);

  const coverage = addModule(root, [good, { ...measured, hit: 0 }], [FILE]);
  assert.deepEqual(run({ coverage }), [
    1,
    `No test runs a function of ${FILE}, so its functions count as not covered.`,
    "  CRAP   CC   Cov  Function",
    `  20.0    4    0%  find (${FILE}:1)`,
    `   2.0    2  100%  good (${FILE}:5)`,
    `${FILE}:1: CRAP score of find is 20, limit 15. Add tests or make the function simpler.`,
    "CRAP check: 2 functions, 1 above 15",
  ]);
  assert.match(run({ coverage, onGitHub: "true" }).join("\n"), /\n::error file=/);
});

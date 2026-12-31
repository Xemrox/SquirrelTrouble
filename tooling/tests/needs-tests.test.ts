import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import { listChangedFiles, needsTests } from "../needs-tests.ts";

test("only documentation needs no runtime tests", () => {
  assert.equal(
    needsTests(["README.md", "docs/adr/0001-x.md", "docs/image.png", "manual testing/m4.md", "planning/notes/a.txt"]),
    false,
  );
});

test("every other file needs runtime tests, also next to documentation", () => {
  for (const file of [
    "src/control.ts",
    "package.json",
    ".github/workflows/checks.yml",
    "src/docs/a.ts",
    "docs.ts",
    "a.md.ts",
  ]) {
    assert.equal(needsTests(["README.md", file]), true, file);
  }
});

test("the changed files are all files between the base and the current commit, also with special names", () => {
  const calls: unknown[][] = [];
  const git = (...call: unknown[]) => {
    calls.push(call);
    return "docs/größer als.md\0scripts/a.js\0";
  };
  assert.deepEqual(listChangedFiles("abc", git), ["docs/größer als.md", "scripts/a.js"]);
  // `-z` separates the names with a zero byte and does not quote them.
  assert.deepEqual(calls, [
    ["git", ["diff", "--name-only", "--no-renames", "-z", "abc", "HEAD"], { encoding: "utf8" }],
  ]);
});

test("a command without a commit says how to use it", () => {
  assert.throws(() => listChangedFiles(undefined, () => ""), /^Error: Usage: .* <base commit>$/);
});

test("a range without changes has no files", () => {
  assert.deepEqual(
    listChangedFiles("abc", () => ""),
    [],
  );
});

test("the started tool fails without its argument", () => {
  const tool = path.join(import.meta.dirname, "../needs-tests.ts");
  const { status, stderr } = spawnSync(process.execPath, [tool], { encoding: "utf8" });
  assert.equal(status, 1);
  assert.match(stderr, /Error: Usage: node tooling\/needs-tests\.ts/);
});

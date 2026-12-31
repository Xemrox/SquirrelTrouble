import assert from "node:assert/strict";
import { test } from "node:test";
import { readCommit } from "../read-commit.ts";

const SHA = "1".repeat(40);

// Prints the hash and the date in UTC, as `git show` does, and records its call.
function fakeGit() {
  const calls: { command: string; args: string[]; options: object }[] = [];
  const start = (command: string, args: string[], options: object) => {
    calls.push({ command, args, options });
    return `${SHA} 2026-12-28T14:00:00Z\n`;
  };
  return { calls, start };
}

test("the hash and the date of a commit come without the line break of Git", () => {
  assert.deepEqual(readCommit("main", fakeGit().start), { sha: SHA, date: "2026-12-28T14:00:00Z" });
});

test("Git prints the asked commit without its changes, and the date in UTC", () => {
  const { calls, start } = fakeGit();
  readCommit("main", start);
  const { command, args, options } = calls[0]!;
  assert.deepEqual(
    [command, ...args],
    ["git", "show", "-s", "--date=format-local:%Y-%m-%dT%H:%M:%SZ", "--format=%H %cd", "main"],
  );
  // `format-local` uses the time zone of this variable. The other variables stay, because Git needs them.
  assert.deepEqual(options, { encoding: "utf8", env: { ...process.env, TZ: "UTC" } });
});

test("without a commit, the current one counts", () => {
  const { calls, start } = fakeGit();
  readCommit(undefined, start);
  assert.equal(calls[0]?.args.at(-1), "HEAD");
});

test("an answer of Git without a date is an error", () => {
  assert.throws(() => readCommit("main", () => `${SHA}\n`), /no hash and date for main: "1{40}"$/);
});

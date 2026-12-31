import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { createWorktree } from "../create-worktree.ts";
import { startCopy } from "./start-copy.ts";

/** A checkout with one commit on main, and its remote. */
function createCheckout(t: TestContext) {
  const parent = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "worktree-test-")));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true, maxRetries: 5 }));
  const root = path.join(parent, "mod");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: "pipe" }).trim();
  fs.mkdirSync(path.join(root, "tools/factorio-test"), { recursive: true });
  fs.writeFileSync(path.join(root, "tools/factorio-test/factorio-test_1.0.0.zip"), "zip");
  fs.writeFileSync(path.join(root, "tools/factorio-test/README.md"), "text");
  git("init", "-q", "-b", "main");
  for (const [key, value] of [
    ["user.name", "Test"],
    ["user.email", "test@example.com"],
    ["commit.gpgsign", "false"],
  ] as const)
    git("config", key, value);
  git("add", "tools");
  git("commit", "-q", "-m", "first");
  git("clone", "-q", "--bare", root, path.join(parent, "remote.git"));
  git("remote", "add", "origin", path.join(parent, "remote.git"));
  const calls: string[][] = [];
  const steps = {
    install: (folder: string) => void calls.push(["install", folder]),
    test: (folder: string) => void calls.push(["test", folder]),
  };
  return { parent, root, git, calls, steps };
}

test("the worktree has a new branch at origin/main, in a parent folder of its own", (t) => {
  const { parent, root, git, calls, steps } = createCheckout(t);
  git("commit", "-q", "--allow-empty", "-m", "not pushed");
  const folder = createWorktree(["agent/fix-1"], steps, root);
  assert.equal(folder, path.join(parent, "mod-worktrees", "agent-fix-1", "repo"));
  assert.equal(git("-C", folder, "branch", "--show-current"), "agent/fix-1");
  assert.equal(git("-C", folder, "log", "-1", "--format=%s"), "first");
  assert.equal(git("for-each-ref", "--format=%(upstream)", "refs/heads/agent/fix-1"), "");
  assert.deepEqual(calls, [
    ["install", folder],
    ["test", folder],
  ]);
});

test("it gets the settings and the mod for the tests", (t) => {
  const { root, steps } = createCheckout(t);
  fs.writeFileSync(path.join(root, ".env.local"), "FACTORIO_PATH=x");
  const folder = createWorktree(["a"], steps, root);
  assert.equal(fs.readFileSync(path.join(folder, ".env.local"), "utf8"), "FACTORIO_PATH=x");
  assert.deepEqual(fs.readdirSync(path.join(folder, "../.factorio-test/mods")), ["factorio-test_1.0.0.zip"]);
});

test("one that starts in a worktree stands beside it, at the given commit", (t) => {
  const { parent, root, git, steps } = createCheckout(t);
  const first = createWorktree(["a"], steps, root);
  git("-C", first, "commit", "-q", "--allow-empty", "-m", "second");
  const second = createWorktree(["b", "a"], steps, first);
  assert.equal(second, path.join(parent, "mod-worktrees", "b", "repo"));
  assert.equal(git("-C", second, "log", "-1", "--format=%s"), "second");
});

test("a failed step names the folder, and keeps the reason", (t) => {
  const { root, steps } = createCheckout(t);
  const cause = new Error("no game");
  const fail = () => {
    throw cause;
  };
  assert.throws(
    () => createWorktree(["a"], { ...steps, test: fail }, root),
    (error: Error) => error.message.endsWith(path.join("a", "repo")) && error.cause === cause,
  );
});

test("without a branch, with an option or with too many values, it creates nothing", (t) => {
  const { parent, root, steps } = createCheckout(t);
  for (const args of [[], [""], ["--help"], ["a", "main", "b"]]) {
    assert.throws(() => createWorktree(args, steps, root), /^Error: Usage: pnpm run worktree <new branch> \[start\]$/);
  }
  assert.deepEqual(fs.readdirSync(parent).toSorted(), ["mod", "remote.git"]);
});

test("the command passes its values on", (t) => {
  const { status, stderr } = startCopy(t, "tooling/create-worktree.ts");
  assert.equal(status, 1);
  assert.match(stderr, /Usage: pnpm run worktree/);
});

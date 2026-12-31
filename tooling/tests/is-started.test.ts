import assert from "node:assert/strict";
import { test } from "node:test";
import { isStarted } from "../is-started.ts";

test("Node says whether it started the file", () => {
  const started = process.argv[1] ?? "";
  assert.equal(isStarted({ main: true, filename: "/other.ts" }), true);
  assert.equal(isStarted({ main: false, filename: started }), false);
});

test("in a Node without `main`, the file that the command names is the started one", () => {
  assert.equal(isStarted({ filename: process.argv[1] ?? "" }), true);
  assert.equal(isStarted({ filename: "/other.ts" }), false);
});

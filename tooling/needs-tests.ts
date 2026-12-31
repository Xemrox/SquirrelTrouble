// Prints "true" when a commit range changes more than documentation: `node tooling/needs-tests.ts <base commit>`.
import { execFileSync } from "node:child_process";
import { isStarted } from "./is-started.ts";

const DOCS = /^(docs|planning|manual testing)\/|\.md$/;

export const needsTests = (files: string[]): boolean => files.some((file) => !DOCS.test(file));

type Start = (command: string, args: string[], options: { encoding: "utf8" }) => string;

/** `base` is the argument of the command. Tests replace `start`, which runs Git. */
export function listChangedFiles(base: string | undefined, start: Start = execFileSync): string[] {
  if (base === undefined) throw new Error("Usage: node tooling/needs-tests.ts <base commit>");
  // Without rename detection, a file that moves into docs/ still counts as removed code.
  const output = start("git", ["diff", "--name-only", "--no-renames", "-z", base, "HEAD"], { encoding: "utf8" });
  return output.split("\0").filter(Boolean);
}

if (isStarted(import.meta)) {
  console.log(needsTests(listChangedFiles(process.argv[2])));
}

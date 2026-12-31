// Prints "true" when a commit range changes more than documentation: `node tooling/needs-tests.ts <base commit>`.
import { execFileSync } from "node:child_process";

const DOCS = /^(docs|planning|manual testing)\/|\.md$/;

export const needsTests = (files: string[]): boolean => files.some((file) => !DOCS.test(file));

type Start = (command: string, args: string[], options: { encoding: "utf8" }) => string;

/** Tests replace `start`, which runs Git. */
export function listChangedFiles(base: string, start: Start = execFileSync): string[] {
  // Without rename detection, a file that moves into docs/ still counts as removed code.
  const output = start("git", ["diff", "--name-only", "--no-renames", "-z", base, "HEAD"], { encoding: "utf8" });
  return output.split("\0").filter(Boolean);
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  console.log(needsTests(listChangedFiles(process.argv[2]!)));
}

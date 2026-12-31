// Returns the hash and the date of a commit, for the history of the dashboard.
import { execFileSync } from "node:child_process";

type Start = (command: string, args: string[], options: { encoding: "utf8"; env: NodeJS.ProcessEnv }) => string;

/** Tests replace `start`, which runs Git. */
export function readCommit(commit = "HEAD", start: Start = execFileSync): { sha: string; date: string } {
  // In UTC, so that the dates of all commits can be compared as text.
  const [sha, date] = start(
    "git",
    ["show", "-s", "--date=format-local:%Y-%m-%dT%H:%M:%SZ", "--format=%H %cd", commit],
    { encoding: "utf8", env: { ...process.env, TZ: "UTC" } },
  )
    .trim()
    .split(" ");
  return { sha: sha!, date: date! };
}

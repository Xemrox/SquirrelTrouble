// Fails when a pull request adds an excuse for weak tests to tools/mutation-baseline.json and nobody approved it yet:
// `node tooling/check-excuses.ts <commit to compare with> <number of the pull request>`. An excuse is the text in `harmless` of a
// survivor, or the `reason` of a whole script. A comment on the pull request lists the new excuses, and a label approves them.
// Only GitHub Actions runs it, because it writes to the pull request.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { isStarted } from "./is-started.ts";
import { BASELINE, findHarmless, type Entry, type KnownSurvivor } from "./mutation-baseline.ts";

const LABEL = "harmless-approved";
const MARKER = "<!-- mutation-excuses";

/** The part of the baseline that holds the excuses. */
export type Excuses = Record<string, Pick<Entry, "score" | "reason" | "survivors">>;

/** The excuse for a whole script. */
interface ScriptExcuse {
  file: string;
  score: number;
  text: string;
}

/** The excuse for one survivor. */
interface SurvivorExcuse extends Pick<KnownSurvivor, "line" | "column" | "code" | "original" | "replacement"> {
  file: string;
  text: string;
}

type Excuse = ScriptExcuse | SurvivorExcuse;

/** `before` and `after` are the baselines without and with the pull request. */
export function findExcuses(before: Excuses, after: Excuses): Excuse[] {
  return Object.entries(after).flatMap(([file, entry]) => {
    const old = before[file];
    const excuses: Excuse[] = [];
    // The mutation check accepts the score in the baseline, so a lower score needs a new approval.
    if (entry.reason && (entry.reason !== old?.reason || entry.score < old.score)) {
      excuses.push({ file, score: entry.score, text: entry.reason });
    }
    for (const survivor of entry.survivors) {
      const { line, column, code, original, replacement, harmless } = survivor;
      if (harmless && findHarmless(old, survivor) !== harmless) {
        excuses.push({ file, line, column, code, original, replacement, text: harmless });
      }
    }
    return excuses;
  });
}

/** As code, a text notifies nobody and hides nothing. */
const quote = (text: string) => `\`${text.replaceAll("`", "'").replace(/\s+/g, " ")}\``;

function describe(excuse: Excuse): string {
  const reason = `  - Reason: ${quote(excuse.text)}`;
  if (!("line" in excuse)) return `- ${quote(excuse.file)}, whole script with ${excuse.score} %\n${reason}`;
  const { file, line, code, original, replacement } = excuse;
  const change = `${quote(original)} to ${replacement === "" ? "nothing" : quote(replacement)}`;
  return `- ${quote(`${file}:${line}`)}: ${quote(code)}\n  - Change that no test notices: ${change}\n${reason}`;
}

function writeComment(excuses: Excuse[], id: string, owner: string | undefined): string {
  return [
    `${MARKER} ${id} -->`,
    `@${owner} This pull request excuses changes to the code that no test notices. Please check whether each reason is true.`,
    excuses.map(describe).join("\n"),
    `To approve all of them, add the label ${quote(LABEL)}. Until then, this pull request cannot be merged. When the reasons change, the label is removed.`,
  ].join("\n\n");
}

/** Runs `gh api` with the given arguments, and returns its output. */
type GitHub = (...args: string[]) => string;

/** The calls for one pull request. */
function connect(number: string, gh: GitHub) {
  const issues = "repos/{owner}/{repo}/issues";
  const own = '.[] | select(.user.login == "github-actions[bot]") | {id, body}';
  return {
    readLabels: () => gh("--paginate", `${issues}/${number}/labels`, "--jq", ".[].name").split("\n"),
    removeLabel: (name: string) => gh("--method", "DELETE", `${issues}/${number}/labels/${name}`),
    readComments: () =>
      gh("--paginate", `${issues}/${number}/comments`, "--jq", own)
        .split("\n")
        .filter(Boolean)
        .map((row) => JSON.parse<{ id: number; body: string }>(row)),
    addComment: (body: string) => gh("--method", "POST", `${issues}/${number}/comments`, "--raw-field", `body=${body}`),
    editComment: (id: number, body: string) =>
      gh("--method", "PATCH", `${issues}/comments/${id}`, "--raw-field", `body=${body}`),
    deleteComment: (id: number) => gh("--method", "DELETE", `${issues}/comments/${id}`),
  };
}

/** Returns whether the pull request may be merged. The comment also stores which excuses the label approves. */
function review(excuses: Excuse[], github: ReturnType<typeof connect>, owner: string | undefined): boolean {
  const comment = github.readComments().find(({ body }) => body.startsWith(MARKER));
  if (excuses.length === 0) {
    if (comment) github.deleteComment(comment.id);
    return true;
  }
  // Without the line, because other changes move it. JSON leaves out what is undefined.
  const withoutLines = excuses.map((excuse) => ({ ...excuse, line: undefined }));
  const id = createHash("sha256").update(JSON.stringify(withoutLines)).digest("hex");
  const approved = github.readLabels().includes(LABEL);
  if (comment?.body.startsWith(`${MARKER} ${id} `)) return approved;

  if (approved) github.removeLabel(LABEL);
  const body = writeComment(excuses, id, owner);
  if (comment) github.editComment(comment.id, body);
  else github.addComment(body);
  return false;
}

/** Returns whether the pull request may be merged, and the lines to print. */
export function check(
  before: Excuses,
  after: Excuses,
  number: string,
  owner: string | undefined,
  gh: GitHub,
): { passed: boolean; lines: string[] } {
  const excuses = findExcuses(before, after);
  const passed = review(excuses, connect(number, gh), owner);
  const lines = excuses.map((excuse) => {
    const place = "line" in excuse ? `${excuse.file}:${excuse.line}` : excuse.file;
    return `${place}  ${excuse.text}`;
  });
  lines.push(`New excuses: ${excuses.length}${passed ? "" : `. Somebody must check them and add the label ${LABEL}`}`);
  return { passed, lines };
}

/** The tests replace what starts Git and GitHub CLI, the file with the baseline, the owner, and the output. */
export interface Options {
  start?: (command: string, args: string[], options: { encoding: "utf8"; maxBuffer?: number }) => string;
  baseline?: string;
  owner?: string | undefined;
  out?: Pick<Console, "log">;
}

/** Returns the exit code. */
export function main(
  [base, number]: string[],
  {
    start = execFileSync,
    baseline = BASELINE,
    owner = process.env["GITHUB_REPOSITORY_OWNER"],
    out = console,
  }: Options = {},
): number {
  if (base === undefined || number === undefined) {
    throw new Error("Usage: node tooling/check-excuses.ts <commit to compare with> <number of the pull request>");
  }
  const old = start("git", ["show", `${base}:tools/mutation-baseline.json`], {
    encoding: "utf8",
    maxBuffer: 1024 ** 3,
  });
  const gh: GitHub = (...args) => start("gh", ["api", ...args], { encoding: "utf8" });
  const before = JSON.parse<Excuses>(old);
  const after = JSON.parse<Excuses>(fs.readFileSync(baseline, "utf8"));
  const { passed, lines } = check(before, after, number, owner, gh);
  out.log(lines.join("\n"));
  return passed ? 0 : 1;
}

if (isStarted(import.meta)) process.exitCode = main(process.argv.slice(2));

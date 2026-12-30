// The lint rules find the traps that docs/typescript.md names.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";

const ROOT = path.join(import.meta.dirname, "../..");
const OXLINT = path.join(ROOT, "node_modules/oxlint/bin/oxlint");

/** Returns the rules that the files break. The keys are paths such as `src/a.ts`. */
function lint(t: TestContext, files: Record<string, string>): string[] {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lint-rules-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  fs.copyFileSync(path.join(ROOT, ".oxlintrc.json"), path.join(root, ".oxlintrc.json"));
  for (const [file, code] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), code);
  }
  const { stdout } = spawnSync(process.execPath, [OXLINT, "--format=json", "."], { cwd: root, encoding: "utf8" });
  // Otherwise a linter that did not start would look like one without findings.
  assert.match(stdout, /"diagnostics": \[/);
  return [...stdout.matchAll(/"code": "([^"]+)"/g)].map((match) => String(match[1])).toSorted();
}

for (const name of ["Map", "Set", "WeakMap", "WeakSet"]) {
  test(`the mod does not use ${name}, but the tools can`, (t) => {
    const code = `export const a = new ${name}();\n`;

    assert.deepEqual(lint(t, { "src/a.ts": code, "tooling/a.ts": code }), ["eslint(no-restricted-globals)"]);
  });
}

test("a module does not export a variable that changes", (t) => {
  const code = "export let a = 1;\nexport function next(): void {\n  a += 1;\n}\n";

  assert.deepEqual(lint(t, { "src/a.ts": code }), ["import(no-mutable-exports)"]);
});

test("modules do not import each other in a circle", (t) => {
  const files = {
    "src/a.ts": 'import { b } from "./b";\nexport const a = (): number => b();\n',
    "src/b.ts": 'import { a } from "./a";\nexport const b = (): number => a();\n',
  };

  assert.deepEqual(lint(t, files), ["import(no-cycle)", "import(no-cycle)"]);
});

test("modules can use the types of each other in a circle, because only types disappear from the Lua code", (t) => {
  const files = {
    "src/a.ts": 'import type { B } from "./b";\nexport type A = { b?: B };\n',
    "src/b.ts": 'import type { A } from "./a";\nexport type B = { a?: A };\n',
  };

  assert.deepEqual(lint(t, files), []);
});

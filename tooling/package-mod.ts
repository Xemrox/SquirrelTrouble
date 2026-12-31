// Builds the mod and packs it for the mod portal: `node tooling/package-mod.ts`. The zip is in dist/ afterwards.
// FMTK packs it, and leaves out the files that `package.ignore` in info.json names.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { build, compile, createDraft, FOLDERS, type Folders } from "./build-mod.ts";
import { isStarted } from "./is-started.ts";

const FMTK = path.join(import.meta.dirname, "../node_modules/factoriomod-debug/dist/fmtk-cli.js");

/** Returns the exit code. Only a run that succeeds leaves a zip. Tests replace `start`. */
export function packageMod(folders: Folders = FOLDERS, start: (folders: Folders) => number = compile): number {
  const info = JSON.parse<{ name: string; version: string }>(
    fs.readFileSync(path.join(folders.mod, "info.json"), "utf8"),
  );
  const name = `${info.name}_${info.version}.zip`;
  const zip = path.join(path.dirname(folders.output), name);
  // First, so that nobody takes an older zip for the new one when this run fails or is killed.
  fs.rmSync(zip, { force: true });

  // Not in the normal output, because a build for tests can change it at any time.
  const draft = createDraft(folders.output);
  try {
    const output = path.join(draft, "mod");
    const built = build({ ...folders, output }, start);
    if (built !== 0) {
      console.error("Error: the build failed, so there is no zip.");
      return built;
    }
    // Relative, because FMTK does not know a path with a drive letter as absolute.
    const args = [FMTK, "package", "--outdir", path.relative(output, draft)];
    const { status, error, stdout, stderr } = spawnSync(process.execPath, args, { cwd: output, encoding: "utf8" });
    if (error) throw error;
    if (status !== 0) {
      console.error(`${stdout}${stderr}\nError: FMTK failed, so there is no zip.`);
      return status ?? 1;
    }
    // Only now, because FMTK leaves half a zip when it is killed.
    fs.renameSync(path.join(draft, name), zip);
  } finally {
    // Windows can keep a file open for a moment, for example for a virus scan.
    fs.rmSync(draft, { recursive: true, force: true, maxRetries: 5 });
  }
  console.log(`Created ${path.relative(process.cwd(), zip)}`);
  return 0;
}

if (isStarted(import.meta)) process.exitCode = packageMod();

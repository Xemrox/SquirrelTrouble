// TypeScriptToLua does not load a plugin whose file ends with .ts, although Node can. This file is no .cjs file, because the CRAP
// check would then see no coverage of the plugin.
export { default } from "./branch-recorder.ts";

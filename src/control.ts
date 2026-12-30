import * as runtime from "./scripts/runtime";

runtime.register();

if (script.active_mods["factorio-test"] !== undefined) {
  // An import would load the file in each game, also in one without FactorioTest, which cannot start then.
  // oxlint-disable-next-line no-restricted-globals -- it loads an optional mod, and only while this file loads
  require("__factorio-test__/init")(["scripts.tests"], { load_luassert: true, game_speed: 1000 });
}

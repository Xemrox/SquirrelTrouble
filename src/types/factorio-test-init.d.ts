// The file with which a mod starts FactorioTest. Its types describe only the globals of the tests.
declare function require(
  this: void,
  module: "__factorio-test__/init",
): (this: void, tests: string[], config: { load_luassert?: boolean; game_speed?: number }) => void;

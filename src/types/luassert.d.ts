// The checks of luassert that our tests use. FactorioTest loads it and replaces the `assert` of Lua.

declare namespace assert {
  function equal(this: void, expected: unknown, actual: unknown, message?: string): void;
  function not_equal(this: void, expected: unknown, actual: unknown, message?: string): void;
  /** Compares the content of tables. */
  function same(this: void, expected: unknown, actual: unknown, message?: string): void;
  function not_same(this: void, expected: unknown, actual: unknown, message?: string): void;
  function near(this: void, expected: number, actual: number, tolerance: number): void;
  function is_true(this: void, value: unknown, message?: string): void;
  function is_false(this: void, value: unknown, message?: string): void;
  /** Accepts `false` and `nil`. */
  function is_falsy(this: void, value: unknown, message?: string): void;
  function is_number(this: void, value: unknown, message?: string): void;
  function is_string(this: void, value: unknown, message?: string): void;
  function is_table(this: void, value: unknown, message?: string): void;
  function is_nil(this: void, value: unknown, message?: string): void;
  function is_not_nil(this: void, value: unknown, message?: string): void;
}

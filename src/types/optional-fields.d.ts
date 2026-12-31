// Types for optional fields. In Lua, a field with nil does not exist, but the compiler accepts `undefined` only where the type names it.

/** For the parameters of a method of the game, when code adds a field only in some cases. */
type Writable<T> = { -readonly [Key in keyof T]: T[Key] };

/** Whether the types are the same, also in what is `readonly`. */
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- only a comparison of two generic functions sees `readonly`
type IsSame<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

/** The names of the fields that can be missing and that code can write. */
type RemovableKey<T> = {
  [Key in keyof T]-?: object extends Pick<T, Key>
    ? IsSame<Pick<T, Key>, Writable<Pick<T, Key>>> extends true
      ? Key
      : never
    : never;
}[keyof T];

/**
 * Removes a field whose type does not accept `undefined`, because the type is from the game, or the game reads the object.
 * `remove_field(prototype, "minable")` becomes `prototype.minable = nil`.
 */
declare const remove_field: (<T extends object>(this: void, table: T, field: RemovableKey<T>) => void) &
  LuaExtension<"TableDelete">;

/**
 * `Name`, unless a typed collection declares it.
 *
 * Collections typed with the names they were constructed with, such as
 * `AnimatedSprite<'idle' | 'run'>`, accept a declared name in their lookups.
 * Removing one of those names would leave the static type claiming an entry
 * that no longer exists, so removal accepts only names the type does not
 * declare. Collections typed with plain `string` accept every name.
 */
export type UndeclaredName<Declared extends string, Name extends string> = string extends Declared
  ? Name
  : Name extends Declared
    ? never
    : Name;

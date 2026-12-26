/**
 * The declaration vocabulary of a typed uniform schema: the wrappers a caller
 * writes ({@link UniformStruct}, {@link UniformArray})
 * and the type-level mapping from a declaration to the values its fields
 * accept.
 *
 * A declaration is data, not state. It is shared by every material or filter
 * built on the same {@link Shader}, and it never holds a value - only the
 * `default` a fresh instance starts from.
 */

import { Color } from '#core/Color';
import { Matrix } from '#math/Matrix';
import type { PointLike } from '#math/PointLike';
import type { Vector } from '#math/Vector';

import { UniformType, uniformTypeInfo } from './UniformType';

/** A `vec2<f32>` value: a tuple, a {@link Vector}, or any `x`/`y` carrier. */
export type UniformVec2Input = readonly [number, number] | Vector | Readonly<PointLike>;

/** A `vec3<f32>` value. */
export type UniformVec3Input = readonly [number, number, number];

/**
 * A `vec4<f32>` value. A {@link Color} maps to RGBA with the colour channels
 * normalized to 0..1; its alpha is already in that range.
 */
export type UniformVec4Input = readonly [number, number, number, number] | Color;

/** A `mat3x3<f32>` value: nine components in column-major order, or a {@link Matrix}. */
export type UniformMat3Input = readonly number[] | Float32Array | Matrix;

/** A `mat4x4<f32>` value: sixteen components in column-major order. */
export type UniformMat4Input = readonly number[] | Float32Array;

/** Element types allowed in a {@link UniformArray} - see its constructor. */
export type UniformArrayElement = UniformType.Vec4 | UniformType.Mat3 | UniformType.Mat4 | UniformStruct;

/** A field's type: a scalar/vector/matrix, a nested struct, or an array. */
export type UniformFieldType = UniformType | UniformStruct | UniformArray;

/** A field declared with metadata rather than as a bare type. */
export interface UniformFieldOptions<T extends UniformFieldType = UniformFieldType> {
  readonly type: T;
  /**
   * Value a fresh instance starts from. Omitted fields start at zero, matrices
   * included. The value is snapshotted when the layout is built; later mutations
   * of the original do not affect an instance constructed afterwards.
   */
  readonly default?: UniformInput<T>;
}

/** One entry of a {@link UniformFields} record. */
export type UniformFieldDeclaration = UniformFieldType | UniformFieldOptions;

/** The fields of a block or a nested struct, keyed by their shader-visible name. */
export type UniformFields = Readonly<Record<string, UniformFieldDeclaration>>;

/** The named blocks of an explicit multi-block schema. */
export type UniformBlockRecord = Readonly<Record<string, UniformFields>>;

/** The field type behind a declaration entry, with any metadata stripped. */
export type UniformFieldTypeOf<D> = D extends UniformFieldType ? D : D extends UniformFieldOptions<infer T> ? T : never;

/** Validate metadata against the type of its own field, after inference. */
export type CheckedFields<F> = {
  readonly [K in keyof F]: F[K] extends { readonly type: infer T extends UniformFieldType }
    ? { readonly type: T; readonly default?: UniformInput<T> }
    : F[K];
};

/** The values a struct's fields accept, all optional. */
export type UniformStructInput<F extends UniformFields> = {
  readonly [K in keyof F]?: UniformInput<UniformFieldTypeOf<F[K]>>;
};

/** The value a field of type `T` accepts. */
export type UniformInput<T> = T extends UniformType.Float | UniformType.Int | UniformType.Uint
  ? number
  : T extends UniformType.Vec2
    ? UniformVec2Input
    : T extends UniformType.Vec3
      ? UniformVec3Input
      : T extends UniformType.Vec4
        ? UniformVec4Input
        : T extends UniformType.Mat3
          ? UniformMat3Input
          : T extends UniformType.Mat4
            ? UniformMat4Input
            : T extends UniformStruct<infer F>
              ? UniformStructInput<F>
              : T extends UniformArray<infer E>
                ? ReadonlyArray<UniformInput<E>>
                : never;

/**
 * Element types whose size is already a multiple of 16 bytes, which is what a
 * uniform-buffer array element stride has to be in both languages.
 */
const strideAlignedArrayElements = new Set<UniformType>([UniformType.Vec4, UniformType.Mat3, UniformType.Mat4]);

/** Identifier a shader can carry: no leading digit, no `gl_` prefix, no `__`. */
const identifierPattern = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Field names that would shadow a member of the accessor a struct or block
 * hands out, making `uniforms.thing.set(...)` mean two different things.
 */
const reservedFieldNames = new Set<string>([
  'set',
  'setPacked',
  'commit',
  'at',
  'length',
  'uniforms',
  'revision',
  'constructor',
  '_sink',
  '_path',
  '_members',
  '_write',
]);

/** @internal */
export const validateUniformBlockKey = (key: string): void => {
  if (!identifierPattern.test(key) || key.startsWith('gl_') || key.includes('__')) {
    throw new Error(
      `Shader \`uniformBlockSchema.${key}\` is not a valid shader identifier (no leading digit, no \`gl_\` prefix, no \`__\`).`,
    );
  }
};

/** @internal */
export const validateUniformFields = (fields: UniformFields, path: string): void => {
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) {
    throw new Error(`Invalid uniform fields at ${path || 'uniforms'}.`);
  }

  for (const name of Object.keys(fields)) {
    if (!identifierPattern.test(name) || name.startsWith('gl_') || name.includes('__')) {
      throw new Error(
        `Uniform field \`${path}${name}\` is not a valid shader identifier (no leading digit, no \`gl_\` prefix, no \`__\`).`,
      );
    }

    const declaration = fields[name];
    const type = declaration && uniformFieldTypeOf(declaration);

    if (
      !(type instanceof UniformStruct || type instanceof UniformArray || (typeof type === 'string' && Object.hasOwn(uniformTypeInfo, type)))
    ) {
      throw new Error(`Invalid uniform type at ${path}${name}.`);
    }

    if (reservedFieldNames.has(name)) {
      throw new Error(
        `Uniform field \`${path}${name}\` uses a name reserved by the uniform accessor API (${[...reservedFieldNames].join(', ')}).`,
      );
    }
  }

  if (Object.keys(fields).length === 0) {
    throw new Error(`Uniform block \`${path || 'uniforms'}\` declares no fields.`);
  }
};

/**
 * A struct nested inside a uniform block.
 *
 * A nested struct is a group of fields within the containing block, not a
 * second GPU resource: it shares the block's buffer and its revision. Declaring
 * one explicitly - rather than treating any plain object as a struct - is what
 * keeps `{ type, default }` metadata distinguishable from a group of fields.
 * @advanced
 */
export class UniformStruct<const F extends UniformFields = UniformFields> {
  public readonly kind = 'struct' as const;
  public readonly fields: F;

  public constructor(fields: F & CheckedFields<NoInfer<F>>) {
    validateUniformFields(fields, '');
    this.fields = fields;
  }
}

/**
 * A fixed-length array of `length` elements of one type.
 *
 * Element types are restricted to those whose stride is already a multiple of
 * 16 bytes - `vec4<f32>`, the matrices, and structs. A smaller element would
 * need a 16-byte stride the two languages cannot spell the same way: std140
 * applies it silently, while WGSL rejects the array outright in the uniform
 * address space. Declare `Vec4` and use its components instead of an array of
 * four floats.
 * @advanced
 */
export class UniformArray<E extends UniformArrayElement = UniformArrayElement> {
  public readonly kind = 'array' as const;
  public readonly element: E;
  public readonly length: number;

  public constructor(element: E, length: number) {
    if (!Number.isInteger(length) || length < 1) {
      throw new Error(`UniformArray length must be a positive integer, received ${String(length)}.`);
    }

    if (typeof element === 'string' && !strideAlignedArrayElements.has(element)) {
      throw new Error(
        `UniformArray element type \`${element}\` has a stride below 16 bytes, which a uniform buffer cannot carry portably. Use \`${UniformType.Vec4}\`, a matrix, or a UniformStruct.`,
      );
    }

    this.element = element;
    this.length = length;
  }
}

/** The declaration entry's field type, at runtime. @internal */
export const uniformFieldTypeOf = (declaration: UniformFieldDeclaration): UniformFieldType =>
  typeof declaration === 'string' || declaration instanceof UniformStruct || declaration instanceof UniformArray
    ? declaration
    : declaration.type;

/** The declaration entry's default value, or `undefined`. @internal */
export const uniformFieldDefaultOf = (declaration: UniformFieldDeclaration): unknown =>
  typeof declaration === 'string' || declaration instanceof UniformStruct || declaration instanceof UniformArray
    ? undefined
    : declaration.default;

const snapshotUniformDefault = (value: unknown, type?: UniformFieldType): unknown => {
  if (value instanceof Color) {
    return Object.freeze([...value.toArray(true)]);
  }

  if (value instanceof Matrix) {
    return Object.freeze([...value.toArray()]);
  }

  if (type === UniformType.Vec2 && value !== null && typeof value === 'object' && 'x' in value && 'y' in value) {
    return Object.freeze([value.x, value.y]);
  }

  if (value instanceof Float32Array) {
    return Object.freeze([...value]);
  }

  if (Array.isArray(value)) {
    const element = type instanceof UniformArray ? type.element : undefined;

    return Object.freeze(value.map(nested => snapshotUniformDefault(nested, element)));
  }

  if (value !== null && typeof value === 'object') {
    const fields = type instanceof UniformStruct ? type.fields : null;

    return Object.freeze(
      Object.fromEntries(
        Object.entries(value).map(([key, nested]) => [
          key,
          snapshotUniformDefault(nested, fields?.[key] === undefined ? undefined : uniformFieldTypeOf(fields[key])),
        ]),
      ),
    );
  }

  return value;
};

/**
 * The declared defaults of `fields` as one nested value record, or `null` when
 * every field starts at zero.
 *
 * A field's own `default` wins over defaults declared inside its type: an array
 * whose element struct declares defaults starts with every element carrying
 * them, unless the array itself declares a value.
 * @internal
 */
export const collectUniformDefaults = (fields: UniformFields): Record<string, unknown> | null => {
  const defaults: Record<string, unknown> = {};
  let any = false;

  for (const name of Object.keys(fields)) {
    // `fields` is iterated by its own keys, so the entry is present.
    const declaration = fields[name]!;
    const declared = uniformFieldDefaultOf(declaration);

    if (declared !== undefined) {
      defaults[name] = snapshotUniformDefault(declared, uniformFieldTypeOf(declaration));
      any = true;
      continue;
    }

    const fieldType = uniformFieldTypeOf(declaration);

    if (fieldType instanceof UniformStruct) {
      const nested = collectUniformDefaults(fieldType.fields);

      if (nested !== null) {
        defaults[name] = nested;
        any = true;
      }

      continue;
    }

    if (fieldType instanceof UniformArray && fieldType.element instanceof UniformStruct) {
      const nested = collectUniformDefaults(fieldType.element.fields);

      if (nested !== null) {
        defaults[name] = Object.freeze(Array.from({ length: fieldType.length }, () => nested));
        any = true;
      }
    }
  }

  return any ? Object.freeze(defaults) : null;
};

// Default values are stored as data, so a consumer cannot accidentally call a
// method on a matrix, color or scene-owned vector that has become a tuple.
type DefaultSnapshot<V, D> = D extends UniformType.Vec2
  ? V extends PointLike
    ? readonly [number, number]
    : DeclarationSnapshot<V>
  : D extends UniformArray<infer E>
    ? { readonly [I in keyof V]: DefaultSnapshot<V[I], E> }
    : D extends UniformStruct<infer F>
      ? { readonly [K in keyof V]: DefaultSnapshot<V[K], UniformFieldTypeOf<F[K & keyof F]>> }
      : DeclarationSnapshot<V>;

export type DeclarationSnapshot<T> = T extends Color
  ? readonly [number, number, number, number]
  : T extends Matrix | Float32Array
    ? readonly number[]
    : T extends object
      ? {
          readonly [K in keyof T]: K extends 'default'
            ? T extends { readonly type: infer D }
              ? DefaultSnapshot<T[K], D>
              : DeclarationSnapshot<T[K]>
            : DeclarationSnapshot<T[K]>;
        }
      : T;

/** Copy only declaration data. In particular a vector default may be owned by a scene node. @internal */
export const snapshotDeclaration = <T>(value: T): DeclarationSnapshot<T> => {
  if (!value || typeof value !== 'object') {
    return value as DeclarationSnapshot<T>;
  }

  const copy = Array.isArray(value) ? [] : (Object.create(Object.getPrototypeOf(value) as object | null) as Record<string, unknown>);

  for (const [key, item] of Object.entries(value)) {
    const data =
      key === 'default' && 'type' in value ? snapshotUniformDefault(item, value.type as UniformFieldType) : snapshotDeclaration(item);
    Object.defineProperty(copy, key, { value: data, enumerable: true });
  }

  return Object.freeze(copy) as DeclarationSnapshot<T>;
};

/**
 * Turning a caller's uniform declaration into the layout the engine renders
 * with, and the type-level shape of the values and accessors that follow from
 * it.
 */

import { UniformBlockData } from './UniformBlockData';
import type { CheckedFields, UniformBlockRecord, UniformFields, UniformStructInput } from './uniformDeclarations';
import { validateUniformBlockKey, validateUniformFields } from './uniformDeclarations';
import type { UniformBlockLayout, UniformSchemaLayout } from './uniformLayout';
import {
  computeUniformBlockLayout,
  explicitUniformBlockTypeName,
  implicitUniformBlockInstance,
  implicitUniformBlockTypeName,
} from './uniformLayout';
import type { UniformType } from './UniformType';

/**
 * A uniform declaration on a {@link Shader}.
 *
 * `uniformSchema` declares one engine-named block and is the common case;
 * `uniformBlockSchema` declares one or more named blocks explicitly. The two are
 * alternatives and cannot both be given.
 */
export interface UniformSchemaOptions<
  F extends UniformFields | undefined = undefined,
  B extends UniformBlockRecord | undefined = undefined,
> {
  /**
   * Fields of a single block the shader reads through the instance name
   * `uniforms`. Declaring it switches materials and filters built on this
   * source to typed accessors and generates the block's GLSL and WGSL
   * declarations.
   */
  readonly uniformSchema?: F & (CheckedFields<NoInfer<F>> | Readonly<Record<string, UniformType>>);

  /**
   * Named blocks the shader reads through their record keys. Blocks take
   * bindings `0..n-1` of the consumer's user bind group in declaration order,
   * with texture bindings following after them.
   */
  readonly uniformBlockSchema?: B & { readonly [K in keyof B]: CheckedFields<NoInfer<B[K]>> } & (F extends undefined ? unknown : never);
}

/** The live block values a schema's instance owns, keyed as declared. */
export type UniformBlockDataRecord<B extends UniformBlockRecord> = {
  readonly [K in keyof B]: UniformBlockData<B[K]>;
};

/** Per-block starting values accepted when an instance is constructed. */
export type UniformBlockInitialValues<B extends UniformBlockRecord> = {
  readonly [K in keyof B]?: UniformStructInput<B[K]>;
};

/**
 * Build the layout for a declaration, or `null` when there is none.
 * @internal
 */
export const buildUniformSchemaLayout = (
  uniforms: UniformFields | undefined,
  uniformBlocks: UniformBlockRecord | undefined,
): UniformSchemaLayout | null => {
  if (uniforms !== undefined && uniformBlocks !== undefined) {
    throw new Error('Shader accepts either `uniformSchema` or `uniformBlockSchema`, not both.');
  }

  if (uniforms !== undefined) {
    validateUniformFields(uniforms, '');

    return {
      implicit: true,
      blocks: [
        computeUniformBlockLayout(uniforms, implicitUniformBlockInstance, implicitUniformBlockInstance, implicitUniformBlockTypeName),
      ],
    };
  }

  if (uniformBlocks === undefined) {
    return null;
  }

  if (!uniformBlocks || typeof uniformBlocks !== 'object' || Array.isArray(uniformBlocks)) {
    throw new Error('Expected a named field record for uniformBlockSchema.');
  }

  const keys = Object.keys(uniformBlocks);

  if (keys.length === 0) {
    throw new Error('Shader `uniformBlockSchema` declares no blocks.');
  }

  const blocks: UniformBlockLayout[] = keys.map(key => {
    validateUniformBlockKey(key);

    // In-bounds: `key` comes from `uniformBlockSchema`' own keys.
    const block = uniformBlocks[key]!;

    validateUniformFields(block, `${key}.`);

    return computeUniformBlockLayout(block, key, key, explicitUniformBlockTypeName(key));
  });

  return { implicit: false, blocks };
};

/** One fresh {@link UniformBlockData} per declared block, in declaration order. @internal */
export const createUniformBlockData = (schema: UniformSchemaLayout, onChange?: () => void): UniformBlockData[] =>
  schema.blocks.map(layout => new UniformBlockData(layout, onChange));

/** Index the blocks by their record key. @internal */
export const uniformBlockRecord = (blocks: readonly UniformBlockData[]): Record<string, UniformBlockData> => {
  const record: Record<string, UniformBlockData> = {};

  for (const block of blocks) {
    record[block.layout.key] = block;
  }

  return record;
};

/** @internal */
export const applyInitialBlockValues = (
  blocks: readonly UniformBlockData[],
  implicit: boolean,
  uniforms: unknown,
  uniformBlocks: unknown,
): void => {
  if ((implicit ? uniformBlocks : uniforms) !== undefined) {
    throw new Error('Uniform values do not match the shader schema.');
  }

  if (implicit) {
    if (uniforms !== undefined) {
      blocks[0]!._setValues(uniforms as Record<string, unknown>);
    }

    return;
  }

  if (uniformBlocks === undefined) {
    return;
  }

  const values = uniformBlocks as Record<string, Record<string, unknown>>;

  for (const key of Object.keys(values)) {
    if (!blocks.some(block => block.layout.key === key)) {
      throw new Error(`Unknown uniform block "${key}".`);
    }
  }

  for (const block of blocks) {
    const initial = values[block.layout.key];

    if (initial !== undefined) {
      block._setValues(initial);
    }
  }
};

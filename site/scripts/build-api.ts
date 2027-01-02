import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import type { Comment, CommentDisplayPart, ParameterReflection, ProjectReflection, SignatureReflection, SomeType } from 'typedoc';
import { Application, DeclarationReflection, ReflectionKind, ReflectionType, TypeContext } from 'typedoc';
import ts from 'typescript';

import type { ApiSubsystem } from '../src/lib/api-reference';
import type { ApiCounts, ApiMember, ApiSection, ApiSymbolData, ApiToken } from '../src/lib/api-schema';
import { apiSymbolSchema } from '../src/lib/api-schema';
import { apiInputs, cache, publish } from './api-cache';
import { sortUnionMembers } from './sort-union-members';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const siteRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(siteRoot, '..');
type Pages = ApiSymbolData[];
const toPosix = (value: string): string => value.replaceAll('\\', '/');

// The subsystem set is owned by the site, not by the generator: the pages order
// and label subsystems from `API_SUBSYSTEM_ORDER`, so a subsystem the generator
// emits but that list does not know would render nowhere.
type Subsystem = ApiSubsystem;
type ApiKind = 'class' | 'enum' | 'interface' | 'type' | 'function' | 'namespace' | 'variable';
type ApiTier = 'stable' | 'advanced';

// Only the core subsystems that correspond to a `src/<subsystem>/` directory -
// this list is what `guessSubsystem` scans a source path against. The extension
// packages carry an explicit `subsystemOverride` instead and are deliberately
// absent.
const SUBSYSTEMS: readonly Subsystem[] = [
  'animation',
  'aseprite',
  'assets',
  'audio',
  'core',
  'debug',
  'extensions',
  'input',
  'ldtk',
  'math',
  'particles',
  'physics',
  'rendering',
  'tiled',
  'tilemap',
  'ui',
];

interface ApiSurface {
  importPath: string;
  subsystem: Subsystem;
  entryPoint: string;
  tsconfig: string;
  sourceMarker: string;
  functionsTitle?: string;
}

// The public manifest owns file locations. Only navigation and page titles
// belong here. The JSX compiler runtimes share Fragment and JSX with the authoring entry.
const engineManifest = JSON.parse(readFileSync(path.resolve(repoRoot, 'package.json'), 'utf8')) as {
  name: string;
  exports: Record<string, { import?: string }>;
};

const engineEntry = (key: string, subsystem: Subsystem, functionsTitle?: string): ApiSurface => {
  const entry = engineManifest.exports[`./${key}`]?.import;

  if (!entry?.startsWith('./dist/esm/') || !entry.endsWith('.js')) {
    throw new Error(`Missing public ESM entry for ${engineManifest.name}/${key}`);
  }

  return {
    importPath: `${engineManifest.name}/${key}`,
    subsystem,
    entryPoint: `src/${entry.slice('./dist/esm/'.length, -3)}.ts`,
    tsconfig: 'tsconfig.json',
    sourceMarker: 'src/',
    functionsTitle,
  };
};

const SURFACES: readonly ApiSurface[] = [
  engineEntry('network', 'network'),
  engineEntry('animation', 'animation'),
  engineEntry('input', 'input'),
  engineEntry('platform', 'platform'),
  engineEntry('math', 'math'),
  engineEntry('ui', 'ui', 'UI Functions'),
  engineEntry('rendering', 'rendering'),
  engineEntry('audio', 'audio'),
  engineEntry('assets', 'assets'),
  engineEntry('rendering/sdk', 'rendering', 'Renderer SDK Functions'),
  engineEntry('jsx', 'core', 'JSX Functions'),
  engineEntry('jsx-runtime', 'core', 'JSX Runtime Functions'),
  engineEntry('jsx-dev-runtime', 'core', 'JSX Development Runtime Functions'),
  {
    importPath: '@codexo/exojs-react',
    subsystem: 'react',
    entryPoint: 'packages/exojs-react/src/index.ts',
    tsconfig: 'packages/exojs-react/tsconfig.json',
    sourceMarker: 'packages/exojs-react/src/',
  },
  engineEntry('exopack', 'assets', 'ExoPack Functions'),
  engineEntry('audio/music', 'audio', 'Audio Music Functions'),
  engineEntry('debug', 'debug'),
  engineEntry('debug/physics', 'debug', 'Debug Physics Functions'),
  engineEntry('audio/dsp', 'audio', 'Audio DSP Functions'),
  engineEntry('tilemap', 'tilemap'),
  engineEntry('tiled', 'tiled'),
  engineEntry('tiled/xml', 'tiled', 'Tiled XML Functions'),
  engineEntry('tiled/formats', 'tiled', 'Tiled Formats Functions'),
  engineEntry('physics', 'physics', 'Shared Physics Functions'),
  engineEntry('physics/2d', 'physics'),
  engineEntry('physics/3d', 'physics', 'Physics 3D Functions'),
  engineEntry('aseprite', 'aseprite'),
  engineEntry('aseprite/formats', 'aseprite', 'Aseprite Formats Functions'),
  engineEntry('tilemap/physics', 'tilemap-physics'),
  engineEntry('lighting/2d', 'lighting'),
  engineEntry('navigation', 'pathfinding'),
  engineEntry('rendering/3d', 'spatial'),
  engineEntry('gltf', 'spatial', 'Spatial glTF Functions'),
  engineEntry('gltf/formats', 'spatial', 'Spatial glTF Formats Functions'),
  engineEntry('fbx', 'spatial', 'Spatial FBX Functions'),
  engineEntry('fbx/formats', 'spatial', 'Spatial FBX Formats Functions'),
  engineEntry('lighting/3d', 'lighting', 'Spatial Lighting Functions'),
  engineEntry('vfx', 'vfx'),
  engineEntry('vfx/3d', 'vfx', 'VFX 3D Functions'),
  engineEntry('vfx/lighting', 'vfx', 'VFX Lighting Functions'),
  engineEntry('skeleton', 'skeleton'),
  engineEntry('skeleton/3d', 'skeleton', 'Skeleton 3D Functions'),
  engineEntry('spine', 'skeleton-spine'),
  engineEntry('assets/streaming', 'assets', 'Asset Streaming Functions'),
  engineEntry('assets/formats', 'assets', 'Asset Format Functions'),
  engineEntry('ldtk', 'ldtk'),
  engineEntry('ldtk/formats', 'ldtk', 'LDtk Formats Functions'),
];

const isClass = (kind: ReflectionKind): boolean => (kind & ReflectionKind.Class) > 0;
const isEnum = (kind: ReflectionKind): boolean => (kind & ReflectionKind.Enum) > 0;
const isInterface = (kind: ReflectionKind): boolean => (kind & ReflectionKind.Interface) > 0;
const isTypeAlias = (kind: ReflectionKind): boolean => (kind & ReflectionKind.TypeAlias) > 0;
const isDocumentableKind = (kind: ReflectionKind): boolean => isClass(kind) || isEnum(kind) || isInterface(kind) || isTypeAlias(kind);
const isFunction = (kind: ReflectionKind): boolean => (kind & ReflectionKind.Function) > 0;
const isVariable = (kind: ReflectionKind): boolean => (kind & ReflectionKind.Variable) > 0;

const toApiKind = (kind: ReflectionKind): ApiKind => {
  if (isClass(kind)) {
    return 'class';
  }

  if (isInterface(kind)) {
    return 'interface';
  }

  if (isEnum(kind)) {
    return 'enum';
  }

  if (isFunction(kind)) {
    return 'function';
  }

  // An object-literal `const` (MathUtils, Collision, ...) documents like a
  // namespace: a bag of function/value members.
  if (isVariable(kind) || isNamespace(kind)) {
    return 'namespace';
  }

  return 'type';
};

const slugify = (input: string): string =>
  input
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();

const normalizePath = (value: string): string => value.replaceAll('\\', '/');

const guessSubsystem = (sourcePath: string): Subsystem => {
  const normalized = normalizePath(sourcePath);

  if (normalized.includes('/src/debug/') || normalized.includes('src/debug/')) {
    return 'debug';
  }

  for (const subsystem of SUBSYSTEMS) {
    if (subsystem === 'debug' || subsystem === 'core') {
      continue;
    }

    if (normalized.includes(`/src/${subsystem}/`) || normalized.includes(`src/${subsystem}/`)) {
      return subsystem;
    }
  }

  return 'core';
};

const renderComment = (comment: Comment | undefined): string => {
  const summary = (comment?.summary ?? [])
    .map((part: CommentDisplayPart) => part.text)
    .join('')
    .trim();

  return summary;
};

/** Section id / anchor slug, e.g. "Constructors" -> "constructors". */
const toAnchor = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-');

/** Collapse a raw JSDoc summary to a single line (multi-line comments -> one). */
const toSingleLine = (value: string): string => value.replaceAll(/\s+/g, ' ').trim();

/** Preserve line comments, shader directives and blank lines inside JSDoc examples. */
const toParagraphs = (value: string): string[] =>
  value.split(/(```[\s\S]*?```)/u).flatMap((part, index) =>
    index % 2
      ? [part]
      : part
          .split(/\n\s*\n/u)
          .map(toSingleLine)
          .filter(Boolean),
  );

const punct = (text: string): ApiToken => ({ text, kind: 'punctuation' });
const keyword = (text: string): ApiToken => ({ text, kind: 'keyword' });
const typeToken = (text: string): ApiToken => ({ text, kind: 'type' });
const tokensToText = (tokens: ApiToken[]): string => tokens.map(token => token.text).join('');

/** Concatenate token groups, inserting a punctuation separator between them. */
const joinTokenGroups = (groups: ApiToken[][], separator: string): ApiToken[] => {
  const out: ApiToken[] = [];
  groups.forEach((group, index) => {
    if (index > 0) {
      out.push(punct(separator));
    }

    out.push(...group);
  });

  return out;
};

/**
 * Tokenize a TypeDoc type into colored/linkable pieces. Mirrors the old
 * renderType string output exactly (tokensToText below reproduces it byte for
 * byte), but every reference name is its own `type` token so the page can turn
 * documented ones into cross-links. Intrinsics/literals are keywords.
 */
const inContext = (type: SomeType, context: TypeContext): ApiToken[] => {
  const tokens = tokenizeType(type);

  return type.needsParenthesis(context) ? [punct('('), ...tokens, punct(')')] : tokens;
};

const typeParameters = (owner: DeclarationReflection | SignatureReflection): ApiToken[] =>
  owner.typeParameters?.length
    ? [
        punct('<'),
        ...joinTokenGroups(
          owner.typeParameters.map(parameter => [
            typeToken(parameter.name),
            ...(parameter.type ? [punct(' extends '), ...tokenizeType(parameter.type)] : []),
            ...(parameter.default ? [punct(' = '), ...tokenizeType(parameter.default)] : []),
          ]),
          ', ',
        ),
        punct('>'),
      ]
    : [];

const tokenizeType = (type: SomeType | undefined): ApiToken[] => {
  if (!type) {
    return [keyword('unknown')];
  }

  switch (type.type) {
    case 'intrinsic':
      return [keyword(type.name)];
    case 'reference': {
      const tokens: ApiToken[] = [typeToken(type.name)];

      if (type.typeArguments?.length) {
        tokens.push(punct('<'), ...joinTokenGroups(type.typeArguments.map(tokenizeType), ', '), punct('>'));
      }

      return tokens;
    }
    case 'union': {
      if (!type.types?.length) {
        return [keyword('unknown')];
      }

      const members = sortUnionMembers(
        type.types.map(member => inContext(member, TypeContext.unionElement)),
        tokensToText,
      );

      return joinTokenGroups(members, ' | ');
    }
    case 'intersection':
      return type.types?.length
        ? joinTokenGroups(
            type.types.map(member => inContext(member, TypeContext.intersectionElement)),
            ' & ',
          )
        : [keyword('unknown')];
    case 'array':
      return [...inContext(type.elementType, TypeContext.arrayElement), punct('[]')];
    case 'tuple':
      return [punct('['), ...joinTokenGroups((type.elements ?? []).map(tokenizeType), ', '), punct(']')];
    case 'namedTupleMember':
      return [{ text: type.name, kind: 'param' }, punct(type.isOptional ? '?: ' : ': '), ...tokenizeType(type.element)];
    case 'optional':
      return [...tokenizeType(type.elementType), punct('?')];
    case 'rest':
      return [punct('...'), ...tokenizeType(type.elementType)];
    case 'literal':
      return [keyword(typeof type.value === 'bigint' ? `${type.value}n` : JSON.stringify(type.value))];
    case 'reflection': {
      // An inline function type - `(a: T) => R` - or object-literal type
      // - `{ a: T; b?: U }`. Without this both collapse to a useless
      // `object`, which matters most for function-typed aliases
      // (EasingFunction, callbacks) and object-shaped type aliases.
      const declaration = type.declaration;
      const signature = declaration?.signatures?.[0];

      if (signature) {
        return [
          ...typeParameters(signature),
          punct('('),
          ...tokenizeParameters(signature),
          punct(') => '),
          ...tokenizeType(signature.type),
        ];
      }

      if (declaration?.children?.length) {
        const tokens: ApiToken[] = [punct('{ ')];
        declaration.children.forEach((child: DeclarationReflection, index: number) => {
          if (index > 0) {
            tokens.push(punct('; '));
          }

          tokens.push({ text: child.name, kind: 'name' });

          if (child.flags?.isOptional) {
            tokens.push(punct('?'));
          }

          tokens.push(punct(': '), ...tokenizeType(child.type ?? child.getSignature?.type));
        });
        tokens.push(punct(' }'));

        return tokens;
      }

      return [keyword(type.toString())];
    }
    case 'query':
      return [keyword('typeof'), punct(' '), typeToken(type.queryType?.name ?? 'unknown')];
    case 'typeOperator':
      return [keyword(type.operator), punct(' '), ...tokenizeType(type.target)];
    case 'conditional':
      return [
        ...tokenizeType(type.checkType),
        punct(' '),
        keyword('extends'),
        punct(' '),
        ...tokenizeType(type.extendsType),
        punct(' ? '),
        ...tokenizeType(type.trueType),
        punct(' : '),
        ...tokenizeType(type.falseType),
      ];
    case 'indexedAccess':
      return [...tokenizeType(type.objectType), punct('['), ...tokenizeType(type.indexType), punct(']')];
    default:
      // Preserve mapped types, template literals and predicates.
      return [keyword(type.toString())];
  }
};

const renderType = (type: SomeType | undefined): string => tokensToText(tokenizeType(type));

/** TypeScript adds rest arity only for a concrete tuple's required prefix. */
const restHasRequiredPrefix = (type: SomeType | undefined): boolean => {
  if (type?.type === 'typeOperator' && type.operator === 'readonly') {
    return restHasRequiredPrefix(type.target);
  }

  // Resolve only the alias shapes TypeDoc exposes. Unresolved references
  // cannot supply a concrete required prefix.
  if (type?.type === 'reference' && !type.refersToTypeParameter && type.reflection instanceof DeclarationReflection) {
    return restHasRequiredPrefix(type.reflection.type);
  }

  const first = type?.type === 'tuple' ? type.elements[0] : undefined;

  return (
    first !== undefined && first.type !== 'rest' && first.type !== 'optional' && !(first.type === 'namedTupleMember' && first.isOptional)
  );
};

interface ParameterContract {
  name: string;
  tokens: ApiToken[];
  optional: boolean;
  rest: boolean;
}

const parameterContracts = (signature: SignatureReflection): ParameterContract[] => {
  const parameters = signature.parameters ?? [];
  const lastRequired = parameters.findLastIndex(
    parameter =>
      !parameter.flags.isOptional &&
      parameter.defaultValue === undefined &&
      (!parameter.flags.isRest || restHasRequiredPrefix(parameter.type)),
  );

  return parameters.map((parameter: ParameterReflection, index: number) => {
    const defaulted = parameter.defaultValue !== undefined;
    const optional = parameter.flags.isOptional || (defaulted && index > lastRequired);
    let tokens = tokenizeType(parameter.type);

    // A default before a required argument accepts undefined, but its position
    // cannot be omitted. TypeDoc exposes the initializer separately from flags.
    if (defaulted && !optional) {
      const types = parameter.type?.type === 'union' ? parameter.type.types : parameter.type ? [parameter.type] : [];

      if (!types.some(type => type.type === 'intrinsic' && ['any', 'unknown', 'undefined'].includes(type.name))) {
        const members = types.map(type => {
          const member = tokenizeType(type);

          return type.needsParenthesis(TypeContext.unionElement) ? [punct('('), ...member, punct(')')] : member;
        });
        members.push([keyword('undefined')]);
        tokens = joinTokenGroups(sortUnionMembers(members, tokensToText), ' | ');
      }
    }

    return { name: parameter.name, tokens, optional, rest: parameter.flags.isRest };
  });
};

const tokenizeParameters = (signature: SignatureReflection): ApiToken[] =>
  joinTokenGroups(
    parameterContracts(signature).map(parameter => [
      ...(parameter.rest ? [punct('...')] : []),
      { text: parameter.name, kind: 'param' },
      ...(parameter.optional ? [punct('?')] : []),
      punct(': '),
      ...parameter.tokens,
    ]),
    ', ',
  );

interface ExtractedParam {
  name: string;
  type: string;
  optional: boolean;
}

const extractParams = (signature: SignatureReflection): ExtractedParam[] =>
  parameterContracts(signature).map(parameter => ({
    name: parameter.name,
    type: tokensToText(parameter.tokens),
    optional: parameter.optional,
  }));

/** Tokenized `name(params): Return` for a constructor/method signature. */
const tokenizeSignature = (name: string, signature: SignatureReflection, optional = false): ApiToken[] => {
  const tokens: ApiToken[] = [name === 'new' ? keyword('new') : { text: name, kind: 'name' }];

  if (optional) {
    tokens.push(punct('?'));
  }

  tokens.push(
    ...typeParameters(signature),
    punct('('),
    ...tokenizeParameters(signature),
    punct(')'),
    punct(': '),
    ...tokenizeType(signature.type),
  );

  return tokens;
};

/** Tokenized `name: Type` for a property/event member (optional adds `?`). */
const tokenizeValue = (name: string, type: SomeType | undefined, optional = false): ApiToken[] => [
  { text: name, kind: 'name' },
  ...(optional ? [punct('?')] : []),
  punct(': '),
  ...tokenizeType(type),
];

const resolvePropertyType = (member: DeclarationReflection): SomeType | undefined => member.type ?? member.getSignature?.type;

const resolvePropertyComment = (member: DeclarationReflection): Comment | undefined => member.comment ?? member.getSignature?.comment;

/**
 * Members of an object-literal `const` - `export const MathUtils = { ... }`,
 * whose TypeDoc type is an inline reflection carrying the literal's children.
 * Empty for every other shape, which is what separates a namespace-like const
 * from a plain one.
 */
const objectLiteralMembers = (type: SomeType | undefined): DeclarationReflection[] =>
  type?.type === 'reflection' ? (type.declaration.children ?? []) : [];

/**
 * A member's JSDoc summary as a single-line description for the row cell.
 * Collapses multi-line comments to one line and strips inline-code backticks
 * (they would render as literal text inside the description cell). No MDX
 * escaping is needed - the value is stored in JSON and rendered as text.
 */
const toMemberDescription = (comment: Comment | undefined): string => {
  const raw = renderComment(comment);

  if (!raw) {
    return '';
  }

  return toSingleLine(raw).replaceAll('`', '');
};

/** A constructor/method member: structured params + a concrete return type. */
export const buildCallableMember = (
  name: string,
  signature: SignatureReflection,
  fallbackComment: Comment | undefined,
  optional = false,
): ApiMember => {
  const tokens = tokenizeSignature(name, signature, optional);

  return {
    name,
    signature: tokensToText(tokens),
    signatureTokens: tokens,
    params: extractParams(signature),
    returnType: renderType(signature.type),
    description: toMemberDescription(signature.comment ?? fallbackComment),
  };
};

/** A property/event member: no params, no return type. Takes the raw type node. */
const buildValueMember = (name: string, typeNode: SomeType | undefined, comment: Comment | undefined, optional = false): ApiMember => {
  const tokens = tokenizeValue(name, typeNode, optional);

  return {
    name,
    signature: tokensToText(tokens),
    signatureTokens: tokens,
    params: [],
    returnType: null,
    description: toMemberDescription(comment),
  };
};

/** Wrap ordered members into a section with a slug id derived from the title. */
const toMemberSection = (title: string, members: ApiMember[]): ApiSection => ({
  id: toAnchor(title),
  title,
  members,
  paragraphs: [],
  importLine: null,
  sourceLink: null,
});

interface ReflectionBody {
  sections: ApiSection[];
  counts: ApiCounts;
  memberCount: number;
}

const renderClassMembers = (reflection: DeclarationReflection): ReflectionBody => {
  const children = (reflection.children ?? []).filter(child => !child.flags.isPrivate && !child.name.startsWith('_'));
  const constructors = children.filter((child: DeclarationReflection) => (child.kind & ReflectionKind.Constructor) > 0);
  const methods = children.filter((child: DeclarationReflection) => (child.kind & ReflectionKind.Method) > 0);
  // Include both Property (1024) and Accessor (262144 - getter/setter) kinds so
  // TypeScript getters like currentScene, scenes, angle, length appear in docs.
  const properties = children.filter(
    (child: DeclarationReflection) =>
      !child.name.startsWith('_') && ((child.kind & ReflectionKind.Property) > 0 || (child.kind & 262144) > 0),
  );
  const events = properties.filter(
    (property: DeclarationReflection) => property.name.startsWith('on') && renderType(resolvePropertyType(property)).startsWith('Signal<'),
  );
  const plainProperties = properties.filter((property: DeclarationReflection) => !events.includes(property));

  const constructorMembers = reflection.flags.isAbstract
    ? []
    : constructors
        .filter(ctor => !ctor.flags.isProtected)
        .flatMap((ctor: DeclarationReflection) =>
          (ctor.signatures ?? []).map((signature: SignatureReflection) => buildCallableMember('new', signature, ctor.comment)),
        );

  const qualify = (child: DeclarationReflection, member: ApiMember): ApiMember => {
    const modifiers = [
      ...(child.flags.isProtected ? ['protected'] : []),
      ...(child.flags.isStatic ? ['static'] : []),
      ...(child.flags.isReadonly || (child.getSignature && !child.setSignature) ? ['readonly'] : []),
    ];
    const signatureTokens = [...modifiers.flatMap(value => [keyword(value), punct(' ')]), ...member.signatureTokens];

    return { ...member, signatureTokens, signature: tokensToText(signatureTokens) };
  };

  const methodMembers = methods.flatMap((method: DeclarationReflection) =>
    (method.signatures ?? []).map((signature: SignatureReflection) =>
      qualify(method, buildCallableMember(method.name, signature, method.comment, Boolean(method.flags?.isOptional))),
    ),
  );
  const propertyMembers = plainProperties.map((property: DeclarationReflection) =>
    qualify(
      property,
      buildValueMember(property.name, resolvePropertyType(property), resolvePropertyComment(property), Boolean(property.flags?.isOptional)),
    ),
  );
  const eventMembers = events.map((event: DeclarationReflection) =>
    qualify(
      event,
      buildValueMember(event.name, resolvePropertyType(event), resolvePropertyComment(event), Boolean(event.flags?.isOptional)),
    ),
  );

  const sections: ApiSection[] = [];

  if (constructorMembers.length > 0) {
    sections.push(toMemberSection('Constructors', constructorMembers));
  }

  if (methodMembers.length > 0) {
    sections.push(toMemberSection('Methods', methodMembers));
  }

  if (propertyMembers.length > 0) {
    sections.push(toMemberSection('Properties', propertyMembers));
  }

  if (eventMembers.length > 0) {
    sections.push(toMemberSection('Events', eventMembers));
  }

  const counts: ApiCounts = {
    constructors: constructorMembers.length,
    methods: methodMembers.length,
    properties: propertyMembers.length,
    events: eventMembers.length,
  };

  return {
    sections,
    counts,
    memberCount: counts.constructors + counts.methods + counts.properties + counts.events,
  };
};

const EMPTY_COUNTS: ApiCounts = { constructors: 0, methods: 0, properties: 0, events: 0 };

/**
 * Sections for an object-literal `const` (MathUtils, Collision, ...): its
 * function members render as Methods, its value members as Properties.
 */
const buildObjectSections = (declarationMembers: readonly DeclarationReflection[]): ReflectionBody => {
  const children = declarationMembers.filter((child: DeclarationReflection) => !child.name.startsWith('_'));
  const methods = children.filter((child: DeclarationReflection) => (child.signatures?.length ?? 0) > 0);
  const values = children.filter((child: DeclarationReflection) => (child.signatures?.length ?? 0) === 0);
  const methodMembers = methods.flatMap((method: DeclarationReflection) =>
    (method.signatures ?? []).map((signature: SignatureReflection) => buildCallableMember(method.name, signature, method.comment)),
  );
  const valueMembers = values.map((value: DeclarationReflection) =>
    buildValueMember(value.name, value.type ?? value.getSignature?.type, value.comment, Boolean(value.flags?.isOptional)),
  );
  const sections: ApiSection[] = [];

  if (methodMembers.length > 0) {
    sections.push(toMemberSection('Methods', methodMembers));
  }

  if (valueMembers.length > 0) {
    sections.push(toMemberSection('Properties', valueMembers));
  }

  return {
    sections,
    counts: { constructors: 0, methods: methodMembers.length, properties: valueMembers.length, events: 0 },
    memberCount: methodMembers.length + valueMembers.length,
  };
};

const renderReflectionBody = (reflection: DeclarationReflection): ReflectionBody => {
  if (isNamespace(reflection.kind)) {
    const members = (reflection.children ?? []).map(child => {
      const tokens = [
        typeToken(child.name),
        ...typeParameters(child),
        punct(' = '),
        ...tokenizeType(child.type ?? new ReflectionType(child)),
      ];

      return {
        name: child.name,
        signatureTokens: tokens,
        signature: tokensToText(tokens),
        params: [],
        returnType: null,
        description: toMemberDescription(child.comment),
      };
    });

    return { sections: [toMemberSection('Types', members)], counts: EMPTY_COUNTS, memberCount: members.length };
  }

  if (isEnum(reflection.kind)) {
    const members = (reflection.children ?? []).map((member: DeclarationReflection): ApiMember => ({
      name: member.name,
      signature: member.name,
      signatureTokens: [{ text: member.name, kind: 'name' }],
      params: [],
      returnType: null,
      description: toMemberDescription(member.comment),
    }));

    return {
      sections: members.length > 0 ? [toMemberSection('Members', members)] : [],
      counts: EMPTY_COUNTS,
      memberCount: members.length,
    };
  }

  // Interfaces expose the same member shapes as classes (methods, properties,
  // optional members) - the class renderer handles them directly.
  if (isClass(reflection.kind) || isInterface(reflection.kind)) {
    return renderClassMembers(reflection);
  }

  // Type aliases have no members; show their definition as a single tokenized
  // row so its component types cross-link like any other signature.
  // An object-literal const documents like a namespace of members.
  if (isVariable(reflection.kind) && objectLiteralMembers(reflection.type).length > 0) {
    return buildObjectSections(objectLiteralMembers(reflection.type));
  }

  if (isTypeAlias(reflection.kind)) {
    const definitionTokens = [
      keyword('type'),
      punct(' '),
      typeToken(reflection.name),
      ...typeParameters(reflection),
      punct(' = '),
      ...tokenizeType(reflection.type),
    ];
    const definitionMember: ApiMember = {
      name: reflection.name,
      signature: tokensToText(definitionTokens),
      signatureTokens: definitionTokens,
      params: [],
      returnType: null,
      description: '',
    };

    return {
      sections: [
        {
          id: 'definition',
          title: 'Definition',
          members: [definitionMember],
          paragraphs: [],
          importLine: null,
          sourceLink: null,
        },
      ],
      counts: EMPTY_COUNTS,
      memberCount: 0,
    };
  }

  return { sections: [], counts: EMPTY_COUNTS, memberCount: 0 };
};

const MODIFIER_TAGS: Array<`@${string}`> = [
  '@stable',
  '@advanced',
  '@override',
  '@internal',
  '@alpha',
  '@beta',
  '@experimental',
  '@virtual',
  '@readonly',
  '@sealed',
  '@abstract',
  '@public',
  '@protected',
  '@private',
];

interface EmitOptions {
  /** Force a fixed import path (extension packages). When unset, derive from source. */
  importPathOverride?: string;
  /** Force a fixed subsystem (extension packages). When unset, guess from source. */
  subsystemOverride?: Subsystem;
  /** A same-named namespace reflection whose constants merge onto this page. */
  mergeNamespace?: DeclarationReflection;
  /** A value exported alongside a type, such as the PhysicsBody3D constructor. */
  mergeValue?: DeclarationReflection;
}

const declarationMember = (reflection: DeclarationReflection): ApiMember => {
  const tokens = [
    ...(reflection.flags.isAbstract ? [keyword('abstract ')] : []),
    keyword(toApiKind(reflection.kind)),
    punct(' '),
    typeToken(reflection.name),
    ...typeParameters(reflection),
    ...(reflection.extendedTypes?.length ? [punct(' extends '), ...joinTokenGroups(reflection.extendedTypes.map(tokenizeType), ', ')] : []),
    ...(reflection.implementedTypes?.length
      ? [punct(' implements '), ...joinTokenGroups(reflection.implementedTypes.map(tokenizeType), ', ')]
      : []),
  ];

  return { name: reflection.name, signature: tokensToText(tokens), signatureTokens: tokens, params: [], returnType: null, description: '' };
};

const emitReflection = (reflection: DeclarationReflection, pages: Pages, options: EmitOptions): void => {
  const source = reflection.sources?.[0];
  const sourcePath = source?.fileName ? normalizePath(source.fileName) : undefined;

  const subsystem = sourcePath?.startsWith('src/core/extensions/')
    ? 'extensions'
    : sourcePath?.startsWith('src/vfx/particles/')
      ? 'particles'
      : (options.subsystemOverride ?? guessSubsystem(sourcePath ?? ''));
  const importPath = options.importPathOverride ?? '@codexo/exojs';
  const description = renderComment(reflection.comment);
  const tier: ApiTier = reflection.comment?.modifierTags?.has('@advanced') ? 'advanced' : 'stable';
  const { sections: memberSections, counts, memberCount } = renderReflectionBody(reflection);
  const kind = toApiKind(reflection.kind);

  // Core sources live under <repo>/src; package sources under <repo>/packages/<pkg>/src.
  // Prefer the package-relative form so extension source links resolve correctly.
  const sourceRelative = sourcePath
    ? (sourcePath.match(/(?:^|\/)(packages\/[^/]+\/src\/.*)$/)?.[1] ?? sourcePath.match(/(?:^|\/)(src\/.*)$/)?.[1])
    : undefined;
  // File links stay stable when unrelated edits shift the declaration.
  const sourceUrl = sourceRelative ? `https://github.com/Exoridus/ExoJS/blob/next/${sourceRelative}` : undefined;

  // The Import section carries the import statement plus the class-level
  // description (rendered as paragraphs); member sections follow; the Source
  // section, when present, carries the repo link. This mirrors exactly what
  // the API page rendered from the old MDX body, now as typed data.
  // A merged same-named namespace contributes a Constants section (e.g. the
  // GamepadButton.South / Pointer.X channel identifiers alongside the class).
  const constantsSection = options.mergeNamespace ? buildConstantsSection(options.mergeNamespace) : null;

  const value = options.mergeValue;
  const typeOnly =
    !value && (kind === 'interface' || kind === 'type' || isNamespace(reflection.kind) || (kind === 'enum' && reflection.flags.isConst));
  const paired = value?.type?.type === 'reflection' ? value.type.declaration : undefined;
  const constructors = (paired?.signatures ?? [])
    .filter(signature => signature.kind === ReflectionKind.ConstructorSignature)
    .map(signature => buildCallableMember('new', signature, value?.comment));
  const fields = paired?.children?.map(child => buildValueMember(child.name, child.type, child.comment)) ?? [];
  const sections: ApiSection[] = [
    {
      id: 'import',
      title: 'Import',
      members: [],
      paragraphs: [
        ...(description ? toParagraphs(description) : []),
        ...(value ? [`This import provides both the ${reflection.name} type and its runtime value.`] : []),
      ],
      importLine: `import${typeOnly ? ' type' : ''} { ${reflection.name} } from '${importPath}'`,
      sourceLink: null,
    },
    ...(reflection.extendedTypes?.length ||
    reflection.implementedTypes?.length ||
    ((isClass(reflection.kind) || isInterface(reflection.kind)) && reflection.typeParameters?.length)
      ? [toMemberSection('Declaration', [declarationMember(reflection)])]
      : []),
    ...(constructors.length ? [toMemberSection('Constructors', constructors)] : []),
    ...(fields.length ? [toMemberSection('Constants', fields)] : []),
    ...memberSections,
    ...(constantsSection ? [constantsSection] : []),
  ];

  if (sourceUrl && sourceRelative) {
    sections.push({
      id: 'source',
      title: 'Source',
      members: [],
      paragraphs: [],
      importLine: null,
      sourceLink: { label: sourceRelative, href: sourceUrl },
    });
  }

  const data: ApiSymbolData = {
    title: reflection.name,
    description:
      toSingleLine(
        description
          .replaceAll(/```[\s\S]*?```/gu, ' ')
          .replaceAll('`', '')
          .replaceAll('**', ''),
      ) || `${reflection.name} ${kind} exported from ${importPath}.`,
    symbol: reflection.name,
    kind,
    subsystem,
    importPath,
    tier,
    memberCount: memberCount + constructors.length + fields.length + (constantsSection?.members.length ?? 0),
    counts: { ...counts, constructors: counts.constructors + constructors.length },
    sections,
    ...(sourceRelative ? { sourcePath: sourceRelative } : {}),
    ...(sourceUrl ? { sourceUrl } : {}),
  };

  addPage(data, pages);
};

const addPage = (data: ApiSymbolData, pages: Pages): void => {
  const result = apiSymbolSchema.safeParse(data);

  if (!result.success) {
    throw new Error(`Generated API data for "${data.symbol}" is invalid:\n${result.error.toString()}`);
  }

  const members = data.sections
    .filter(section => section.id !== 'definition' && section.id !== 'declaration')
    .flatMap(section => section.members);

  if (
    members.length !== data.memberCount ||
    data.sections.some(section => section.members.some(member => tokensToText(member.signatureTokens) !== member.signature))
  ) {
    throw new Error(`Invalid API member count or signature for ${data.symbol}`);
  }

  pages.push(data);
};

/**
 * Collect documentable (class/enum) reflections from a converted project,
 * handling both shapes TypeDoc produces: multiple entry points nest symbols
 * under per-module children; a single entry point flattens them onto the
 * project root.
 */
const collectSymbols = (project: ProjectReflection): DeclarationReflection[] => {
  const out: DeclarationReflection[] = [];

  for (const child of project.children ?? []) {
    if (isDocumentableKind(child.kind)) {
      out.push(child);
    } else if (child.kind === ReflectionKind.Module && Array.isArray(child.children)) {
      for (const sub of child.children) {
        if (isDocumentableKind(sub.kind)) {
          out.push(sub);
        }
      }
    }
  }

  return out;
};

const isNamespace = (kind: ReflectionKind): boolean => (kind & ReflectionKind.Namespace) > 0;

/**
 * Collect top-level namespace reflections (flattening the single- vs
 * multi-entry-point shapes like collectSymbols). Several engine symbols are a
 * class merged with a same-named namespace holding channel/id constants
 * (GamepadButton.South, Pointer.X, ...); those constants are merged onto the
 * class page rather than emitted as a separate page.
 */
const collectNamespaces = (project: ProjectReflection): DeclarationReflection[] => {
  const out: DeclarationReflection[] = [];

  for (const child of project.children ?? []) {
    if (isNamespace(child.kind)) {
      out.push(child);
    } else if (Array.isArray(child.children) && (child.kind & ReflectionKind.Module) > 0) {
      for (const sub of child.children) {
        if (isNamespace(sub.kind)) {
          out.push(sub);
        }
      }
    }
  }

  return out;
};

/**
 * A "Constants" section from a namespace's members (each a named constant with
 * its type and JSDoc), reusing the value-member shape used for properties.
 */
const buildConstantsSection = (namespaceReflection: DeclarationReflection): ApiSection | null => {
  const members: ApiMember[] = (namespaceReflection.children ?? [])
    .filter((child: DeclarationReflection) => !child.name.startsWith('_'))
    .map((child: DeclarationReflection) => buildValueMember(child.name, child.type ?? child.getSignature?.type, child.comment));

  if (members.length === 0) {
    return null;
  }

  return { id: 'constants', title: 'Constants', members, paragraphs: [], importLine: null, sourceLink: null };
};

/** Collect top-level free function + variable reflections (flattened). */
const collectExtras = (project: ProjectReflection): DeclarationReflection[] => {
  const out: DeclarationReflection[] = [];

  for (const child of project.children ?? []) {
    if (isFunction(child.kind) || isVariable(child.kind)) {
      out.push(child);
    } else if (Array.isArray(child.children) && (child.kind & ReflectionKind.Module) > 0) {
      for (const sub of child.children) {
        if (isFunction(sub.kind) || isVariable(sub.kind)) {
          out.push(sub);
        }
      }
    }
  }

  return out;
};

/**
 * Emit one aggregate page collecting a package's free functions and simple
 * constants (the ones that aren't object-literal namespaces or class/interface
 * merges), so they are documented without spawning dozens of thin pages.
 */
const emitFunctionsPage = (
  functions: DeclarationReflection[],
  simpleVars: DeclarationReflection[],
  importPath: string,
  subsystem: Subsystem,
  pageSymbol: string,
  pages: Pages,
): void => {
  if (functions.length === 0 && simpleVars.length === 0) {
    return;
  }

  const functionMembers = functions
    .flatMap((fn: DeclarationReflection) =>
      (fn.signatures ?? []).map((signature: SignatureReflection) => buildCallableMember(fn.name, signature, fn.comment)),
    )
    .sort((a, b) => a.name.localeCompare(b.name, 'en'));
  const constMembers = simpleVars
    .map((v: DeclarationReflection) => buildValueMember(v.name, v.type ?? v.getSignature?.type, v.comment))
    .sort((a, b) => a.name.localeCompare(b.name, 'en'));

  const subject =
    functionMembers.length && constMembers.length ? 'Functions and constants' : functionMembers.length ? 'Functions' : 'Constants';
  const compiler = importPath.endsWith('/jsx-runtime') || importPath.endsWith('/jsx-dev-runtime');
  const sections: ApiSection[] = [
    {
      id: 'overview',
      title: 'Overview',
      members: [],
      paragraphs: [],
      importLine: `import { ${functionMembers[0]?.name ?? constMembers[0]?.name} } from '${importPath}'`,
      sourceLink: null,
    },
  ];

  if (functionMembers.length > 0) {
    sections.push(toMemberSection('Functions', functionMembers));
  }

  if (constMembers.length > 0) {
    sections.push(toMemberSection('Constants', constMembers));
  }

  const data: ApiSymbolData = {
    title:
      pageSymbol === 'Functions'
        ? 'Functions & Constants'
        : functionMembers.length
          ? pageSymbol
          : pageSymbol.replace(/ Functions$/u, ' Constants'),
    description: compiler
      ? `The automatic JSX transform imports these helpers from ${importPath}. For handwritten components, use @codexo/exojs/jsx.`
      : `${subject} exported from ${importPath}.`,
    symbol: pageSymbol,
    kind: 'namespace',
    subsystem,
    importPath,
    tier: 'stable',
    memberCount: functionMembers.length + constMembers.length,
    counts: { constructors: 0, methods: functionMembers.length, properties: constMembers.length, events: 0 },
    sections,
  };

  addPage(data, pages);
};

const prepare = async (entryPoints: readonly string[], tsconfig: string) => {
  const app = await Application.bootstrapWithPlugins({
    entryPoints: entryPoints.map(entry => toPosix(path.resolve(repoRoot, entry))),
    tsconfig: toPosix(path.resolve(repoRoot, tsconfig)),
    // Pin the source-path base to the repo root so every package reports
    // repo-relative file names (packages/<pkg>/src/...). Without this TypeDoc
    // infers a per-package base which can yield paths that miss the
    // sourceMarker filter and break source links.
    basePath: toPosix(repoRoot),
    excludeInternal: true,
    modifierTags: MODIFIER_TAGS,
  });

  const entries = app.getEntryPoints();

  if (!entries || entries.length !== entryPoints.length) {
    throw new Error(`Missing TypeDoc entry points for ${tsconfig}: ${entryPoints.join(', ')}`);
  }

  await app.initializeRepositories(entries);

  for (const program of new Set(entries.map(entry => entry.program))) {
    const errors = ts.getPreEmitDiagnostics(program);

    if (errors.length) {
      throw new Error(ts.formatDiagnostics(errors, { ...ts.sys, getCanonicalFileName: name => name, getNewLine: () => '\n' }));
    }
  }

  return { app, entries };
};

export const convertEntryPoints = async (entryPoints: readonly string[], tsconfig: string): Promise<ProjectReflection> => {
  const { app, entries } = await prepare(entryPoints, tsconfig);

  return app.converter.convert(entries);
};

const surfacePages = (project: ProjectReflection, pkg?: ApiSurface): Pages => {
  const pages: Pages = [];
  const namespaces = new Map(collectNamespaces(project).map(ns => [ns.name, ns]));
  const documentable = collectSymbols(project);
  const jsx = namespaces.get('JSX');

  if (jsx && pkg?.importPath === '@codexo/exojs/jsx') {
    documentable.push(jsx);
    namespaces.delete('JSX');
  }

  const names = new Set(documentable.map(reflection => reflection.name));
  const owned = (reflection: DeclarationReflection) =>
    !pkg ||
    (normalizePath(reflection.sources?.[0]?.fileName ?? '').includes(pkg.sourceMarker) &&
      !((pkg.importPath.endsWith('/jsx-runtime') || pkg.importPath.endsWith('/jsx-dev-runtime')) && reflection.name === 'Fragment'));
  const options = { importPathOverride: pkg?.importPath, subsystemOverride: pkg?.subsystem };

  // Merge partners share the declaration page. A package's re-exports of
  // foreign declarations must not create additional pages.
  const declarations = documentable.filter(owned);
  const exported = collectExtras(project).filter(owned);
  const values = new Map(exported.filter(entry => isVariable(entry.kind)).map(entry => [entry.name, entry]));
  const extras = exported.filter(entry => !names.has(entry.name));
  const objects = extras.filter(entry => isVariable(entry.kind) && objectLiteralMembers(entry.type).length > 0);
  const variables = extras.filter(entry => isVariable(entry.kind) && objectLiteralMembers(entry.type).length === 0);
  const functions = extras.filter(entry => isFunction(entry.kind));

  for (const reflection of declarations) {
    emitReflection(reflection, pages, {
      ...options,
      mergeNamespace: namespaces.get(reflection.name),
      mergeValue: values.get(reflection.name),
    });
  }

  for (const object of objects) {
    emitReflection(object, pages, options);
  }

  const title = pkg ? (pkg.functionsTitle ?? `${pkg.subsystem[0].toUpperCase()}${pkg.subsystem.slice(1)} Functions`) : 'Functions';
  const importPath = pkg?.importPath ?? '@codexo/exojs';
  emitFunctionsPage(functions, variables, importPath, pkg?.subsystem ?? 'core', title, pages);

  const expected = [...declarations, ...objects].map(entry => entry.name);
  const aggregated = [...functions.flatMap(fn => (fn.signatures ?? []).map(() => fn.name)), ...variables.map(entry => entry.name)];
  const actual = pages.filter(page => page.sections[0]?.id === 'import').map(page => page.symbol);
  const members = pages
    .filter(page => page.sections[0]?.id === 'overview')
    .flatMap(page => page.sections.flatMap(section => section.members.map(member => member.name)));

  if (
    !pages.length ||
    JSON.stringify(expected.sort()) !== JSON.stringify(actual.sort()) ||
    JSON.stringify(aggregated.sort()) !== JSON.stringify(members.sort())
  ) {
    throw new Error(`Incomplete API conversion for ${importPath}`);
  }

  return pages;
};

const core = ['src/index.ts'];
type Surfaces = Record<string, Pages>;

interface CachedProject {
  files: string[];
  surfaces: Surfaces;
  hash: string;
}

const generatePages = async (clean: boolean) => {
  const inputs = apiInputs(repoRoot);
  const surfaces: Surfaces = {};
  const updates = new Map<string, string>();

  // A single compiler program per config, with separate TypeDoc projects so
  // each subpath retains its own re-exports, merged symbols and source paths.
  for (const config of new Set(SURFACES.map(pkg => pkg.tsconfig))) {
    const packages = SURFACES.filter(pkg => pkg.tsconfig === config);
    const isCore = config === 'tsconfig.json';
    const paths = [...(isCore ? core : []), ...packages.map(pkg => pkg.entryPoint)];
    const file = path.join(cache, config.replaceAll('/', '-'));
    const checksum = (files: string[], data: Surfaces) =>
      createHash('sha256').update(inputs.fingerprint(files)).update(JSON.stringify(data)).digest('hex');

    if (!clean) {
      let previous: CachedProject | undefined;

      try {
        previous = JSON.parse(readFileSync(file, 'utf8'));
      } catch {
        // Missing and truncated cache entries are both misses.
      }

      if (previous && Array.isArray(previous.files) && previous.surfaces && previous.hash === checksum(previous.files, previous.surfaces)) {
        Object.assign(surfaces, previous.surfaces);
        continue;
      }
    }

    const { app, entries } = await prepare(paths, config);
    const byPath = new Map(entries.map(entry => [toPosix(path.relative(repoRoot, entry.sourceFile.fileName)), entry]));
    const group: Surfaces = {};

    if (isCore) {
      group.core = surfacePages(app.converter.convert(core.map(name => byPath.get(name)!)));
    }

    for (const pkg of packages) {
      group[pkg.entryPoint] = surfacePages(app.converter.convert([byPath.get(pkg.entryPoint)!]), pkg);
    }

    Object.assign(surfaces, group);

    if (!clean) {
      const programs = new Set(entries.map(entry => entry.program));
      const files = [
        ...new Set(
          [...programs].flatMap(program => program.getSourceFiles().map(source => toPosix(path.relative(repoRoot, source.fileName)))),
        ),
      ]
        .filter(name => inputs.sources.has(name))
        .sort();
      updates.set(file, JSON.stringify({ files, surfaces: group, hash: checksum(files, group) }));
    }
  }

  if (!clean) {
    if (apiInputs(repoRoot).key !== inputs.key) {
      throw new Error('API inputs changed during generation. Retry with a consistent source tree.');
    }

    for (const [file, contents] of updates) {
      publish(file, contents);
    }

    console.log(`[api] Converted ${updates.size} TypeScript projects`);
  }

  // Allocate collisions in the original entry-point order, independently of
  // compiler grouping, cache hits and filesystem traversal.
  const pages = new Map<string, ApiSymbolData>();

  for (const name of ['core', ...SURFACES.map(pkg => pkg.entryPoint)]) {
    for (const data of surfaces[name]) {
      const baseSlug = slugify(data.symbol);
      let slug = baseSlug;
      let suffix = 2;

      while (pages.has(slug)) {
        slug = `${baseSlug}-${suffix}`;
        suffix += 1;
      }

      if (!/^[a-z0-9-]+$/.test(slug) || slug === 'all') {
        throw new Error(`Invalid API slug: ${slug}`);
      }

      pages.set(slug, data);
    }
  }

  return Object.fromEntries([...pages.keys()].sort().map(slug => [slug, pages.get(slug)]));
};

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const pages = await generatePages(process.argv.includes('--clean'));
  writeFileSync(path.join(cache, 'candidate.json'), JSON.stringify(pages));
}

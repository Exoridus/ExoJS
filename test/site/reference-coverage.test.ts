import { describe, expect, it } from 'vitest';

import { API_SUBSYSTEM_ORDER } from '../../site/src/lib/api-reference';
import { apiPages } from './generated-api';

describe('public reference', () => {
  it('gives every navigation group content without changing ownership', () => {
    const groups = new Set(Object.values(apiPages).map(page => page.subsystem));
    expect(API_SUBSYSTEM_ORDER.filter(group => !groups.has(group))).toEqual([]);
    expect(apiPages.extension).toMatchObject({ subsystem: 'extensions', importPath: '@codexo/exojs' });
    expect(apiPages['particle-system']).toMatchObject({ subsystem: 'particles', importPath: '@codexo/exojs/vfx' });
    expect(apiPages['exo-canvas-props'].importPath).toBe('@codexo/exojs-react');
    expect(apiPages['fbx-model']).toMatchObject({ subsystem: 'spatial', importPath: '@codexo/exojs/fbx' });
    expect(apiPages['fbx-document'].sections[0].importLine).toContain("import type { FbxDocument } from '@codexo/exojs/fbx/formats'");
  });

  it('distinguishes authoring types, compiler helpers, static methods and inheritance', () => {
    expect(apiPages['physics-body3-d'].sections[0].importLine).toContain('import { PhysicsBody3D }');
    expect(apiPages['physics-body3-d'].counts.constructors).toBe(1);
    expect(
      apiPages['tile-property-kind'].sections
        .find(section => section.id === 'constants')
        ?.members.some(member => member.name === 'ObjectRef'),
    ).toBe(true);
    expect(apiPages.jsx.sections[0].importLine).toContain("import type { JSX } from '@codexo/exojs/jsx'");
    expect(apiPages['jsx-runtime-functions'].sections.flatMap(section => section.members.map(member => member.name))).toEqual([
      'jsx',
      'jsxs',
    ]);
    expect(apiPages['jsx-development-runtime-functions'].sections[0].importLine).toContain('jsxDEV');
    const signatures = (slug: string) => apiPages[slug].sections.flatMap(section => section.members.map(member => member.signature));
    expect(signatures('sprite')).toContain('class Sprite extends Drawable');
    expect(signatures('spatial-fbx-formats-functions')).toContain('FBX_KTIME_PER_SECOND: 46186158000n');
    expect(signatures('vector').filter(signature => /^(?:static )?add\(/u.test(signature))).toHaveLength(2);
    expect(signatures('vector').some(signature => signature.startsWith('static add('))).toBe(true);
    expect(signatures('application').some(signature => signature.startsWith('class Application<Registry extends'))).toBe(true);
  });

  it('keeps declarations out of member counts', () => {
    const invalid = Object.entries(apiPages).filter(([, page]) => {
      const members = page.sections
        .filter(section => !['declaration', 'definition'].includes(section.id))
        .flatMap(section => section.members);

      return !page.description || page.memberCount !== members.length || !page.sections[0].importLine;
    });
    expect(invalid.map(([slug]) => slug)).toEqual([]);
  });
});

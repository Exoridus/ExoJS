// @vitest-environment node
import { runInNewContext } from 'node:vm';

import * as skeletonRuntime from '@codexo/exojs/skeleton';
import * as spineRuntime from '@codexo/exojs/skeleton/spine';
import ts from 'typescript';
import { expect, it } from 'vitest';

import {
  withWorkspaceSkeleton,
  workspaceSkeletonMarker,
  workspaceSkeletonPath,
  workspaceSkeletonSource,
} from '../../site/scripts/workspace-skeleton-fixture';
import { compileProjectSources, projectModuleSpecifier } from '../../site/src/lib/playground-compiler';
import { exportProjectArchive, getProjectPackageDependencies, importProjectArchive } from '../../site/src/lib/project-archive';
import { createProject } from '../../site/src/lib/project-files';

const main = `import { Application, Scene } from '@codexo/exojs';
class Demo extends Scene {}
const app = new Application({ scenes: { Demo } });
await app.start(Demo);`;

it('executes the authored Spine helper against both real skeleton entry points', () => {
  const exports: { createWorkspaceSkeleton?: () => skeletonRuntime.Skeleton } = {};
  const source = ts.transpileModule(workspaceSkeletonSource, {
    compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.CommonJS },
  }).outputText;

  runInNewContext(source, {
    exports,
    require: (specifier: string) => {
      if (specifier === '@codexo/exojs/skeleton') {
        return skeletonRuntime;
      }

      if (specifier === '@codexo/exojs/skeleton/spine') {
        return spineRuntime;
      }

      throw new Error(`Unexpected fixture dependency: ${specifier}`);
    },
  });
  const skeleton = exports.createWorkspaceSkeleton!();
  const socket = skeleton.attach('tip');

  skeleton.updatePose();
  expect(skeleton).toBeInstanceOf(skeletonRuntime.Skeleton);
  expect({ bones: skeleton.bones.length, x: socket.x, y: socket.y }).toEqual(workspaceSkeletonMarker);
  skeleton.destroy();
});

it('compiles relative project modules while preserving the two public skeleton imports', async () => {
  const result = await compileProjectSources(
    'src/main.ts',
    [
      { path: 'src/main.ts', source: withWorkspaceSkeleton(main) },
      { path: workspaceSkeletonPath, source: workspaceSkeletonSource },
    ],
    {},
    async file => ts.transpileModule(file.source, { compilerOptions: { module: ts.ModuleKind.ESNext } }).outputText,
  );

  expect(result.modules['src/main.ts']).toContain(projectModuleSpecifier(workspaceSkeletonPath));
  expect(result.modules[workspaceSkeletonPath]).toContain("from '@codexo/exojs/skeleton'");
  expect(result.modules[workspaceSkeletonPath]).toContain("from '@codexo/exojs/skeleton/spine'");
  expect(Object.keys(result.modules)).toHaveLength(2);
});

it('round-trips both skeleton imports and the relative helper with Core as their sole package dependency', async () => {
  const project = createProject({
    name: 'Skeleton workspace',
    engine: { versionId: '0.20.0', packageVersion: '0.20.0', sourceSha: 'fixture' },
    entryPath: 'src/main.ts',
    files: {
      'src/main.ts': { kind: 'text', content: withWorkspaceSkeleton(main) },
      [workspaceSkeletonPath]: { kind: 'text', content: workspaceSkeletonSource },
    },
  });

  expect(getProjectPackageDependencies(project)).toEqual(['@codexo/exojs']);
  const imported = await importProjectArchive(await exportProjectArchive(project));

  expect(imported.files).toEqual(project.files);
  expect(imported.entryPath).toBe('src/main.ts');
  expect(getProjectPackageDependencies(imported)).toEqual(['@codexo/exojs']);
});

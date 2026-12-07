import { exportProjectArchive, getProjectPackageDependencies } from './project-archive';
import type { PlaygroundProject } from './project-types';
import { siteBuild } from './site-build-info';
import { buildPublicUrl } from './url-builder';

export const downloadProject = async (project: PlaygroundProject, recoveryOnly = false): Promise<void> => {
  const packageArchives: Record<string, Blob> = {};
  const dependencies = getProjectPackageDependencies(project);
  const bundled = dependencies.filter(
    name => project.engine.versionId === 'current' || name === '@codexo/exojs-demo-assets' || name === '@codexo/exojs-build',
  );

  if (bundled.length && !recoveryOnly) {
    const response = await fetch(buildPublicUrl('vendor/project-packages.json'));

    if (!response.ok) {
      throw new Error('The packages for this build are unavailable. Download a recovery archive or retry the export.');
    }

    const manifest = (await response.json()) as {
      sourceSha: string;
      packages: Record<string, { path: string; bytes: number; sha256: string; engineRange?: string }>;
    };

    if (
      project.engine.versionId === 'current' &&
      (manifest.sourceSha !== project.engine.sourceSha || manifest.sourceSha !== siteBuild.sourceSha)
    ) {
      throw new Error(
        'This project belongs to another Next build. Download a recovery archive, or duplicate it for this build before exporting a runnable project.',
      );
    }

    for (const name of bundled) {
      const entry = manifest.packages[name];

      if (!entry || !/^vendor\/project-packages\/[\w.-]+\.tgz$/.test(entry.path)) {
        throw new Error(`The matching package archive for ${name} is unavailable. Download a recovery archive to retain the source.`);
      }

      if (project.engine.versionId !== 'current' && entry.engineRange) {
        const compatible = entry.engineRange.split('||').some(range => {
          const requirement = range.trim();
          const line = /^(\d+)\.(\d+)\.x$/.exec(requirement);

          return line ? project.engine.packageVersion.startsWith(`${line[1]}.${line[2]}.`) : requirement === project.engine.packageVersion;
        });

        if (!compatible) {
          throw new Error(
            `${name} in this site's catalog requires ExoJS ${entry.engineRange}. This project uses ${project.engine.packageVersion}. Remove the incompatible dependency or download a recovery archive.`,
          );
        }
      }

      const archive = await fetch(buildPublicUrl(entry.path));

      if (!archive.ok) {
        throw new Error(`Could not download ${name} (${archive.status}). Retry or download a recovery archive.`);
      }

      const blob = await archive.blob();
      const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
      const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');

      if (blob.size !== entry.bytes || hash !== entry.sha256) {
        throw new Error(`The package archive for ${name} does not match this site's manifest. Retry the export.`);
      }

      packageArchives[name] = blob;
    }
  }

  const blob = await exportProjectArchive(project, { packageArchives, recoveryOnly });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `${project.name.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-|-$/g, '') || 'exo-project'}${recoveryOnly ? '-recovery' : ''}.zip`;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
};

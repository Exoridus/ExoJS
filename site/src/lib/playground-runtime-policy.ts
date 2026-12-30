import type { ProjectEngine } from './project-types';
import { siteBuild, type SiteBuildInfo } from './site-build-info';

/** A Playground always uses the complete runtime shipped in its deployment. */
export const isDeployedRuntime = (version: string | null | undefined, build: SiteBuildInfo = siteBuild): boolean =>
  !version || version === 'current' || (build.channel === 'stable' && version === build.packageVersion);

export const isProjectRuntimeCompatible = (engine: ProjectEngine, build: SiteBuildInfo = siteBuild): boolean => {
  if (!isDeployedRuntime(engine.versionId, build)) {
    return false;
  }

  return (
    engine.packageVersion === build.packageVersion &&
    (engine.versionId === 'current'
      ? engine.sourceSha === build.sourceSha
      : engine.sourceSha === build.sourceSha || engine.sourceSha === `v${build.packageVersion}`)
  );
};

export const releaseArtifactHref = (version: string): string =>
  /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version)
    ? `https://github.com/Exoridus/ExoJS/releases/tag/v${version}`
    : 'https://github.com/Exoridus/ExoJS/releases';

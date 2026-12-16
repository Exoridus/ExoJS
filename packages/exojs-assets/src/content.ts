export interface ContentFile {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly provenance: string;
}

export interface ContentEntry extends ContentFile {
  readonly category: string;
  readonly key: string;
  readonly title: string;
  readonly type: string;
  readonly format: string;
  readonly description?: string;
  readonly preview?: string;
  readonly transitive?: readonly string[];
  readonly media?: {
    readonly fixture?: string;
    readonly width?: number;
    readonly height?: number;
    readonly durationSeconds?: number;
    readonly video?: { readonly width?: number; readonly height?: number; readonly codec?: string };
  };
}

export interface ContentManifest {
  readonly schemaVersion: 2;
  readonly entries: readonly ContentEntry[];
  readonly files: readonly ContentFile[];
  readonly provenance: Readonly<
    Record<
      string,
      {
        readonly title: string;
        readonly author: string;
        readonly license: string;
        readonly licenseUrl: string;
        readonly source: string;
        readonly attribution?: string;
        readonly note?: string;
        readonly licenseFile?: string;
      }
    >
  >;
}

/** Includes transitive resource paths and original license notices for a set of asset paths. */
export const selectContent = (manifest: ContentManifest, paths: Iterable<string>): ContentFile[] => {
  const byEntry = new Map(manifest.entries.map(entry => [entry.path, entry]));
  const byFile = new Map(manifest.files.map(file => [file.path, file]));
  const selected = new Set(paths);

  for (const path of [...selected]) {
    for (const dependency of byEntry.get(path)?.transitive ?? []) {
      selected.add(dependency);
    }
  }

  for (const path of [...selected]) {
    const file = byFile.get(path);

    if (file === undefined) {
      throw new Error(`Asset path is absent from the content manifest: ${path}`);
    }

    const license = manifest.provenance[file.provenance]?.licenseFile;

    if (license !== undefined) {
      selected.add(license);
    }
  }

  return manifest.files.filter(file => selected.has(file.path));
};

export const contentAttribution = (manifest: ContentManifest, files: readonly ContentFile[]): string => {
  const provenance = new Set(files.map(file => file.provenance));

  return [
    'ExoJS asset attribution',
    '',
    ...[...provenance].flatMap(id => {
      const record = manifest.provenance[id];

      if (record === undefined) {
        throw new Error(`Asset provenance is absent from the content manifest: ${id}`);
      }

      return [
        record.title,
        `Author: ${record.author}`,
        `License: ${record.license} (${record.licenseUrl})`,
        `Source: ${record.source}`,
        ...(record.attribution === undefined ? [] : [record.attribution]),
        ...(record.note === undefined ? [] : [record.note]),
        '',
      ];
    }),
  ].join('\n');
};

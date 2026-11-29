// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  addProjectFolder,
  createProject,
  deleteProjectFile,
  deleteProjectFolder,
  duplicateProject,
  projectTextFiles,
  putProjectFile,
  renameProjectFile,
  renameProjectFolder,
  validateProject,
  validateProjectPath,
} from '../../site/src/lib/project-files';

const fixture = () =>
  createProject({
    name: 'First scene',
    engine: { versionId: 'current', packageVersion: '0.20.0', sourceSha: 'next-sha' },
    entryPath: 'src/main.ts',
    files: {
      'src/main.ts': { kind: 'text', content: 'import { value } from "./value";\nconsole.log(value);' },
      'src/value.ts': { kind: 'text', content: 'export const value = 7;' },
    },
  });

describe('project file ownership and path safety', () => {
  it.each([
    '../outside.ts',
    '/absolute.ts',
    'C:/drive.ts',
    'src\\main.ts',
    'src/../main.ts',
    'src//main.ts',
    'src/./main.ts',
    '__proto__/x.ts',
    '.GIT/config',
    'NODE_MODULES/package/index.ts',
    'src/main.ts?x',
    'src/main.ts#x',
    'src/\u0000x.ts',
  ])('rejects unsafe path %s', path => {
    expect(() => validateProjectPath(path)).toThrow();
  });

  it('creates detached snapshots and keeps text files in compiler-friendly path order', () => {
    const project = fixture();
    const file = { kind: 'text' as const, content: 'export const extra = 1;' };
    const next = putProjectFile(project, 'src/extra.ts', file);
    file.content = 'changed outside';
    expect(next.files['src/extra.ts']).toEqual({ kind: 'text', content: 'export const extra = 1;' });
    expect(project.files['src/extra.ts']).toBeUndefined();
    expect(projectTextFiles(next).map(file => file.path)).toEqual(['src/extra.ts', 'src/main.ts', 'src/value.ts']);
  });

  it('moves entry, tabs and view state with a renamed file without silently rewriting source', () => {
    const project = fixture();
    project.openFiles = ['src/main.ts', 'src/value.ts'];
    project.viewStates = { 'src/main.ts': { cursor: 7 } };
    const next = renameProjectFile(project, 'src/main.ts', 'src/start.ts');
    expect(next.entryPath).toBe('src/start.ts');
    expect(next.activeFile).toBe('src/start.ts');
    expect(next.openFiles).toEqual(['src/start.ts', 'src/value.ts']);
    expect(next.viewStates).toEqual({ 'src/start.ts': { cursor: 7 } });
    expect(next.files['src/start.ts']).toEqual(project.files['src/main.ts']);
    expect(project.files['src/main.ts']).toBeDefined();
    expect(() => renameProjectFile(project, 'src/main.ts', 'src/value.ts')).toThrow();
    expect(() => deleteProjectFile(project, 'src/main.ts')).toThrow();
  });

  it('closes a deleted tab and restores the entry as the active file', () => {
    const project = fixture();
    project.activeFile = 'src/value.ts';
    project.openFiles.push('src/value.ts');
    project.viewStates['src/value.ts'] = { line: 4 };
    const next = deleteProjectFile(project, 'src/value.ts');
    expect(next.activeFile).toBe('src/main.ts');
    expect(next.openFiles).toEqual(['src/main.ts']);
    expect(next.viewStates['src/value.ts']).toBeUndefined();
  });

  it('preserves empty folders and moves a folder atomically with its files', () => {
    const project = addProjectFolder(fixture(), 'src/scenes');
    const next = renameProjectFolder(project, 'src', 'game');
    expect(next.entryPath).toBe('game/main.ts');
    expect(next.folders).toEqual(['game/scenes']);
    expect(Object.keys(next.files).sort()).toEqual(['game/main.ts', 'game/value.ts']);
    expect(() => deleteProjectFolder(next, 'game')).toThrow();
    expect(deleteProjectFolder(next, 'game/scenes').folders).toEqual([]);
  });

  it('protects generated and version-owned source from modifications', () => {
    const project = fixture();
    project.files['src/generated.js'] = { kind: 'text', content: 'generated', ownership: 'generated' };
    expect(() => putProjectFile(project, 'src/generated.js', { kind: 'text', content: 'changed' })).toThrow();
    expect(() => renameProjectFile(project, 'src/generated.js', 'src/other.js')).toThrow();
    expect(() => deleteProjectFile(project, 'src/generated.js')).toThrow();
  });

  it('rejects file-folder collisions and malformed or oversized project data', () => {
    const project = fixture();
    expect(() => putProjectFile(project, 'src', { kind: 'text', content: 'bad' })).toThrow();
    expect(() => addProjectFolder(project, 'src/main.ts')).toThrow();
    expect(() => validateProject({ ...project, schemaVersion: 99 })).toThrow();
    expect(() => validateProject({ ...project, entryPath: 'missing.ts' })).toThrow();
    expect(() => validateProject(project, { maxFiles: 1 })).toThrow();
    expect(() => validateProject(project, { maxBytes: 2 })).toThrow();
    expect(() => validateProject({ ...project, files: { ...project.files, 'constructor/x.ts': { kind: 'text', content: '' } } })).toThrow();
    expect(() => putProjectFile(project, 'src/Main.ts', { kind: 'text', content: '' })).toThrow();
  });

  it('duplicates independently without inheriting a persistence revision', () => {
    const project = fixture();
    project.revision = 9;
    const copy = duplicateProject(project, 'Independent copy');
    expect(copy.id).not.toBe(project.id);
    expect(copy.name).toBe('Independent copy');
    expect(copy.revision).toBe(0);
    copy.openFiles.push('other.ts');
    expect(project.openFiles).toEqual(['src/main.ts']);
  });

  it('accepts supported editor ordering and bounded split preferences', () => {
    const project = fixture();
    expect(() => validateProject({ ...project, preferences: { order: 'editor-first', splitPercent: 35 } })).not.toThrow();
    expect(() => validateProject({ ...project, preferences: { order: 'preview-first', splitPercent: 70 } })).not.toThrow();
    expect(() => validateProject({ ...project, preferences: { order: 'unknown' } })).toThrow();
    expect(() => validateProject({ ...project, preferences: { splitPercent: 34 } })).toThrow();
    expect(() => validateProject({ ...project, preferences: { splitPercent: 71 } })).toThrow();
    expect(() => validateProject({ ...project, preferences: { splitPercent: Number.NaN } })).toThrow();
  });
});

import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { generateAssetTypes } from '../src/assetTypes';
import { runCli } from '../src/cli';
import { CliError } from '../src/CliError';
import { generateAssetTypesModule, listAssetFiles, runAssetsTypes, watchAssetTypes } from '../src/commands/assetsTypes';

const FIXTURES = fileURLToPath(new URL('fixtures/asset-types', import.meta.url));
const GENERATED = fileURLToPath(new URL('../../../test/type-tests/generated/asset-types.generated.ts', import.meta.url));

/** Generate from in-memory files; `files` maps root-relative paths to contents. */
const generate = (files: Record<string, unknown>) =>
  generateAssetTypes({
    files: Object.keys(files),
    read: path => {
      const content = files[path];

      if (content === undefined) {
        throw new Error(`ENOENT: ${path}`);
      }

      return typeof content === 'string' ? content : JSON.stringify(content);
    },
    rootLabel: 'assets',
  });

const aseprite = (tags: string[] = ['idle']) => ({
  frames: [],
  meta: { frameTags: tags.map(name => ({ name, from: 0, to: 0 })), layers: [{ name: 'body' }], slices: [] },
});

const tiledMap = (layers: unknown[], tilesets: unknown[] = [{ firstgid: 1, name: 'terrain' }]) => ({ layers, tilesets });

let workDir: string;
let stdout: string[];
let stderr: string[];

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), 'exo-asset-types-'));
  stdout = [];
  stderr = [];
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => void stdout.push(args.join(' ')));
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => void stderr.push(args.join(' ')));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  rmSync(workDir, { recursive: true, force: true });
});

describe('generateAssetTypes', () => {
  test('the fixture module matches the committed type-test module', () => {
    const { code, problems } = generateAssetTypesModule(FIXTURES, GENERATED);

    expect(problems).toEqual([]);
    // Regenerate with: node packages/exojs-cli/dist/exo.js assets types packages/exojs-cli/test/fixtures/asset-types --out test/type-tests/generated/asset-types.generated.ts
    expect(code).toBe(readFileSync(GENERATED, 'utf8'));
  });

  test('output is byte-stable regardless of listing order', () => {
    const files = {
      'b/hero.aseprite.json': aseprite(['run', 'idle']),
      'a/ui.json': { b: { start: 0, end: 1 }, a: { start: 1, end: 2 } },
      'a/ui.ogg': '',
    };
    const first = generate(files).code;
    const reversed = Object.fromEntries(Object.entries(files).reverse());

    expect(generate(reversed).code).toBe(first);
    expect(first.endsWith('\n')).toBe(true);
    expect(first).not.toContain('\r');
    expect(first.indexOf('aUi')).toBeLessThan(first.indexOf('bHero'));
    expect(first).toContain("export type AUiSprites = 'a' | 'b';");
    expect(first).toContain("readonly tags: 'idle' | 'run';");
  });

  test('Tiled names follow the runtime map: flattened groups, class over type, templates, external tilesets', () => {
    const { code, problems } = generate({
      'maps/world.tmj': tiledMap(
        [
          { name: 'Group', type: 'group', layers: [{ name: 'Inner', type: 'tilelayer' }] },
          { name: 'Sky', type: 'imagelayer' },
          {
            name: 'Things',
            type: 'objectgroup',
            objects: [
              { class: 'door', type: 'ignored', properties: [{ name: 'to', type: 'string', value: 'x' }] },
              {
                type: 'door',
                properties: [
                  { name: 'to', type: 'file', value: 'y' },
                  { name: 'n', type: 'int', value: 1 },
                ],
              },
              { template: 'tpl/coin.tj', properties: [{ name: 'value', type: 'float', value: 2 }] },
              { type: 'odd', properties: [{ name: 'p', type: 'mystery', value: 1 }] },
            ],
          },
        ],
        [{ firstgid: 1, source: '../shared/props.tsj' }],
      ),
      'maps/tpl/coin.tj': {
        object: {
          type: 'coin',
          properties: [
            { name: 'value', type: 'int', value: 1 },
            { name: 'shiny', type: 'bool', value: true },
          ],
        },
      },
      'shared/props.tsj': { name: 'props' },
    });

    expect(problems).toEqual([]);
    expect(code).toContain("readonly tileLayers: 'Inner';");
    expect(code).toContain("readonly imageLayers: 'Sky';");
    expect(code).toContain("readonly tilesets: 'props';");
    expect(code).toContain('readonly door: {\n        readonly n?: number;\n        readonly to: string;');
    expect(code).toContain('readonly coin: {\n        readonly shiny: boolean;\n        readonly value: number;');
    expect(code).toContain('readonly p: TilePropertyValue;');
    expect(code).not.toContain('ignored');
    expect(code).toContain("import type { TileMap, TilePropertyValue } from '@codexo/exojs/tilemap';");
  });

  test('LDtk names come from the definitions, with enum fields as literal unions', () => {
    const { code, problems } = generate({
      'p.ldtk': {
        defs: {
          layers: [
            { __type: 'Entities', identifier: 'Things' },
            { __type: 'AutoLayer', identifier: 'Auto' },
          ],
          entities: [
            {
              identifier: 'Npc',
              tags: [],
              fieldDefs: [
                { identifier: 'mood', __type: 'ExternEnum.Mood', canBeNull: true },
                { identifier: 'raw', __type: 'Mystery' },
              ],
            },
          ],
          enums: [],
          externalEnums: [{ identifier: 'Mood', values: [{ id: 'Happy' }, { id: 'Sad' }] }],
          tilesets: [],
        },
        levels: [{ identifier: 'One' }],
      },
    });

    expect(problems).toEqual([]);
    expect(code).toContain("readonly worlds: '';");
    expect(code).toContain("readonly levels: 'One';");
    expect(code).toContain("readonly tileLayers: 'Auto';");
    expect(code).toContain("readonly mood?: 'Happy' | 'Sad';");
    expect(code).toContain('readonly raw: TilePropertyValue;');
  });

  test('Aseprite and skeleton names', () => {
    const { code } = generate({
      'a.aseprite.json': {
        frames: {},
        meta: { frameTags: [{ name: 'walk' }, { name: 'walk' }], layers: [{ name: 'Layer 1' }], slices: [{ name: 'hit' }] },
      },
      'rig.skeleton.json': { bones: [{ name: 'root' }], skins: { default: { body: { torso: {} } } }, animations: { wave: {} } },
    });

    expect(code).toContain("readonly tags: 'walk';");
    expect(code).toContain("readonly layers: 'Layer 1';");
    expect(code).toContain(
      "readonly slots: never;\n  readonly skins: 'default';\n  readonly attachments: 'torso';\n  readonly constraints: never;\n  readonly animations: 'wave';",
    );
  });

  test('a JSON file only counts as a sound sprite sidecar beside an audio file', () => {
    const { code } = generate({
      'data/level.json': { a: { start: 0, end: 1 } },
      'sfx/hit.json': { a: { start: 0, end: 1 } },
      'sfx/hit.mp3': '',
    });

    expect(code).toContain("readonly source: 'sfx/hit.mp3';\n  readonly sprites: 'sfx/hit.json';");
    expect(code).not.toContain('data/level');
  });

  test('colliding names take the format suffix; names that still collide are errors', () => {
    const suffixed = generate({ 'hero.aseprite.json': aseprite(), 'hero.skeleton.json': { bones: [{ name: 'root' }] } });

    expect(suffixed.problems).toEqual([]);
    expect(suffixed.code).toContain('export const heroAseprite:');
    expect(suffixed.code).toContain('export const heroSkeleton:');
    expect(suffixed.code).toContain('export interface HeroAseprite {');

    const colliding = generate({ 'maps/world.tmj': tiledMap([]), 'maps-world.tmj': tiledMap([]), '---.tmj': tiledMap([]) });

    expect(colliding.problems.map(problem => problem.path).sort()).toEqual(['---.tmj', 'maps/world.tmj', 'maps/world.tmj']);
    expect(colliding.problems.find(problem => problem.path === 'maps/world.tmj')?.reason).toContain(
      '"mapsWorldTileMap" is also derived from maps-world.tmj',
    );

    const keyword = generate({ 'class.tmj': tiledMap([]), '1-1.tmj': tiledMap([]) });

    expect(keyword.code).toContain('export const assetClass:');
    expect(keyword.code).toContain('export const asset11:');
  });

  test('every malformed file is reported, not just the first', () => {
    const { problems } = generate({
      'broken.tmj': '{ nope',
      'empty.tmj': {},
      'xml.tmj': tiledMap([{ name: 'L', type: 'objectgroup', objects: [{ template: 't.tx' }] }]),
      't.tx': '<?xml version="1.0"?><template/>',
      'lost.tmj': tiledMap([], [{ firstgid: 1, source: 'missing.tsj' }]),
      'p.ldtk': { levels: [] },
      'a.aseprite.json': { meta: {} },
      'r.skeleton.json': { bones: [] },
      'ui.json': { click: { start: 0 } },
      'ui.ogg': '',
    });

    expect(problems.map(problem => `${problem.path}: ${problem.reason}`)).toEqual([
      expect.stringMatching(/^a\.aseprite\.json: not an Aseprite JSON export/),
      expect.stringMatching(/^broken\.tmj: not valid JSON/),
      'empty.tmj: not a Tiled map (expected "layers" and "tilesets" arrays)',
      'lost.tmj: external tileset "missing.tsj" cannot be read',
      'p.ldtk: not an LDtk project (expected "defs" and "levels")',
      'r.skeleton.json: not a skeleton definition (expected a non-empty "bones" array)',
      'ui.json: the entry "click" needs finite "start" and "end" times in seconds',
      'xml.tmj: object template "t.tx" is in Tiled\'s XML format; save it as JSON',
    ]);
  });
});

describe('exo assets types', () => {
  const copyFixtures = (): { root: string; out: string } => {
    const root = join(workDir, 'assets');

    cpSync(FIXTURES, root, { recursive: true });

    return { root, out: join(workDir, 'src', 'assets.generated.ts') };
  };

  test('the scan skips dot-directories and node_modules', async () => {
    const { root, out } = copyFixtures();

    mkdirSync(join(root, '.cache'));
    mkdirSync(join(root, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(join(root, '.cache', 'stale.tmj'), '{');
    writeFileSync(join(root, 'node_modules', 'pkg', 'vendored.ldtk'), '{');

    const files = listAssetFiles(root);

    expect(files).toContain('maps/world.tmj');
    expect(files.some(path => path.startsWith('.cache/') || path.startsWith('node_modules/'))).toBe(false);
    await expect(runAssetsTypes([root, '--out', out])).resolves.toBe(0);
  });

  test('writes the module, then --check passes until an asset changes', async () => {
    const { root, out } = copyFixtures();

    await expect(runAssetsTypes([root, '--out', out])).resolves.toBe(0);
    expect(readFileSync(out, 'utf8')).toContain('export const mapsWorld:');
    await expect(runAssetsTypes([root, '--out', out, '--check'])).resolves.toBe(0);

    writeFileSync(join(root, 'sprites', 'hero.aseprite.json'), JSON.stringify(aseprite(['jump'])));

    await expect(runAssetsTypes([root, '--out', out, '--check'])).rejects.toThrow(/is stale/);
    await expect(runAssetsTypes([root, '--out', join(workDir, 'none.ts'), '--check'])).rejects.toThrow(/is missing/);
  });

  test('--check accepts a module a CRLF checkout rewrote', async () => {
    const { root, out } = copyFixtures();

    await runAssetsTypes([root, '--out', out]);
    writeFileSync(out, readFileSync(out, 'utf8').replaceAll('\n', '\r\n'));

    await expect(runAssetsTypes([root, '--out', out, '--check'])).resolves.toBe(0);
  });

  test('a rerun leaves an unchanged module untouched and reflects renames and deletions', async () => {
    const { root, out } = copyFixtures();

    await runAssetsTypes([root, '--out', out]);
    stdout.length = 0;
    await runAssetsTypes([root, '--out', out]);
    expect(stdout).toEqual([]);

    renameSync(join(root, 'rigs', 'titan.skeleton.json'), join(root, 'rigs', 'golem.skeleton.json'));
    rmSync(join(root, 'audio', 'ui.ogg'));
    await runAssetsTypes([root, '--out', out]);

    const code = readFileSync(out, 'utf8');

    expect(code).toContain('export const rigsGolem:');
    expect(code).not.toContain('rigsTitan');
    expect(code).not.toContain('audioUi');
    expect(code).not.toContain('Sound');
  });

  test('malformed files are listed and nothing is written', async () => {
    const { root, out } = copyFixtures();

    writeFileSync(join(root, 'maps', 'bad.tmj'), '[]');

    await expect(runAssetsTypes([root, '--out', out])).rejects.toBeInstanceOf(CliError);
    expect(stderr).toEqual(['maps/bad.tmj: not a Tiled map (expected "layers" and "tilesets" arrays)']);
    expect(existsSync(out)).toBe(false);
  });

  test('watch regenerates after a debounced burst and survives malformed files', () => {
    vi.useFakeTimers();

    const { root, out } = copyFixtures();
    let onChange = (): void => undefined;
    const close = vi.fn();
    const watcher = watchAssetTypes(root, out, {
      debounceMs: 50,
      watch: (_root, listener) => {
        onChange = listener;

        return { close };
      },
    });

    expect(readFileSync(out, 'utf8')).toContain('export const spritesHero:');

    writeFileSync(join(root, 'sprites', 'villain.aseprite.json'), JSON.stringify(aseprite()));
    onChange();
    onChange();
    vi.advanceTimersByTime(49);
    expect(readFileSync(out, 'utf8')).not.toContain('spritesVillain');
    vi.advanceTimersByTime(1);
    expect(readFileSync(out, 'utf8')).toContain('export const spritesVillain:');

    writeFileSync(join(root, 'sprites', 'villain.aseprite.json'), '{');
    onChange();
    vi.advanceTimersByTime(50);
    expect(stderr).toEqual([expect.stringMatching(/^sprites\/villain\.aseprite\.json: not valid JSON/)]);
    expect(readFileSync(out, 'utf8')).toContain('export const spritesVillain:');

    rmSync(join(root, 'sprites', 'villain.aseprite.json'));
    watcher.regenerate();
    expect(readFileSync(out, 'utf8')).not.toContain('spritesVillain');

    onChange();
    watcher.close();
    vi.advanceTimersByTime(100);
    expect(close).toHaveBeenCalledOnce();
  });

  test('the CLI dispatches types and shows its own help', async () => {
    await expect(runCli(['assets', 'types', '--help'])).resolves.toBe(0);
    expect(stdout.join('\n')).toContain('Usage: exo assets types <asset-root> --out <file>');

    await expect(runCli(['assets', 'types', FIXTURES])).resolves.toBe(1);
    expect(stderr[0]).toBe('exo: an asset root and --out are required');
  });
});

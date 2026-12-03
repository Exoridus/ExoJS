import { CompiledGraphics, Container, Graphics } from '../../src/index';

const source = new Graphics();
const compiled = new CompiledGraphics(source);
const container: Container = compiled;
const meshCount: number = compiled.meshCount;
const geometryBytes: number = compiled.geometryBytes;

compiled.setPosition(20, 30).setRotation(10);
compiled.destroy();

// @ts-expect-error - diagnostic counts describe the compiled snapshot.
compiled.meshCount = 1;
// @ts-expect-error - owned Geometry byte accounting is read-only.
compiled.geometryBytes = 12;
// @ts-expect-error - compilation requires a concrete Graphics source.
new CompiledGraphics(new Container());
// @ts-expect-error - there is no source-free or deferred compilation mode.
new CompiledGraphics();

void container;
void meshCount;
void geometryBytes;

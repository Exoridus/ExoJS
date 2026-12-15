import type { ParticleShaderContribution } from './ParticleShaderContribution';

/**
 * GLSL ES 3.00 contribution executed once per live particle after integration.
 * Mutable locals are `vec2 position`, `velocity`, `scale`, `rotation` (angle,
 * angular speed), `timing` (elapsed, lifetime), and `uint color`, `textureIndex`.
 * `float dt`, `uint idx` and read-only `uint seed` identify the frame delta, storage slot and stable particle seed.
 * Uniforms are `u_KEY.field`; textures are `sampler2D u_KEY_NAME` with their declared dimensions.
 * The body runs in its own block. Helpers belong in `prelude`.
 */
export interface GlslContribution extends ParticleShaderContribution {}

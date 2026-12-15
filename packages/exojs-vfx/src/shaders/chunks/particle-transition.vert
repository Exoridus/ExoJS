out vec2 v_uv;
out float v_opacity;

uint particleHash(uint x) {
    x = (x ^ (x >> 16u)) * 0x7feb352du;
    x = (x ^ (x >> 15u)) * 0x846ca68bu;
    return x ^ (x >> 16u);
}
float particleRandom(uint x) { return float(particleHash(x) >> 8u) / 16777216.0; }

void main() {
    uint seed = particleHash(floatBitsToUint(a_texcoord.x) ^ (floatBitsToUint(a_texcoord.y) * 8191u) ^ uniforms.seed);
    float delay = particleRandom(seed) * 0.3;
    float t = clamp((uniforms.motion.z - delay) / (1.0 - delay), 0.0, 1.0);
    float angle = particleRandom(seed + 1u) * 6.28318530718;
    vec2 direction = vec2(cos(angle), sin(angle));
    vec2 normal = vec2(-direction.y, direction.x);
    float distance = uniforms.motion.w * (0.25 + 0.75 * particleRandom(seed + 2u));
    vec2 movement = direction * distance * t + normal * (sin(t * 3.14159265359) * uniforms.motion.w * 0.2);
    movement.y -= uniforms.motion.w * t * t * 0.25;
    vec2 local = (a_position - a_texcoord) * uniforms.motion.xy;
    float spin = (particleRandom(seed + 3u) * 2.0 - 1.0) * t * 4.0;
    local = vec2(cos(spin) * local.x - sin(spin) * local.y, sin(spin) * local.x + cos(spin) * local.y);
    local *= 1.0 - t;
    vec2 position = a_texcoord * uniforms.motion.xy + local + movement;
    gl_Position = vec4(exoInstanceClipPosition(position, a_nodeIndex), 0.0, 1.0);
    v_uv = mix(a_position, a_texcoord, smoothstep(0.0, 0.3, t));
    v_uv.y = 0.5 + (v_uv.y - 0.5) * uniforms.orientation;
    v_opacity = 1.0 - smoothstep(0.55, 1.0, t);
}

out vec2 v_from;
out vec2 v_to;
out float v_blend;

uint morphHash(uint x) {
    x = (x ^ (x >> 16u)) * 0x7feb352du;
    x = (x ^ (x >> 15u)) * 0x846ca68bu;
    return x ^ (x >> 16u);
}
float morphRandom(uint x) { return float(morphHash(x) >> 8u) / 16777216.0; }

void main() {
    // Corners carry the source cell (a_position) and the destination cell (a_texcoord), so each quad
    // starts exactly on its outgoing pixels and lands exactly on its incoming ones.
    // The cell index rides in the four color bytes, low byte first.
    uvec4 cell = uvec4(round(a_color * 255.0));
    uint seed = morphHash((cell.r | (cell.g << 8u) | (cell.b << 16u) | (cell.a << 24u)) ^ uniforms.seed);
    float delay = morphRandom(seed) * 0.35;
    float t = clamp((uniforms.motion.z - delay) / (1.0 - delay), 0.0, 1.0);
    float angle = morphRandom(seed + 1u) * 6.28318530718;
    float wave = sin(t * 3.14159265359);
    vec2 swing = vec2(cos(angle), sin(angle)) * uniforms.motion.w * wave * wave;
    vec2 position = mix(a_position, a_texcoord, t * t * (3.0 - 2.0 * t)) * uniforms.motion.xy + swing;
    gl_Position = vec4(exoInstanceClipPosition(position, a_nodeIndex), 0.0, 1.0);
    v_from = vec2(a_position.x, 0.5 + (a_position.y - 0.5) * uniforms.orientation);
    v_to = vec2(a_texcoord.x, 0.5 + (a_texcoord.y - 0.5) * uniforms.orientation);
    v_blend = smoothstep(0.3, 0.7, t);
}

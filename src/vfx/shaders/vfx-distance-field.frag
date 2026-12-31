#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D uTexture;
uniform vec4 uJump;
uniform vec4 uScale;
in vec2 vUv;
out vec4 fragColor;

// Jump flooding in storage texels. Each texel keeps the nearest inside seed (xy) and the nearest
// outside seed (zw), -1 when none is known yet.
void main() {
    ivec2 size = ivec2(uScale.zw);
    ivec2 p = clamp(ivec2(vUv * uScale.zw), ivec2(0), size - 1);
    vec2 own = vec2(p);
    if (uJump.x < 0.5) {
        ivec2 extent = textureSize(uTexture, 0);
        vec4 mask = texelFetch(uTexture, clamp(ivec2(vUv * vec2(extent)), ivec2(0), extent - 1), 0);
        fragColor = mask[int(uJump.w)] > uJump.z ? vec4(own, -1.0, -1.0) : vec4(-1.0, -1.0, own);
        return;
    }
    vec4 best = texelFetch(uTexture, p, 0);
    if (uJump.x < 1.5) {
        float inner = best.x < 0.0 ? 1e20 : dot(best.xy - own, best.xy - own);
        float outer = best.z < 0.0 ? 1e20 : dot(best.zw - own, best.zw - own);
        int stride = int(uJump.y);
        for (int y = -1; y <= 1; y++) {
            for (int x = -1; x <= 1; x++) {
                ivec2 q = p + ivec2(x, y) * stride;
                if (any(lessThan(q, ivec2(0))) || any(greaterThanEqual(q, size))) continue;
                vec4 c = texelFetch(uTexture, q, 0);
                float d = dot(c.xy - own, c.xy - own);
                if (c.x >= 0.0 && d < inner) { inner = d; best.xy = c.xy; }
                d = dot(c.zw - own, c.zw - own);
                if (c.z >= 0.0 && d < outer) { outer = d; best.zw = c.zw; }
            }
        }
        fragColor = best;
        return;
    }
    // A texel centre sits half a texel from the boundary it borders.
    float halfTexel = 0.5 * min(uScale.x, uScale.y);
    bool inside = best.x == own.x && best.y == own.y;
    vec2 seed = inside ? best.zw : best.xy;
    float d = seed.x < 0.0 ? 16000.0 : length((seed - own) * uScale.xy) - halfTexel;
    fragColor = vec4(clamp(inside ? -d : d, -16000.0, 16000.0), 0.0, 0.0, 0.0);
}

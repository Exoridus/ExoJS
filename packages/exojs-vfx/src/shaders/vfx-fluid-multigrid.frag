#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform vec2 uResolution;
uniform float uOrientation;
uniform vec4 uControl;
uniform vec4 uStep;
uniform vec4 uDomain;
uniform sampler2D uPressure;
uniform sampler2D uAux;
uniform sampler2D uObstacles;
uniform sampler2D uLevel;
uniform sampler2D uCoarse;
in vec2 vUv;
out vec4 fragColor;

bool inside(sampler2D t, ivec2 c) { return all(greaterThanEqual(c, ivec2(0))) && all(lessThan(c, textureSize(t, 0))); }
vec4 load(sampler2D t, ivec2 c) {
    if (uOrientation < 0.0) c.y = textureSize(t, 0).y - 1 - c.y;
    return texelFetch(t, c, 0);
}
// x value, y right-hand side, z solid. Coarse levels store exactly this; the finest level is the
// field itself with the normalized right-hand side of the Jacobi pass. Outside cells are solid.
vec3 cell(ivec2 c, bool fine) {
    if (!fine) return inside(uLevel, c) ? load(uLevel, c).rgb : vec3(0.0, 0.0, 1.0);
    if (!inside(uPressure, c)) return vec3(0.0, 0.0, 1.0);
    vec2 h = uDomain.zw / vec2(textureSize(uPressure, 0));
    return vec3(load(uPressure, c).r, load(uAux, c).r * min(h.x, h.y) / uStep.z, step(0.5, load(uObstacles, c).r));
}
// Weighted sum and total weight of the fluid neighbours. Halving both axes keeps the coefficients.
vec2 neighbours(ivec2 c, bool fine) {
    vec2 h = uDomain.zw / vec2(textureSize(uPressure, 0));
    vec2 w = min(h.x, h.y) / h;
    vec2 result = vec2(0.0);
    for (int axis = 0; axis < 2; axis++) for (int signIndex = 0; signIndex < 2; signIndex++) {
        int signValue = signIndex == 0 ? -1 : 1;
        vec3 n = cell(c + (axis == 0 ? ivec2(signValue, 0) : ivec2(0, signValue)), fine);
        float weight = axis == 0 ? w.x * w.x : w.y * w.y;
        if (n.z < 0.5) result += vec2(weight * n.x, weight);
    }
    return result;
}
float residual(ivec2 c, bool fine) {
    vec3 s = cell(c, fine);
    vec2 n = neighbours(c, fine);
    return s.z > 0.5 ? 0.0 : s.y - n.x + n.y * s.x;
}

void main() {
    vec2 uv = vec2(vUv.x, 0.5 + (vUv.y - 0.5) * uOrientation);
    ivec2 c = ivec2(floor(uv * uResolution));
    int operation = int(uControl.x);
    bool fine = operation == 1 || operation == 5;
    vec4 value = vec4(0.0, 0.0, 1.0, 1.0);
    if (operation <= 2) {
        // Restriction sums the child residuals: the coarse cell is four times larger, so this is
        // the rediscretized coarse equation. A coarse cell is solid only when all children are.
        for (int j = 0; j < 2; j++) for (int i = 0; i < 2; i++) {
            ivec2 child = 2 * c + ivec2(i, j);
            value.g += residual(child, fine);
            value.b = min(value.b, cell(child, fine).z);
        }
    } else if (operation == 3) {
        vec3 s = cell(c, false);
        vec2 n = neighbours(c, false);
        value.rgb = vec3(s.z < 0.5 && n.y > 0.0 ? mix(s.x, (n.x - s.y) / n.y, uStep.w) : 0.0, s.yz);
    } else {
        // Bilinear prolongation from fluid coarse cells only, as the scalar sampler does.
        vec3 s = cell(c, fine);
        vec2 g = vec2(c) * 0.5 - 0.25;
        ivec2 base = ivec2(floor(g));
        vec2 a = fract(g);
        float sum = 0.0, weight = 0.0;
        for (int j = 0; j < 2; j++) for (int i = 0; i < 2; i++) {
            ivec2 n = base + ivec2(i, j);
            vec3 e = inside(uCoarse, n) ? load(uCoarse, n).rgb : vec3(0.0, 0.0, 1.0);
            float w = (i == 0 ? 1.0 - a.x : a.x) * (j == 0 ? 1.0 - a.y : a.y);
            if (e.z < 0.5) { sum += w * e.x; weight += w; }
        }
        float corrected = s.z > 0.5 ? 0.0 : clamp(s.x + (weight > 0.0 ? sum / weight : 0.0), -2048.0, 2048.0);
        value.rgb = fine ? vec3(corrected, 0.0, 0.0) : vec3(corrected, s.yz);
    }
    fragColor = value;
}

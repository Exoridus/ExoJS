#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D uTexture;
uniform sampler2D uRadiance;
uniform sampler2D uDiffuse;
in vec2 vUv;
out vec4 fragColor;

const float VB_PI = 3.141592653589793;
const float VB_HALF_PI = 1.5707963267948966;
const float VB_SECTOR = 0.09817477042468103;
const int VB_MAX_STEPS = 256;

vec3 vbPosition(vec2 uv, float depth) {
    vec2 ndc = ((uv - uniforms.viewport.xy) / uniforms.viewport.zw) * 2.0 - 1.0;
    vec4 nearH = uniforms.inverseViewProjection * vec4(ndc, uniforms.eye.w, 1.0);
    vec4 farH = uniforms.inverseViewProjection * vec4(ndc, 0.5, 1.0);
    vec3 a = nearH.xyz / nearH.w;
    vec3 b = farH.xyz / farH.w;
    return a + (b - a) * ((depth - dot(a - uniforms.eye.xyz, uniforms.forward.xyz)) / dot(b - a, uniforms.forward.xyz));
}

bool vbInside(vec2 uv) {
    return all(greaterThanEqual(uv, uniforms.viewport.xy)) && all(lessThan(uv, uniforms.viewport.xy + uniforms.viewport.zw));
}

float vbWrap(float angle) {
    return angle - floor((angle + VB_PI) / (2.0 * VB_PI)) * (2.0 * VB_PI);
}

uint vbInterval(float first, float second) {
    float low = min(first, second);
    float high = max(first, second);
    if (low > VB_HALF_PI) { low -= 2.0 * VB_PI; high -= 2.0 * VB_PI; }
    if (high < -VB_HALF_PI) { low += 2.0 * VB_PI; high += 2.0 * VB_PI; }
    // Sector centers must lie in the observed interval. No undefined 32-bit shift.
    int start = int(clamp(ceil((low + VB_HALF_PI) / VB_SECTOR - 0.5), 0.0, 32.0));
    int count = int(clamp(ceil((high + VB_HALF_PI) / VB_SECTOR - 0.5), 0.0, 32.0)) - start;
    if (count <= 0) { return 0u; }
    if (count == 32) { return 0xffffffffu; }
    return (0xffffffffu >> uint(32 - count)) << uint(start);
}

float vbIntegral(float theta, float normalAngle) {
    float sine = sin(theta);
    return sign(theta) * (0.5 * cos(normalAngle) * sine * sine + sin(normalAngle) * (0.5 * theta - 0.25 * sin(2.0 * theta)));
}

float vbWeight(uint bits, float normalAngle, float projected) {
    float result = 0.0;
    for (int index = 0; index < 32; index++) {
        if (bits == 0u) { break; }
        float low = normalAngle - VB_HALF_PI + round(log2(float(bits & (~bits + 1u)))) * VB_SECTOR;
        result += max(projected * (vbIntegral(low + VB_SECTOR, normalAngle) - vbIntegral(low, normalAngle)), 0.0);
        bits &= bits - 1u;
    }
    return result;
}

void main() {
    vec2 size = vec2(textureSize(uTexture, 0));
    vec2 uv = (floor(vUv * size) + 0.5) / size;
    vec4 surface = textureLod(uTexture, uv, 0.0);
    vec3 albedo = textureLod(uDiffuse, uv, 0.0).rgb;
    if (!vbInside(uv) || surface.a <= 0.0 || dot(surface.xyz, surface.xyz) < 0.25 || dot(albedo, vec3(1.0)) <= 0.0) {
        fragColor = vec4(0.0, 0.0, 0.0, 1.0);
        return;
    }

    vec3 position = vbPosition(uv, surface.a);
    vec3 normal = normalize(surface.xyz);
    vec3 view = normalize(vbPosition(uv, max(surface.a * 0.5, 1e-5)) - position);
    int slices = int(clamp(uniforms.sampling.z, 1.0, 8.0));
    int steps = int(clamp(uniforms.sampling.w, 1.0, float(VB_MAX_STEPS)));
    float radius = uniforms.sampling.x;
    float thickness = uniforms.sampling.y;
    vec4 clip = uniforms.viewProjection * vec4(position, 1.0);
    // Slices are uniform in azimuth around the view direction, as the projected solid-angle decomposition requires.
    vec3 screenX = vbPosition(uv + vec2(1.0 / size.x, 0.0), surface.a) - position;
    vec3 sliceX = normalize(screenX - view * dot(screenX, view));
    vec3 sliceY = cross(view, sliceX);
    vec3 incoming = vec3(0.0);
    float covered = 0.0;
    float total = 0.0;

    for (int slice = 0; slice < 8; slice++) {
        if (slice >= slices) { break; }
        float phi = (float(slice) + 0.5) * VB_PI / float(slices);
        vec3 tangent = sliceX * cos(phi) + sliceY * sin(phi);
        float nv = dot(normal, view);
        float nt = dot(normal, tangent);
        float projected = length(vec2(nv, nt));
        if (projected < 1e-6) { continue; }
        float normalAngle = atan(nt, nv);
        float weightAngle = normalAngle - VB_PI * round(normalAngle / VB_PI);
        total += projected * (cos(weightAngle) + weightAngle * sin(weightAngle));
        vec4 clipT = uniforms.viewProjection * vec4(tangent, 0.0);
        vec2 uvRadius = 0.5 * radius * uniforms.viewport.zw * (clipT.xy * clip.w - clip.xy * clipT.w) / (clip.w * clip.w);
        int count = clamp(int(ceil(length(uvRadius * size))), 1, steps);
        uint occupied = 0u;

        for (int side = 0; side < 2; side++) {
            float direction = 1.0 - 2.0 * float(side);
            vec3 lastPos = vec3(0.0);
            vec3 lastNormal = vec3(0.0);
            float lastAngle = 0.0;
            for (int step = 1; step <= VB_MAX_STEPS; step++) {
                if (step > count || occupied == 0xffffffffu) { break; }
                vec2 lineUv = uv + uvRadius * (direction * float(step) / float(count));
                if (!vbInside(lineUv)) { break; }
                vec2 texelUv = (floor(lineUv * size) + 0.5) / size;
                vec4 hit = textureLod(uTexture, texelUv, 0.0);
                if (hit.a <= 0.0) { lastNormal = vec3(0.0); continue; }
                vec3 hitNormal = normalize(hit.xyz);
                // Reconstruct on the exact slice line: a texel-center position lies off the slice plane.
                vec3 hitPos = vbPosition(lineUv, hit.a);
                vec3 delta = hitPos - position;
                if (dot(delta, delta) < 1e-8 || dot(delta, delta) > radius * radius) { lastNormal = vec3(0.0); continue; }
                vec3 back = delta - view * thickness;
                if (dot(back, back) < 1e-10) { lastNormal = vec3(0.0); continue; }
                float front = atan(dot(delta, tangent), dot(delta, view));
                float rear = atan(dot(back, tangent), dot(back, view));
                float first = vbWrap(front - normalAngle);
                uint mask = vbInterval(first, first + vbWrap(rear - front));
                // A zero last normal marks a gap; consecutive samples of one surface occupy the span between them.
                if (dot(lastNormal, hitNormal) > 0.95 && abs(dot(hitPos - lastPos, lastNormal)) <= thickness) {
                    mask |= vbInterval(lastAngle, lastAngle + vbWrap(first - lastAngle));
                }
                lastPos = hitPos;
                lastNormal = hitNormal;
                lastAngle = first;
                uint fresh = mask & ~occupied;
                occupied |= mask;
                float weight = vbWeight(fresh, weightAngle, projected);
                covered += weight;
                if (weight > 0.0 && dot(hitNormal, -delta) > 0.0) {
                    incoming += textureLod(uRadiance, texelUv, 0.0).rgb * weight;
                }
            }
        }
    }

    float invTotal = 1.0 / max(total, 1e-6);
    fragColor = vec4(max(incoming * invTotal, vec3(0.0)), clamp(1.0 - covered * invTotal, 0.0, 1.0));
}

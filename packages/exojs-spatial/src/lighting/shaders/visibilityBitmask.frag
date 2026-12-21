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

uint vbRange(float low, float high) {
    // Sector centers must lie in the observed interval. No undefined 32-bit shift.
    int start = int(clamp(ceil((low + VB_HALF_PI) / VB_SECTOR - 0.5), 0.0, 32.0));
    int end = int(clamp(ceil((high + VB_HALF_PI) / VB_SECTOR - 0.5), 0.0, 32.0));
    int count = end - start;
    if (count <= 0) { return 0u; }
    if (count == 32) { return 0xffffffffu; }
    return (0xffffffffu >> uint(32 - count)) << uint(start);
}

int vbFirstBit(uint bits) {
    int result = 0;
    if ((bits & 0xffffu) == 0u) { result += 16; bits >>= 16u; }
    if ((bits & 0xffu) == 0u) { result += 8; bits >>= 8u; }
    if ((bits & 0xfu) == 0u) { result += 4; bits >>= 4u; }
    if ((bits & 0x3u) == 0u) { result += 2; bits >>= 2u; }
    if ((bits & 0x1u) == 0u) { result += 1; }
    return result;
}

float vbIntegral(float theta, float normalAngle) {
    float sine = sin(theta);
    return sign(theta) * (0.5 * cos(normalAngle) * sine * sine + sin(normalAngle) * (0.5 * theta - 0.25 * sin(2.0 * theta)));
}

float vbWeight(uint bits, float normalAngle, float projectedLength) {
    float result = 0.0;
    for (int index = 0; index < 32; index++) {
        if (bits == 0u) { break; }
        float low = normalAngle - VB_HALF_PI + float(vbFirstBit(bits)) * VB_SECTOR;
        float high = low + VB_SECTOR;
        result += max(projectedLength * (vbIntegral(high, normalAngle) - vbIntegral(low, normalAngle)), 0.0);
        bits &= bits - 1u;
    }
    return result;
}

void main() {
    vec2 dimensions = vec2(textureSize(uTexture, 0));
    vec2 uv = (floor(vUv * dimensions) + 0.5) / dimensions;
    vec4 surface = textureLod(uTexture, uv, 0.0);
    vec3 response = textureLod(uDiffuse, uv, 0.0).rgb;
    if (!vbInside(uv) || surface.a <= 0.0 || dot(surface.xyz, surface.xyz) < 0.25 || max(max(response.r, response.g), response.b) <= 0.0) {
        fragColor = vec4(0.0, 0.0, 0.0, 1.0);
        return;
    }

    vec3 position = vbPosition(uv, surface.a);
    vec3 normal = normalize(surface.xyz);
    vec3 viewDirection = normalize(vbPosition(uv, max(surface.a * 0.5, 1e-5)) - position);
    int sliceCount = int(clamp(uniforms.sampling.z, 1.0, 6.0));
    int stepCount = int(clamp(uniforms.sampling.w, 1.0, 12.0));
    float radius = uniforms.sampling.x;
    float thickness = uniforms.sampling.y;
    vec4 clipPosition = uniforms.viewProjection * vec4(position, 1.0);
    vec3 incoming = vec3(0.0);
    float occupiedWeight = 0.0;
    float totalWeight = 0.0;

    for (int slice = 0; slice < 6; slice++) {
        if (slice >= sliceCount) { break; }
        float phi = (float(slice) + 0.5) * VB_PI / float(sliceCount);
        vec2 screenDirection = vec2(cos(phi), sin(phi));
        vec3 tangent = vbPosition(uv + screenDirection / dimensions, surface.a) - position;
        tangent -= viewDirection * dot(tangent, viewDirection);
        float tangentLength = length(tangent);
        if (tangentLength < 1e-7) { continue; }
        tangent /= tangentLength;
        float normalView = dot(normal, viewDirection);
        float normalTangent = dot(normal, tangent);
        float projectedLength = length(vec2(normalView, normalTangent));
        if (projectedLength < 1e-6) { continue; }
        float normalAngle = atan(normalTangent, normalView);
        float weightAngle = normalAngle;
        if (weightAngle > VB_HALF_PI) { weightAngle -= VB_PI; }
        if (weightAngle < -VB_HALF_PI) { weightAngle += VB_PI; }
        totalWeight += projectedLength * (cos(weightAngle) + weightAngle * sin(weightAngle));
        vec4 clipTangent = uniforms.viewProjection * vec4(tangent, 0.0);
        vec2 uvRadius = 0.5 * radius * uniforms.viewport.zw * (clipTangent.xy * clipPosition.w - clipPosition.xy * clipTangent.w) / (clipPosition.w * clipPosition.w);
        uint occupied = 0u;

        for (int side = 0; side < 2; side++) {
            float direction = side == 0 ? 1.0 : -1.0;
            for (int step = 0; step < 12; step++) {
                if (step >= stepCount || occupied == 0xffffffffu) { break; }
                float fraction = (float(step) + 1.0) / float(stepCount);
                vec2 sampleUv = uv + uvRadius * (direction * fraction * fraction);
                sampleUv = (floor(sampleUv * dimensions) + 0.5) / dimensions;
                if (!vbInside(sampleUv)) { break; }
                vec4 sampleSurface = textureLod(uTexture, sampleUv, 0.0);
                if (sampleSurface.a <= 0.0) { continue; }
                vec3 delta = vbPosition(sampleUv, sampleSurface.a) - position;
                float distanceSquared = dot(delta, delta);
                if (distanceSquared < 1e-8 || distanceSquared > radius * radius) { continue; }
                vec3 back = delta - viewDirection * thickness;
                if (dot(back, back) < 1e-10) { continue; }
                float frontAngle = atan(dot(delta, tangent), dot(delta, viewDirection));
                float backAngle = atan(dot(back, tangent), dot(back, viewDirection));
                float first = vbWrap(frontAngle - normalAngle);
                float second = first + vbWrap(backAngle - frontAngle);
                float low = min(first, second);
                float high = max(first, second);
                if (low > VB_HALF_PI) { low -= 2.0 * VB_PI; high -= 2.0 * VB_PI; }
                if (high < -VB_HALF_PI) { low += 2.0 * VB_PI; high += 2.0 * VB_PI; }
                uint mask = vbRange(clamp(low, -VB_HALF_PI, VB_HALF_PI), clamp(high, -VB_HALF_PI, VB_HALF_PI));
                uint fresh = mask & ~occupied;
                occupied |= mask;
                float weight = vbWeight(fresh, weightAngle, projectedLength);
                occupiedWeight += weight;
                if (weight > 0.0 && dot(sampleSurface.xyz, -delta) > 0.0) {
                    incoming += textureLod(uRadiance, sampleUv, 0.0).rgb * weight;
                }
            }
        }
    }

    float inverseWeight = 1.0 / max(totalWeight, 1e-6);
    fragColor = vec4(max(incoming * inverseWeight, vec3(0.0)), clamp(1.0 - occupiedWeight * inverseWeight, 0.0, 1.0));
}

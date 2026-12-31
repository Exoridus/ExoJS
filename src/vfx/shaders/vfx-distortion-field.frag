#version 300 es
precision highp float;
precision highp sampler2D;
uniform float uOrientation;
uniform vec4 uDomain;
uniform vec4 uMapDomain;
uniform vec4 uSettings;
uniform vec4 uMapSettings;
uniform sampler2D uSources;
uniform sampler2D uMap;
in vec2 vUv;
out vec4 fragColor;

vec4 mapValue(vec2 uv) {
    vec2 nativeUv = vec2(uv.x, 0.5 + (uv.y - 0.5) * uOrientation);
    ivec2 extent = textureSize(uMap, 0);
    vec2 p = nativeUv * vec2(extent) - 0.5;
    ivec2 base = ivec2(floor(p));
    vec2 f = fract(p);
    vec4 a = texelFetch(uMap, clamp(base, ivec2(0), extent - 1), 0);
    vec4 b = texelFetch(uMap, clamp(base + ivec2(1, 0), ivec2(0), extent - 1), 0);
    vec4 c = texelFetch(uMap, clamp(base + ivec2(0, 1), ivec2(0), extent - 1), 0);
    vec4 d = texelFetch(uMap, clamp(base + ivec2(1, 1), ivec2(0), extent - 1), 0);
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

void main() {
    vec2 uv = vec2(vUv.x, 0.5 + (vUv.y - 0.5) * uOrientation);
    vec2 position = uDomain.xy + uv * uDomain.zw;
    vec2 displacement = vec2(0.0);
    float chromatic = 0.0;
    for (int i = 0; i < 128; i++) {
        if (i >= int(uSettings.x)) { break; }
        vec4 a = texelFetch(uSources, ivec2(0, i), 0);
        vec4 b = texelFetch(uSources, ivec2(1, i), 0);
        vec4 c = texelFetch(uSources, ivec2(2, i), 0);
        vec4 d = texelFetch(uSources, ivec2(3, i), 0);
        if (d.w < 0.5 || a.z <= 0.0) { continue; }
        float cs = cos(d.z);
        float sn = sin(d.z);
        vec2 relative = (position - a.xy) / a.z;
        vec2 local = vec2(cs * relative.x + sn * relative.y, (-sn * relative.x + cs * relative.y) / d.y);
        float radius = length(local);
        int kind = int(b.x);
        if (radius > 1.0 + (kind == 2 ? b.z : 0.0)) { continue; }
        vec2 direction = relative / max(length(relative), 0.00001);
        float envelope = pow(max(1.0 - radius, 0.0), b.y);
        vec2 contribution = vec2(0.0);
        float coverage = envelope;
        if (kind == 0) {
            contribution = direction * envelope * min(1.0, radius * 6.0);
        } else if (kind == 1) {
            contribution = vec2(-direction.y, direction.x) * envelope * min(1.0, radius * 6.0);
        } else if (kind == 2) {
            float q = (radius - 1.0) / b.z;
            coverage = max(0.0, 1.0 - abs(q));
            contribution = direction * sin(q * 3.14159265359) * coverage * coverage;
        } else if (kind == 3) {
            vec2 q = local * b.w;
            float t = uSettings.y * c.x + c.y;
            float fine = cos(q.x * 1.7 - q.y * 1.3 + t * 0.4);
            vec2 curl = vec2(sin(q.x + t) * cos(q.y - 0.7 * t) - 0.65 * fine,
                            -cos(q.x + t) * sin(q.y - 0.7 * t) - 0.85 * fine) * 0.5;
            contribution = vec2(cs * curl.x - sn * curl.y, sn * curl.x + cs * curl.y) * envelope;
        } else {
            contribution = c.zw / max(length(c.zw), 0.00001) * envelope;
        }
        displacement += contribution * a.w;
        chromatic += coverage * d.x;
    }
    if (uMapSettings.x > 0.5) {
        vec2 mapUv = (position - uMapDomain.xy) / uMapDomain.zw;
        if (all(greaterThanEqual(mapUv, vec2(0.0))) && all(lessThanEqual(mapUv, vec2(1.0)))) {
            vec2 mapped;
            if (uMapSettings.x > 1.5) {
                vec2 texel = 1.0 / vec2(textureSize(uMap, 0));
                int channel = int(uMapSettings.z);
                float l = mapValue(mapUv - vec2(texel.x, 0.0))[channel];
                float r = mapValue(mapUv + vec2(texel.x, 0.0))[channel];
                float t = mapValue(mapUv - vec2(0.0, texel.y))[channel];
                float b = mapValue(mapUv + vec2(0.0, texel.y))[channel];
                mapped = vec2(r - l, b - t) / (2.0 * texel * uMapDomain.zw);
            } else {
                mapped = mapValue(mapUv).rg;
            }
            displacement += mapped * uMapSettings.y;
        }
    }
    displacement *= min(1.0, uSettings.z / max(length(displacement), 0.00001));
    fragColor = vec4(displacement, clamp(chromatic, 0.0, 0.5), 1.0);
}

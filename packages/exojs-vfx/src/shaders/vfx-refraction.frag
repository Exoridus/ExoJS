#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D uTexture;
uniform sampler2D uField;
uniform float uOrientation;
uniform vec4 uWorld0;
uniform vec4 uWorld1;
uniform vec4 uClip0;
uniform vec4 uClip1;
uniform vec4 uDomain;
uniform vec4 uViewport;
uniform vec4 uOptions;
in vec2 vUv;
out vec4 fragColor;

vec4 fieldValue(vec2 uv) {
    if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) { return vec4(0.0); }
    vec2 nativeUv = vec2(uv.x, 0.5 + (uv.y - 0.5) * uOrientation);
    ivec2 extent = textureSize(uField, 0);
    vec2 p = nativeUv * vec2(extent) - 0.5;
    ivec2 base = ivec2(floor(p));
    vec2 f = fract(p);
    vec4 a = texelFetch(uField, clamp(base, ivec2(0), extent - 1), 0);
    vec4 b = texelFetch(uField, clamp(base + ivec2(1, 0), ivec2(0), extent - 1), 0);
    vec4 c = texelFetch(uField, clamp(base + ivec2(0, 1), ivec2(0), extent - 1), 0);
    vec4 d = texelFetch(uField, clamp(base + ivec2(1, 1), ivec2(0), extent - 1), 0);
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

vec4 sceneColor(vec2 uv) {
    vec2 low = uViewport.xy;
    vec2 high = low + uViewport.zw;
    if (uOptions.z < 0.5 && (any(lessThan(uv, low)) || any(greaterThan(uv, high)))) { return vec4(0.0); }
    ivec2 extent = textureSize(uTexture, 0);
    vec2 halfTexel = min(0.5 / vec2(extent), uViewport.zw * 0.5);
    vec2 topUv = clamp(uv, low + halfTexel, high - halfTexel);
    vec2 nativeUv = vec2(topUv.x, 0.5 + (topUv.y - 0.5) * uOrientation);
    vec2 p = nativeUv * vec2(extent) - 0.5;
    ivec2 base = ivec2(floor(p));
    vec2 f = fract(p);
    vec4 a = texelFetch(uTexture, clamp(base, ivec2(0), extent - 1), 0);
    vec4 b = texelFetch(uTexture, clamp(base + ivec2(1, 0), ivec2(0), extent - 1), 0);
    vec4 c = texelFetch(uTexture, clamp(base + ivec2(0, 1), ivec2(0), extent - 1), 0);
    vec4 d = texelFetch(uTexture, clamp(base + ivec2(1, 1), ivec2(0), extent - 1), 0);
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

void main() {
    vec2 uv = vec2(vUv.x, 0.5 + (vUv.y - 0.5) * uOrientation);
    vec2 viewportUv = (uv - uViewport.xy) / uViewport.zw;
    if (any(lessThan(viewportUv, vec2(0.0))) || any(greaterThan(viewportUv, vec2(1.0)))) {
        fragColor = texture(uTexture, vUv);
        return;
    }
    vec2 clip = vec2(viewportUv.x * 2.0 - 1.0, 1.0 - viewportUv.y * 2.0);
    vec2 world = vec2(dot(uWorld0.xy, clip) + uWorld0.z, dot(uWorld1.xy, clip) + uWorld1.z);
    vec4 field = fieldValue((world - uDomain.xy) / uDomain.zw);
    vec2 displacement = field.rg * uOptions.x;
    vec2 offset = vec2(dot(uClip0.xy, displacement), -dot(uClip1.xy, displacement)) * 0.5 * uViewport.zw;
    vec4 central = sceneColor(uv + offset);
    float separation = clamp(uOptions.y + field.b, 0.0, 0.5);
    if (separation <= 0.0 || central.a <= 0.000001) {
        fragColor = central;
        return;
    }
    vec4 red = sceneColor(uv + offset * (1.0 + separation));
    vec4 blue = sceneColor(uv + offset * (1.0 - separation));
    vec3 straight = vec3(red.r / max(red.a, 0.000001), central.g / central.a, blue.b / max(blue.a, 0.000001));
    fragColor = vec4(straight * central.a, central.a);
}

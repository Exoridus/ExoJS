#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D uTexture;
uniform float uOrientation;
uniform vec4 uSettings;
uniform vec4 uColor;
in vec2 vUv;
out vec4 fragColor;

float density(vec2 uv) {
    ivec2 size = textureSize(uTexture, 0);
    vec2 p = clamp(uv * vec2(size) - 0.5, vec2(0.0), vec2(size - 1));
    ivec2 a = ivec2(floor(p));
    ivec2 b = min(a + 1, size - 1);
    vec2 t = fract(p);
    return max(0.0, mix(mix(texelFetch(uTexture, a, 0).r, texelFetch(uTexture, ivec2(b.x, a.y), 0).r, t.x),
                       mix(texelFetch(uTexture, ivec2(a.x, b.y), 0).r, texelFetch(uTexture, b, 0).r, t.x), t.y));
}

void main() {
    vec2 stepUv = 1.0 / vec2(textureSize(uTexture, 0));
    float value = density(vUv);
    float antialias = max(fwidth(value), uSettings.x * 0.001);
    float alpha = smoothstep(uSettings.x - antialias, uSettings.x + antialias, value) * uSettings.y;
    vec2 slope = vec2(density(vUv + vec2(stepUv.x, 0.0)) - density(vUv - vec2(stepUv.x, 0.0)),
                      density(vUv + vec2(0.0, stepUv.y)) - density(vUv - vec2(0.0, stepUv.y))) / max(uSettings.x, 0.0001);
    slope.y *= uOrientation;
    vec3 normal = normalize(vec3(-slope * 4.0, 1.0));
    vec3 light = normalize(vec3(-0.5, -0.7, 0.6));
    float diffuse = 0.3 + 0.7 * max(0.0, dot(normal, light));
    float highlight = pow(max(0.0, dot(normal, normalize(light + vec3(0.0, 0.0, 1.0)))), 40.0);
    vec3 color = uColor.rgb * (diffuse + uSettings.z) + vec3(highlight * 1.6);
    fragColor = vec4(min(color * alpha, vec3(16000.0)), alpha);
}

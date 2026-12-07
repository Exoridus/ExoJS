#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTexture;
uniform float uOrientation;
uniform vec4 uControl;
uniform vec4 uViewport;
uniform vec4 uCover;
uniform vec4 uEdge;
out vec4 fragColor;

float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21) + vec2(uControl.w, uViewport.z) * 0.00031);
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
}
float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
               mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0)), f.x), f.y);
}
void main() {
    float presence = uControl.y;
    if (presence <= 0.0) { fragColor = uCover; return; }
    if (presence >= 1.0) { fragColor = texture(uTexture, vUv); return; }
    vec2 uv = vec2(vUv.x, 0.5 + (vUv.y - 0.5) * uOrientation);
    vec2 pixel = uv * uViewport.xy;
    vec2 centered = (uv - 0.5) * uViewport.xy / min(uViewport.x, uViewport.y);
    float threshold;
    float edgeWidth = 0.025;
    vec2 sampledUv = vUv;
    if (uControl.x < 0.5) {
        vec2 p = pixel / (uControl.z * 4.0);
        threshold = noise(p) * 0.65 + noise(p * 2.13) * 0.25 + noise(p * 4.39) * 0.1;
    } else if (uControl.x < 1.5) {
        threshold = hash21(floor(pixel / uControl.z));
        edgeWidth = 0.012;
    } else if (uControl.x < 2.5) {
        float angle = atan(centered.y, centered.x);
        float star = 0.66 + 0.34 * cos(angle * 5.0 - 1.570796327);
        float corner = length(uViewport.xy / min(uViewport.x, uViewport.y) * 0.5);
        threshold = length(centered) / (star * corner * 3.2);
        edgeWidth = max(0.001, 1.5 / min(uViewport.x, uViewport.y));
    } else {
        float radius = length(centered);
        float corner = length(uViewport.xy / min(uViewport.x, uViewport.y) * 0.5);
        threshold = radius / (corner * 1.05);
        edgeWidth = max(0.003, 2.0 / min(uViewport.x, uViewport.y));
        float band = exp(-abs(threshold - presence) * 45.0);
        vec2 offset = centered * (0.055 * band * sin(presence * 12.0));
        offset.y *= uOrientation;
        sampledUv = clamp(vUv + offset, vec2(0.0), vec2(1.0));
    }
    float visible = 1.0 - smoothstep(presence - edgeWidth, presence + edgeWidth, threshold);
    vec4 source = texture(uTexture, sampledUv);
    fragColor = mix(uCover, source, visible);
    float edge = (1.0 - smoothstep(0.0, edgeWidth * 2.0, abs(threshold - presence))) *
        smoothstep(0.0, 0.06, presence) * smoothstep(0.0, 0.06, 1.0 - presence);
    if (uControl.x < 0.5 || uControl.x > 2.5) {
        fragColor.rgb += uEdge.rgb * edge * 1.8;
    }
}

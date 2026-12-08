#version 300 es
precision highp float;
precision highp sampler2D;
uniform float uOrientation;
uniform vec4 uShape;
uniform vec4 uColor;
uniform sampler2D uImpacts;
in vec2 vUv;
out vec4 fragColor;

float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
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

float band(float x, float center, float width) {
    float d = (x - center) / max(width, 0.002);
    return exp(-d * d);
}

void main() {
    vec2 p = (vec2(vUv.x, 0.5 + (vUv.y - 0.5) * uOrientation) - 0.5) * 4.0;
    float radius = length(p);
    float angle = atan(p.y, p.x);
    float t = uShape.y;
    vec3 color = vec3(0.0);
    float alpha = 0.0;
    if (uShape.x < 0.5) {
        vec2 diskPoint = vec2(p.x, p.y * 3.8);
        float diskR = length(diskPoint);
        float theta = atan(diskPoint.y, diskPoint.x);
        float grain = noise(vec2(diskR * 13.0 - t * 1.6, theta * 5.0 + t));
        float filament = 0.2 + 0.45 * grain + 0.35 * pow(0.5 + 0.5 * sin(diskR * 42.0 + theta * 7.0 - t * 8.0 + grain * 9.0), 3.0);
        float disk = smoothstep(0.67, 0.9, diskR) * (1.0 - smoothstep(1.35, 1.88, diskR));
        disk *= filament * (0.36 + 0.64 * smoothstep(-1.6, 1.6, p.x));
        float hole = 1.0 - smoothstep(0.55, 0.565, radius);
        float photon = band(radius, 0.575, 0.009) + 0.35 * band(radius, 0.59, 0.028);
        float arc = band(radius, 0.77 + 0.05 * sin(angle * 2.0), 0.047) * (1.0 - smoothstep(-0.12, 0.06, p.y));
        arc *= 0.38 + 0.3 * noise(vec2(angle * 14.0 - t, radius * 9.0));
        vec3 gold = mix(vec3(1.0, 0.14, 0.015), vec3(1.0, 0.78, 0.35), smoothstep(-1.0, 1.5, p.x));
        color = (gold * disk * 1.8 + vec3(1.0, 0.72, 0.31) * photon + gold * arc) * (1.0 - hole) * uShape.z * uColor.rgb;
        alpha = max(hole, disk * 0.13);
    } else if (uShape.x < 1.5) {
        float flow = noise(vec2(angle * 3.0 - t * 0.4, radius * 9.0 - t * 0.7));
        float ring = band(radius, 1.0 + 0.025 * sin(angle * 7.0 + t * 2.0) + (flow - 0.5) * 0.045, uShape.w);
        float strands = 0.4 + 0.6 * pow(0.5 + 0.5 * sin(angle * 33.0 - t * 6.0 + radius * 31.0), 2.0);
        float filigree = band(radius, 1.17, 0.012) * (0.4 + 0.6 * step(0.2, sin(angle * 24.0 + t * 0.4)));
        float inner = (1.0 - smoothstep(0.7, 0.97, radius)) * (0.5 + 0.5 * sin(angle * 4.0 + radius * 20.0 - t * 2.0 + flow * 4.0));
        vec3 violet = vec3(0.3, 0.035, 0.65);
        color = (uColor.rgb * ring * (0.55 + strands) + mix(violet, uColor.rgb, flow) * inner * 0.13 + uColor.rgb * filigree * 0.65) * uShape.z;
        alpha = (1.0 - smoothstep(0.92, 1.0, radius)) * 0.52 + ring * 0.08;
    } else {
        float inside = 1.0 - smoothstep(0.98, 1.0, radius);
        vec2 lattice = p * 13.0 / (0.75 + 0.25 * sqrt(max(0.0, 1.0 - radius * radius)));
        float grid = pow(abs(sin(lattice.x) * sin(lattice.x * 0.5 + lattice.y * 0.866) * sin(lattice.x * 0.5 - lattice.y * 0.866)), 0.2);
        float edge = band(radius, 0.98, 0.018) + band(radius, 0.95, 0.06) * 0.35;
        float energy = edge + inside * (0.04 + (1.0 - grid) * 0.11);
        for (int i = 0; i < 8; i++) {
            vec4 impact = texelFetch(uImpacts, ivec2(i, 0), 0);
            float age = impact.z;
            if (age >= 0.0 && age < 1.8) {
                float d = length(p - impact.xy);
                energy += band(d, age * 1.6, 0.035 + age * 0.025) * exp(-age * 2.0) * impact.w * inside * 3.5;
            }
        }
        color = uColor.rgb * energy * uShape.z;
        alpha = inside * 0.08 + edge * 0.12;
    }
    fragColor = vec4(clamp(color, vec3(0.0), vec3(16000.0)), clamp(alpha, 0.0, 1.0));
}

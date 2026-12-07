@group(0) @binding(3) var<uniform> uOrientation: f32;
struct OpticalUniforms {
    shape: vec4<f32>,
    color: vec4<f32>,
};
@group(1) @binding(0) var<uniform> optical: OpticalUniforms;
@group(1) @binding(1) var uImpacts: texture_2d<f32>;
@group(1) @binding(2) var uImpactsSampler: sampler;

fn hash21(position: vec2<f32>) -> f32 {
    var p = fract(position * vec2<f32>(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
}

fn noise(p: vec2<f32>) -> f32 {
    let i = floor(p);
    var f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash21(i), hash21(i + vec2<f32>(1.0, 0.0)), f.x),
               mix(hash21(i + vec2<f32>(0.0, 1.0)), hash21(i + vec2<f32>(1.0)), f.x), f.y);
}

fn band(x: f32, center: f32, width: f32) -> f32 {
    let d = (x - center) / max(width, 0.002);
    return exp(-d * d);
}

@fragment
fn fragmentMain(@location(0) vUv: vec2<f32>) -> @location(0) vec4<f32> {
    let p = (vec2<f32>(vUv.x, 0.5 + (vUv.y - 0.5) * uOrientation) - 0.5) * 4.0;
    let radius = length(p);
    let angle = atan2(p.y, p.x);
    let t = optical.shape.y;
    var color = vec3<f32>(0.0);
    var alpha = 0.0;
    if (optical.shape.x < 0.5) {
        let diskPoint = vec2<f32>(p.x, p.y * 3.8);
        let diskR = length(diskPoint);
        let theta = atan2(diskPoint.y, diskPoint.x);
        let grain = noise(vec2<f32>(diskR * 13.0 - t * 1.6, theta * 5.0 + t));
        let filament = 0.2 + 0.45 * grain + 0.35 * pow(0.5 + 0.5 * sin(diskR * 42.0 + theta * 7.0 - t * 8.0 + grain * 9.0), 3.0);
        var disk = smoothstep(0.67, 0.9, diskR) * (1.0 - smoothstep(1.35, 1.88, diskR));
        disk *= filament * (0.36 + 0.64 * smoothstep(-1.6, 1.6, p.x));
        let hole = 1.0 - smoothstep(0.55, 0.565, radius);
        let photon = band(radius, 0.575, 0.009) + 0.35 * band(radius, 0.59, 0.028);
        var arc = band(radius, 0.77 + 0.05 * sin(angle * 2.0), 0.047) * (1.0 - smoothstep(-0.12, 0.06, p.y));
        arc *= 0.38 + 0.3 * noise(vec2<f32>(angle * 14.0 - t, radius * 9.0));
        let gold = mix(vec3<f32>(1.0, 0.14, 0.015), vec3<f32>(1.0, 0.78, 0.35), smoothstep(-1.0, 1.5, p.x));
        color = (gold * disk * 1.8 + vec3<f32>(1.0, 0.72, 0.31) * photon + gold * arc) * (1.0 - hole) * optical.shape.z * optical.color.rgb;
        alpha = max(hole, disk * 0.13);
    } else if (optical.shape.x < 1.5) {
        let flow = noise(vec2<f32>(angle * 3.0 - t * 0.4, radius * 9.0 - t * 0.7));
        let ring = band(radius, 1.0 + 0.025 * sin(angle * 7.0 + t * 2.0) + (flow - 0.5) * 0.045, optical.shape.w);
        let strands = 0.4 + 0.6 * pow(0.5 + 0.5 * sin(angle * 33.0 - t * 6.0 + radius * 31.0), 2.0);
        let filigree = band(radius, 1.17, 0.012) * (0.4 + 0.6 * step(0.2, sin(angle * 24.0 + t * 0.4)));
        let inner = (1.0 - smoothstep(0.7, 0.97, radius)) * (0.5 + 0.5 * sin(angle * 4.0 + radius * 20.0 - t * 2.0 + flow * 4.0));
        let violet = vec3<f32>(0.3, 0.035, 0.65);
        color = (optical.color.rgb * ring * (0.55 + strands) + mix(violet, optical.color.rgb, flow) * inner * 0.13 + optical.color.rgb * filigree * 0.65) * optical.shape.z;
        alpha = (1.0 - smoothstep(0.92, 1.0, radius)) * 0.52 + ring * 0.08;
    } else {
        let inside = 1.0 - smoothstep(0.98, 1.0, radius);
        let lattice = p * 13.0 / (0.75 + 0.25 * sqrt(max(0.0, 1.0 - radius * radius)));
        let grid = pow(abs(sin(lattice.x) * sin(lattice.x * 0.5 + lattice.y * 0.866) * sin(lattice.x * 0.5 - lattice.y * 0.866)), 0.2);
        let edge = band(radius, 0.98, 0.018) + band(radius, 0.95, 0.06) * 0.35;
        var energy = edge + inside * (0.04 + (1.0 - grid) * 0.11);
        for (var i = 0; i < 8; i++) {
            let impact = textureLoad(uImpacts, vec2<i32>(i, 0), 0);
            let age = impact.z;
            if (age >= 0.0 && age < 1.8) {
                let d = length(p - impact.xy);
                energy += band(d, age * 1.6, 0.035 + age * 0.025) * exp(-age * 2.0) * impact.w * inside * 3.5;
            }
        }
        color = optical.color.rgb * energy * optical.shape.z;
        alpha = inside * 0.08 + edge * 0.12;
    }
    return vec4<f32>(clamp(color, vec3<f32>(0.0), vec3<f32>(16000.0)), clamp(alpha, 0.0, 1.0));
}

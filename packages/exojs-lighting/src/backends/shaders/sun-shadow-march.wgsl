@group(0) @binding(1) var uTexture: texture_2d<f32>;
@group(0) @binding(2) var uSampler: sampler;
// Row 0: visible origin.xy, depth span, strip span. Row 1: travel direction.xy.
@group(1) @binding(1) var uLights: texture_2d<f32>;

fn clipAxis(origin: f32, direction: f32) -> vec2<f32> {
    if (direction == 0.0) {
        return select(vec2<f32>(1e20, -1e20), vec2<f32>(-1e20, 1e20), abs(origin) <= 1.0);
    }

    let ends = (vec2<f32>(-1.0, 1.0) - origin) / direction;

    return vec2<f32>(min(ends.x, ends.y), max(ends.x, ends.y));
}

@fragment
fn fragmentMain(@location(0) vUv: vec2<f32>) -> @location(0) vec4<f32> {
    let bin = i32(floor(vUv.x * uniforms.uBins));
    let row = i32(floor(vUv.y * uniforms.uRows));
    let light = textureLoad(uLights, vec2<i32>(row, 0), 0);
    let direction = textureLoad(uLights, vec2<i32>(row, 1), 0).xy;

    if (light.z <= 0.0) {
        return vec4<f32>(1.0, 0.0, 0.0, 1.0);
    }

    let across = (f32(bin) + 0.5) * light.w / uniforms.uBins;
    let start = light.xy + vec2<f32>(-direction.y, direction.x) * across;
    let origin = vec2<f32>(dot(uniforms.uToField.xy, start), dot(uniforms.uToField.zw, start)) + uniforms.uFieldOffset;
    let ray = vec2<f32>(dot(uniforms.uToField.xy, direction), dot(uniforms.uToField.zw, direction));
    let xRange = clipAxis(origin.x, ray.x);
    let yRange = clipAxis(origin.y, ray.y);
    // Begin upstream at the mask boundary, including its rounding candidate.
    let first = floor(max(xRange.x, yRange.x) / uniforms.uStep);
    let last = min(xRange.y, yRange.y) + uniforms.uStep;
    var walked = light.z;

    for (var taken: i32 = 0; taken < i32(uniforms.uMaxSteps); taken = taken + 1) {
        let distance = (first + f32(taken)) * uniforms.uStep;

        if (distance >= light.z || distance > last) {
            break;
        }

        let world = start + direction * distance;
        let clip = vec2<f32>(dot(uniforms.uToField.xy, world), dot(uniforms.uToField.zw, world)) + uniforms.uFieldOffset;
        let uv = vec2<f32>(clip.x, -clip.y) * 0.5 + 0.5;

        if (all(uv >= vec2<f32>(0.0)) && all(uv <= vec2<f32>(1.0)) && textureSampleLevel(uTexture, uSampler, uv, 0.0).a > 0.5) {
            walked = distance;
            break;
        }
    }

    let scaledDepth = (walked / light.z) * 2048.0;
    return vec4<f32>(floor(scaledDepth) / 2048.0, fract(scaledDepth), 0.0, 1.0);
}

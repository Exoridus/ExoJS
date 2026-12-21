// The occluder mask, covering the camera's view and a margin around it.
@group(0) @binding(1) var uTexture: texture_2d<f32>;
@group(0) @binding(2) var uSampler: sampler;
// One column per light: row 0 is (x, y, reach, 0), row 1 is (axisX, axisY, 0, 0).
// The filter binds a sampler of its own beside it at binding 2; the march reads
// texels by index and never samples between them.
@group(1) @binding(1) var uLights: texture_2d<f32>;

const PI: f32 = 3.14159265359;

fn clipAxis(origin: f32, direction: f32, reach: f32) -> vec2<f32> {
    if (direction == 0.0) {
        return select(vec2<f32>(reach, 0.0), vec2<f32>(0.0, reach), abs(origin) <= 1.0);
    }

    let ends = (vec2<f32>(-1.0, 1.0) - origin) / direction;

    return vec2<f32>(min(ends.x, ends.y), max(ends.x, ends.y));
}

// WebGPU writes the render target top-down, so clip +1 is the first row.
fn maskBlocked(world: vec2<f32>) -> bool {
    let clip = vec2<f32>(dot(uniforms.uToField.xy, world), dot(uniforms.uToField.zw, world)) + uniforms.uFieldOffset;
    let uv = vec2<f32>(clip.x, -clip.y) * 0.5 + 0.5;

    return all(uv >= vec2<f32>(0.0)) && all(uv <= vec2<f32>(1.0)) && textureSampleLevel(uTexture, uSampler, uv, 0.0).a > 0.5;
}

@fragment
fn fragmentMain(@location(0) vUv: vec2<f32>) -> @location(0) vec4<f32> {
    // One texel per bin, one row per light; see `shadow-march.frag`.
    let bin = i32(floor(vUv.x * uniforms.uBins));
    let row = i32(floor(vUv.y * uniforms.uRows));

    let light = textureLoad(uLights, vec2<i32>(row, 0), 0);
    let axis = textureLoad(uLights, vec2<i32>(row, 1), 0);
    let reach = light.z;

    // A row past the last active light, and a light with no reach at all: both
    // read as "nothing blocks" rather than as a shadow over everything.
    if (reach <= 0.0) {
        return vec4<f32>(0.0, 0.0, 1.0, 1.0);
    }

    // Bin centres, where the CPU builder measures a bin an occluder covers
    // whole. The march cannot tell a partly covered bin, so its silhouettes
    // stay accurate to half a bin plus a step.
    let angle = -PI + (f32(bin) + 0.5) * (2.0 * PI / uniforms.uBins);
    let local = vec2<f32>(cos(angle), sin(angle));
    // The rows are built in the light's own frame, so the bin's direction has to
    // be turned back into the world by the light's axis.
    let direction = vec2<f32>(axis.x * local.x - axis.y * local.y, axis.y * local.x + axis.x * local.y);
    let origin = vec2<f32>(dot(uniforms.uToField.xy, light.xy), dot(uniforms.uToField.zw, light.xy)) + uniforms.uFieldOffset;
    let ray = vec2<f32>(dot(uniforms.uToField.xy, direction), dot(uniforms.uToField.zw, direction));
    let xRange = clipAxis(origin.x, ray.x, reach);
    let yRange = clipAxis(origin.y, ray.y, reach);
    // Keep border candidates that clipping can round out; see `shadow-march.frag`.
    let first = max(1.0, floor(max(xRange.x, yRange.x) / uniforms.uStep));
    let last = min(xRange.y, yRange.y) + uniforms.uStep;

    var walked = reach;

    for (var taken: i32 = 0; taken < i32(uniforms.uMaxSteps); taken = taken + 1) {
        let distance = (first + f32(taken)) * uniforms.uStep;

        if (distance >= reach || distance > last) {
            break;
        }

        if (maskBlocked(light.xy + direction * distance)) {
            walked = distance;

            break;
        }
    }

    // Bisect the last step; see `shadow-march.frag`.
    if (walked < reach) {
        var open = max(walked - uniforms.uStep, 0.0);

        for (var split = 0; split < 4; split = split + 1) {
            let middle = 0.5 * (open + walked);

            if (maskBlocked(light.xy + direction * middle)) {
                walked = middle;
            } else {
                open = middle;
            }
        }
    }

    // The high part survives half precision exactly; see `shadow-march.frag`.
    let scaledDepth = (walked / reach) * 2048.0;
    let highDepth = floor(scaledDepth) / 2048.0;
    return vec4<f32>(fract(scaledDepth), 0.0, highDepth, highDepth);
}

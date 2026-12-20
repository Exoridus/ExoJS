// Bounded gather of a borrowed scalar field's emission into the light target.
// The engine prepends the instancing contract.
struct VertexInput {
    @location(0) position: vec2<f32>,
    @location(6) nodeIndex: u32,
};

struct VertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) world: vec2<f32>,
};

@group(2) @binding(1) var u_emission: texture_2d<f32>;
@group(2) @binding(2) var u_emissionSampler: sampler;

/** Golden-angle step: consecutive taps spread evenly over the disc. */
const GOLDEN_ANGLE: f32 = 2.39996323;

@vertex
fn vertexMain(input: VertexInput) -> VertexOutput {
    var output: VertexOutput;

    output.position = vec4<f32>(exoInstanceClipPosition(input.position, input.nodeIndex), 0.0, 1.0);
    output.world = uniforms.u_emissionRect.xy + uniforms.u_emissionRect.zw * input.position;

    return output;
}

// See `field-emission.frag`.
fn emissionTexel(texel: vec2<i32>, size: vec2<i32>) -> vec3<f32> {
    if (any(texel < vec2<i32>(0)) || any(texel >= size)) {
        return vec3<f32>(0.0);
    }
    let value = textureLoad(u_emission, texel, 0);
    let channel = i32(uniforms.u_emissionControls.z);
    return select(vec3<f32>(value[min(channel, 3)]), value.rgb, channel > 3);
}

// Manual bilinear reconstruction with zero outside the domain, so an edge texel
// is not stretched past the field and no float-filterable format is needed.
fn emissionAt(world: vec2<f32>) -> vec3<f32> {
    var uv = (world - uniforms.u_emissionDomain.xy) / uniforms.u_emissionDomain.zw;
    uv.y = 0.5 + (uv.y - 0.5) * uniforms.u_emissionControls.y;
    let size = vec2<i32>(textureDimensions(u_emission));
    let p = uv * vec2<f32>(size) - 0.5;
    if (any(p < vec2<f32>(-1.0)) || any(p > vec2<f32>(size))) {
        return vec3<f32>(0.0);
    }
    let a = vec2<i32>(floor(p));
    let f = p - floor(p);
    let value = mix(mix(emissionTexel(a, size), emissionTexel(a + vec2<i32>(1, 0), size), f.x),
                    mix(emissionTexel(a + vec2<i32>(0, 1), size), emissionTexel(a + vec2<i32>(1, 1), size), f.x), f.y);
    return clamp(value - uniforms.u_emissionControls.w, vec3<f32>(0.0), vec3<f32>(65504.0));
}

@fragment
fn fragmentMain(input: VertexOutput) -> @location(0) vec4<f32> {
    let count = i32(uniforms.u_emissionControls.x);
    let radius = uniforms.u_emissionColor.w;
    var total = vec3<f32>(0.0);
    var weights = 0.0;
    for (var i = 0; i < 64; i++) {
        if (i >= count) { break; }
        // Squared distance fraction, area-uniform over the disc; the weight reaches zero at the rim.
        let reach = (f32(i) + 0.5) / f32(count);
        let angle = f32(i) * GOLDEN_ANGLE;
        let weight = (1.0 - reach) * (1.0 - reach);
        total += weight * emissionAt(input.world + vec2<f32>(cos(angle), sin(angle)) * (sqrt(reach) * radius));
        weights += weight;
    }
    return vec4<f32>(uniforms.u_emissionColor.rgb * (total / weights), 1.0);
}

@group(0) @binding(1) var uTexture: texture_2d<f32>;
@group(0) @binding(2) var uSampler: sampler;
@group(1) @binding(1) var uRadiance: texture_2d<f32>;
@group(1) @binding(2) var uRadianceSampler: sampler;
@group(1) @binding(3) var uDiffuse: texture_2d<f32>;
@group(1) @binding(4) var uDiffuseSampler: sampler;

const VB_PI: f32 = 3.141592653589793;
const VB_HALF_PI: f32 = 1.5707963267948966;
const VB_SECTOR: f32 = 0.09817477042468103;
const VB_MAX_STEPS: i32 = 256;

fn vbPosition(uv: vec2<f32>, depth: f32) -> vec3<f32> {
    let local = (uv - uniforms.viewport.xy) / uniforms.viewport.zw;
    let ndc = vec2<f32>(2.0 * local.x - 1.0, 1.0 - 2.0 * local.y);
    let nearH = uniforms.inverseViewProjection * vec4<f32>(ndc, uniforms.eye.w, 1.0);
    let farH = uniforms.inverseViewProjection * vec4<f32>(ndc, 0.5, 1.0);
    let a = nearH.xyz / nearH.w;
    let b = farH.xyz / farH.w;
    return a + (b - a) * ((depth - dot(a - uniforms.eye.xyz, uniforms.forward.xyz)) / dot(b - a, uniforms.forward.xyz));
}

fn vbInside(uv: vec2<f32>) -> bool {
    return all(uv >= uniforms.viewport.xy) && all(uv < uniforms.viewport.xy + uniforms.viewport.zw);
}

fn vbWrap(angle: f32) -> f32 {
    return angle - floor((angle + VB_PI) / (2.0 * VB_PI)) * (2.0 * VB_PI);
}

fn vbRange(low: f32, high: f32) -> u32 {
    // Sector centers must lie in the observed interval. No undefined 32-bit shift.
    let start = u32(clamp(ceil((low + VB_HALF_PI) / VB_SECTOR - 0.5), 0.0, 32.0));
    let end = u32(clamp(ceil((high + VB_HALF_PI) / VB_SECTOR - 0.5), 0.0, 32.0));
    if (end <= start) { return 0u; }
    let count = end - start;
    if (count == 32u) { return 0xffffffffu; }
    return (0xffffffffu >> (32u - count)) << start;
}

fn vbInterval(first: f32, second: f32) -> u32 {
    var low = min(first, second);
    var high = max(first, second);
    if (low > VB_HALF_PI) { low -= 2.0 * VB_PI; high -= 2.0 * VB_PI; }
    if (high < -VB_HALF_PI) { low += 2.0 * VB_PI; high += 2.0 * VB_PI; }
    return vbRange(clamp(low, -VB_HALF_PI, VB_HALF_PI), clamp(high, -VB_HALF_PI, VB_HALF_PI));
}

fn vbIntegral(theta: f32, normalAngle: f32) -> f32 {
    let sine = sin(theta);
    return sign(theta) * (0.5 * cos(normalAngle) * sine * sine + sin(normalAngle) * (0.5 * theta - 0.25 * sin(2.0 * theta)));
}

fn vbWeight(inputBits: u32, normalAngle: f32, projectedLength: f32) -> f32 {
    var bits = inputBits;
    var result = 0.0;
    for (var index = 0; index < 32; index++) {
        if (bits == 0u) { break; }
        let low = normalAngle - VB_HALF_PI + f32(firstTrailingBit(bits)) * VB_SECTOR;
        let high = low + VB_SECTOR;
        result += max(projectedLength * (vbIntegral(high, normalAngle) - vbIntegral(low, normalAngle)), 0.0);
        bits &= bits - 1u;
    }
    return result;
}

@fragment
fn fragmentMain(@location(0) vUv: vec2<f32>) -> @location(0) vec4<f32> {
    let dimensions = vec2<f32>(textureDimensions(uTexture));
    let uv = (floor(vUv * dimensions) + 0.5) / dimensions;
    let surface = textureSampleLevel(uTexture, uSampler, uv, 0.0);
    let response = textureSampleLevel(uDiffuse, uDiffuseSampler, uv, 0.0).rgb;
    if (!vbInside(uv) || surface.a <= 0.0 || dot(surface.xyz, surface.xyz) < 0.25 || max(max(response.r, response.g), response.b) <= 0.0) {
        return vec4<f32>(0.0, 0.0, 0.0, 1.0);
    }

    let position = vbPosition(uv, surface.a);
    let normal = normalize(surface.xyz);
    let viewDirection = normalize(vbPosition(uv, max(surface.a * 0.5, 1e-5)) - position);
    let sliceCount = i32(clamp(uniforms.sampling.z, 1.0, 8.0));
    let stepCount = i32(clamp(uniforms.sampling.w, 1.0, f32(VB_MAX_STEPS)));
    let radius = uniforms.sampling.x;
    let thickness = uniforms.sampling.y;
    let clipPosition = uniforms.viewProjection * vec4<f32>(position, 1.0);
    // Slices are uniform in azimuth around the view direction, as the projected solid-angle decomposition requires.
    var screenX = vbPosition(uv + vec2<f32>(1.0 / dimensions.x, 0.0), surface.a) - position;
    screenX -= viewDirection * dot(screenX, viewDirection);
    if (dot(screenX, screenX) < 1e-14) {
        return vec4<f32>(0.0, 0.0, 0.0, 1.0);
    }
    let sliceX = normalize(screenX);
    let sliceY = cross(viewDirection, sliceX);
    var incoming = vec3<f32>(0.0);
    var occupiedWeight = 0.0;
    var totalWeight = 0.0;

    for (var slice = 0; slice < 8; slice++) {
        if (slice >= sliceCount) { break; }
        let phi = (f32(slice) + 0.5) * VB_PI / f32(sliceCount);
        let tangent = sliceX * cos(phi) + sliceY * sin(phi);
        let normalView = dot(normal, viewDirection);
        let normalTangent = dot(normal, tangent);
        let projectedLength = length(vec2<f32>(normalView, normalTangent));
        if (projectedLength < 1e-6) { continue; }
        let normalAngle = atan2(normalTangent, normalView);
        var weightAngle = normalAngle;
        if (weightAngle > VB_HALF_PI) { weightAngle -= VB_PI; }
        if (weightAngle < -VB_HALF_PI) { weightAngle += VB_PI; }
        totalWeight += projectedLength * (cos(weightAngle) + weightAngle * sin(weightAngle));
        let clipTangent = uniforms.viewProjection * vec4<f32>(tangent, 0.0);
        let projectedRadius = 0.5 * radius * uniforms.viewport.zw * (clipTangent.xy * clipPosition.w - clipPosition.xy * clipTangent.w) / (clipPosition.w * clipPosition.w);
        let uvRadius = vec2<f32>(projectedRadius.x, -projectedRadius.y);
        let count = clamp(i32(ceil(length(uvRadius * dimensions))), 1, stepCount);
        var occupied = 0u;

        for (var side = 0; side < 2; side++) {
            let direction = select(-1.0, 1.0, side == 0);
            var previousValid = false;
            var previousPosition = vec3<f32>(0.0);
            var previousNormal = vec3<f32>(0.0);
            var previousAngle = 0.0;
            for (var step = 1; step <= VB_MAX_STEPS; step++) {
                if (step > count || occupied == 0xffffffffu) { break; }
                let lineUv = uv + uvRadius * (direction * f32(step) / f32(count));
                if (!vbInside(lineUv)) { break; }
                let texelUv = (floor(lineUv * dimensions) + 0.5) / dimensions;
                let sampleSurface = textureSampleLevel(uTexture, uSampler, texelUv, 0.0);
                if (sampleSurface.a <= 0.0) { previousValid = false; continue; }
                let sampleNormal = normalize(sampleSurface.xyz);
                // The texel center lies off the slice lineStep; its local plane gives the on-lineStep surface point.
                let linePosition = vbPosition(lineUv, sampleSurface.a);
                let lineStep = vbPosition(lineUv, sampleSurface.a * 2.0) - linePosition;
                let denominator = dot(lineStep, sampleNormal);
                var offset = 0.0;
                if (abs(denominator) > 1e-6) { offset = dot(vbPosition(texelUv, sampleSurface.a) - linePosition, sampleNormal) / denominator; }
                if (abs(offset) * length(lineStep) > thickness) { offset = 0.0; }
                let samplePosition = linePosition + lineStep * offset;
                let delta = samplePosition - position;
                let distanceSquared = dot(delta, delta);
                if (distanceSquared < 1e-8 || distanceSquared > radius * radius) { previousValid = false; continue; }
                let back = delta - viewDirection * thickness;
                let frontAngle = atan2(dot(delta, tangent), dot(delta, viewDirection));
                let backAngle = atan2(dot(back, tangent), dot(back, viewDirection));
                let first = vbWrap(frontAngle - normalAngle);
                var mask = vbInterval(first, first + vbWrap(backAngle - frontAngle));
                if (previousValid && dot(previousNormal, sampleNormal) > 0.95 && abs(dot(samplePosition - previousPosition, previousNormal)) <= thickness) {
                    mask |= vbInterval(previousAngle, previousAngle + vbWrap(first - previousAngle));
                }
                previousValid = true;
                previousPosition = samplePosition;
                previousNormal = sampleNormal;
                previousAngle = first;
                let fresh = mask & ~occupied;
                occupied |= mask;
                let weight = vbWeight(fresh, weightAngle, projectedLength);
                occupiedWeight += weight;
                if (weight > 0.0 && dot(sampleNormal, -delta) > 0.0) {
                    incoming += textureSampleLevel(uRadiance, uRadianceSampler, texelUv, 0.0).rgb * weight;
                }
            }
        }
    }

    let inverseWeight = 1.0 / max(totalWeight, 1e-6);
    return vec4<f32>(max(incoming * inverseWeight, vec3<f32>(0.0)), clamp(1.0 - occupiedWeight * inverseWeight, 0.0, 1.0));
}

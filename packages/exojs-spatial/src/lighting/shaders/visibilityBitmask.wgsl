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

fn vbInterval(first: f32, second: f32) -> u32 {
    var low = min(first, second);
    var high = max(first, second);
    if (low > VB_HALF_PI) { low -= 2.0 * VB_PI; high -= 2.0 * VB_PI; }
    if (high < -VB_HALF_PI) { low += 2.0 * VB_PI; high += 2.0 * VB_PI; }
    // Sector centers must lie in the observed interval. No undefined 32-bit shift.
    let start = u32(clamp(ceil((low + VB_HALF_PI) / VB_SECTOR - 0.5), 0.0, 32.0));
    let end = u32(clamp(ceil((high + VB_HALF_PI) / VB_SECTOR - 0.5), 0.0, 32.0));
    if (end <= start) { return 0u; }
    if (end - start == 32u) { return 0xffffffffu; }
    return (0xffffffffu >> (32u - end + start)) << start;
}

fn vbIntegral(theta: f32, normalAngle: f32) -> f32 {
    let sine = sin(theta);
    return sign(theta) * (0.5 * cos(normalAngle) * sine * sine + sin(normalAngle) * (0.5 * theta - 0.25 * sin(2.0 * theta)));
}

fn vbWeight(input: u32, normalAngle: f32, projected: f32) -> f32 {
    var bits = input;
    var result = 0.0;
    for (var index = 0; index < 32; index++) {
        if (bits == 0u) { break; }
        let low = normalAngle - VB_HALF_PI + f32(firstTrailingBit(bits)) * VB_SECTOR;
        result += max(projected * (vbIntegral(low + VB_SECTOR, normalAngle) - vbIntegral(low, normalAngle)), 0.0);
        bits &= bits - 1u;
    }
    return result;
}

@fragment
fn fragmentMain(@location(0) vUv: vec2<f32>) -> @location(0) vec4<f32> {
    let size = vec2<f32>(textureDimensions(uTexture));
    let uv = (floor(vUv * size) + 0.5) / size;
    let surface = textureSampleLevel(uTexture, uSampler, uv, 0.0);
    let albedo = textureSampleLevel(uDiffuse, uDiffuseSampler, uv, 0.0).rgb;
    if (!vbInside(uv) || surface.a <= 0.0 || dot(surface.xyz, surface.xyz) < 0.25 || dot(albedo, vec3<f32>(1.0)) <= 0.0) {
        return vec4<f32>(0.0, 0.0, 0.0, 1.0);
    }

    let position = vbPosition(uv, surface.a);
    let normal = normalize(surface.xyz);
    let view = normalize(vbPosition(uv, max(surface.a * 0.5, 1e-5)) - position);
    let slices = i32(clamp(uniforms.sampling.z, 1.0, 8.0));
    let steps = i32(clamp(uniforms.sampling.w, 1.0, f32(VB_MAX_STEPS)));
    let radius = uniforms.sampling.x;
    let thickness = uniforms.sampling.y;
    let clip = uniforms.viewProjection * vec4<f32>(position, 1.0);
    // Slices are uniform in azimuth around the view direction, as the projected solid-angle decomposition requires.
    let screenX = vbPosition(uv + vec2<f32>(1.0 / size.x, 0.0), surface.a) - position;
    let sliceX = normalize(screenX - view * dot(screenX, view));
    let sliceY = cross(view, sliceX);
    var incoming = vec3<f32>(0.0);
    var covered = 0.0;
    var total = 0.0;

    for (var slice = 0; slice < 8; slice++) {
        if (slice >= slices) { break; }
        let phi = (f32(slice) + 0.5) * VB_PI / f32(slices);
        let tangent = sliceX * cos(phi) + sliceY * sin(phi);
        let nv = dot(normal, view);
        let nt = dot(normal, tangent);
        let projected = length(vec2<f32>(nv, nt));
        if (projected < 1e-6) { continue; }
        let normalAngle = atan2(nt, nv);
        let weightAngle = normalAngle - VB_PI * round(normalAngle / VB_PI);
        total += projected * (cos(weightAngle) + weightAngle * sin(weightAngle));
        let clipT = uniforms.viewProjection * vec4<f32>(tangent, 0.0);
        let reach = 0.5 * radius * uniforms.viewport.zw * (clipT.xy * clip.w - clip.xy * clipT.w) / (clip.w * clip.w);
        let uvRadius = vec2<f32>(reach.x, -reach.y);
        let count = clamp(i32(ceil(length(uvRadius * size))), 1, steps);
        var occupied = 0u;

        for (var side = 0; side < 2; side++) {
            let direction = 1.0 - 2.0 * f32(side);
            var lastPos = vec3<f32>(0.0);
            var lastNormal = vec3<f32>(0.0);
            var lastAngle = 0.0;
            for (var step = 1; step <= VB_MAX_STEPS; step++) {
                if (step > count || occupied == 0xffffffffu) { break; }
                let lineUv = uv + uvRadius * (direction * f32(step) / f32(count));
                if (!vbInside(lineUv)) { break; }
                let texelUv = (floor(lineUv * size) + 0.5) / size;
                let hit = textureSampleLevel(uTexture, uSampler, texelUv, 0.0);
                if (hit.a <= 0.0) { lastNormal = vec3<f32>(0.0); continue; }
                let hitNormal = normalize(hit.xyz);
                // Reconstruct on the exact slice line: a texel-center position lies off the slice plane.
                let hitPos = vbPosition(lineUv, hit.a);
                let delta = hitPos - position;
                if (dot(delta, delta) < 1e-8 || dot(delta, delta) > radius * radius) { lastNormal = vec3<f32>(0.0); continue; }
                let back = delta - view * thickness;
                if (dot(back, back) < 1e-10) { lastNormal = vec3<f32>(0.0); continue; }
                let front = atan2(dot(delta, tangent), dot(delta, view));
                let rear = atan2(dot(back, tangent), dot(back, view));
                let first = vbWrap(front - normalAngle);
                var mask = vbInterval(first, first + vbWrap(rear - front));
                // A zero last normal marks a gap; consecutive samples of one surface occupy the span between them.
                if (dot(lastNormal, hitNormal) > 0.95 && abs(dot(hitPos - lastPos, lastNormal)) <= thickness) {
                    mask |= vbInterval(lastAngle, lastAngle + vbWrap(first - lastAngle));
                }
                lastPos = hitPos;
                lastNormal = hitNormal;
                lastAngle = first;
                let fresh = mask & ~occupied;
                occupied |= mask;
                let weight = vbWeight(fresh, weightAngle, projected);
                covered += weight;
                if (weight > 0.0 && dot(hitNormal, -delta) > 0.0) {
                    incoming += textureSampleLevel(uRadiance, uRadianceSampler, texelUv, 0.0).rgb * weight;
                }
            }
        }
    }

    let invTotal = 1.0 / max(total, 1e-6);
    return vec4<f32>(max(incoming * invTotal, vec3<f32>(0.0)), clamp(1.0 - covered * invTotal, 0.0, 1.0));
}

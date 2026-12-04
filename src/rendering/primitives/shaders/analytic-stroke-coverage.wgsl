struct VertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) localPosition: vec2<f32>,
    @location(1) color: vec4<f32>,
    @location(2) tint: vec4<f32>,
    @location(3) @interpolate(flat) halfLength: f32,
    @location(4) pixelPosition: vec2<f32>,
};

// The projection of a square pixel has a trapezoidal distribution. Its CDF
// integrates diagonal strips without replacing the square by an L2 ramp.
fn projectionCdf(value: f32, gradient: vec2<f32>) -> f32 {
    let extent = abs(gradient);
    let major = max(extent.x, extent.y);
    let minor = min(extent.x, extent.y);
    if (major == 0.0) {
        return select(0.0, 1.0, value >= 0.0);
    }
    let x = value / major;
    let ratio = minor / major;
    let support = 0.5 * (1.0 + ratio);
    let plateau = 0.5 * (1.0 - ratio);
    if (x <= -support) {
        return 0.0;
    }
    if (x >= support) {
        return 1.0;
    }
    if (x < -plateau) {
        let tail = x + support;
        return 0.5 * tail * (tail / ratio);
    }
    if (x > plateau) {
        let tail = support - x;
        return 1.0 - 0.5 * tail * (tail / ratio);
    }
    return 0.5 + x;
}

fn intervalCoverage(value: f32, gradient: vec2<f32>) -> f32 {
    return projectionCdf(1.0 - value, gradient) - projectionCdf(-1.0 - value, gradient);
}

fn cross2(a: vec2<f32>, b: vec2<f32>) -> f32 {
    return a.x * b.y - a.y * b.x;
}

// Green's theorem with -clamp(y,-1,1) dx. Clip the pixel edge to the
// rectangle's x interval; the added vertical edges have zero contribution.
fn rectangleEdgeArea(p: vec2<f32>, q: vec2<f32>, halfLength: f32) -> f32 {
    let delta = q.x - p.x;
    if (delta == 0.0) {
        return 0.0;
    }
    let first = (-halfLength - p.x) / delta;
    let last = (halfLength - p.x) / delta;
    let start = max(0.0, min(first, last));
    let end = min(1.0, max(first, last));
    if (end <= start) {
        return 0.0;
    }
    let y0 = mix(p.y, q.y, start);
    let y1 = mix(p.y, q.y, end);
    let lower = min(y0, y1);
    let upper = max(y0, y1);
    var average: f32;
    if (upper <= -1.0) {
        average = -1.0;
    } else if (lower >= 1.0) {
        average = 1.0;
    } else if (upper == lower) {
        average = lower;
    } else {
        let low = max(lower, -1.0);
        let high = min(upper, 1.0);
        average = (0.5 * (high - low) * (high + low)
            + max(upper - 1.0, 0.0) - max(-1.0 - lower, 0.0)) / (upper - lower);
    }
    return -(end - start) * delta * average;
}

// Exact unit-circle/polygon edge integral: straight segments inside the
// circle contribute triangle area; outside segments contribute sector area.
fn circleEdgeArea(p: vec2<f32>, q: vec2<f32>) -> f32 {
    let delta = q - p;
    let squaredLength = dot(delta, delta);
    if (squaredLength == 0.0) {
        return 0.0;
    }
    let middle = -dot(p, delta) / squaredLength;
    let nearest = p + middle * delta;
    let squaredHeight = 1.0 - dot(nearest, nearest);
    if (squaredHeight <= 0.0) {
        return 0.5 * atan2(cross2(p, q), dot(p, q));
    }
    let span = sqrt(squaredHeight / squaredLength);
    let start = clamp(middle - span, 0.0, 1.0);
    let end = clamp(middle + span, 0.0, 1.0);
    let a = p + start * delta;
    let b = p + end * delta;
    var area = cross2(a, b);
    if (start > 0.0) {
        area += atan2(cross2(p, a), dot(p, a));
    }
    if (end < 1.0) {
        area += atan2(cross2(b, q), dot(b, q));
    }
    return 0.5 * area;
}

// The cap's clipping edge passes through its circle center, so its circle
// integral is zero. Only the retained portion of the original pixel edge
// contributes; no temporary clipped polygon is needed.
fn capEdgeArea(first: vec2<f32>, last: vec2<f32>, halfLength: f32, side: f32) -> f32 {
    var p = first - vec2<f32>(side * halfLength, 0.0);
    var q = last - vec2<f32>(side * halfLength, 0.0);
    let a = side * p.x;
    let b = side * q.x;
    if (a <= 0.0 && b <= 0.0) {
        return 0.0;
    }
    if (a < 0.0) {
        p = mix(p, q, a / (a - b));
    } else if (b < 0.0) {
        q = mix(p, q, a / (a - b));
    }
    return circleEdgeArea(p, q);
}

fn strokeCoverage(position: vec2<f32>, pixelDx: vec2<f32>, pixelDy: vec2<f32>, encodedHalfLength: f32) -> f32 {
    let footprint = 0.5 * (abs(pixelDx) + abs(pixelDy));
    var halfLength = 1.0;
    var alongBound = 1.0;
    if (analyticStrokeRound) {
        halfLength = encodedHalfLength;
        alongBound = halfLength + 1.0;
    }
    if (abs(position.x) - footprint.x >= alongBound || abs(position.y) - footprint.y >= 1.0) {
        return 0.0;
    }
    // Most fragments of a long line need only the exact strip integral.
    if (abs(position.x) + footprint.x <= halfLength) {
        return intervalCoverage(position.y, vec2<f32>(pixelDx.y, pixelDy.y));
    }
    if (analyticStrokeRound) {
        let farthest = vec2<f32>(max(abs(position.x) + footprint.x - halfLength, 0.0), abs(position.y) + footprint.y);
        if (dot(farthest, farthest) <= 1.0) {
            return 1.0;
        }
    } else if (abs(position.y) + footprint.y <= 1.0) {
        return intervalCoverage(position.x, vec2<f32>(pixelDx.x, pixelDy.x));
    }
    var corners = array<vec2<f32>, 4>(
        position - 0.5 * pixelDx - 0.5 * pixelDy,
        position + 0.5 * pixelDx - 0.5 * pixelDy,
        position + 0.5 * pixelDx + 0.5 * pixelDy,
        position - 0.5 * pixelDx + 0.5 * pixelDy
    );
    var area = 0.0;
    for (var edge = 0u; edge < 4u; edge++) {
        let p = corners[edge];
        let q = corners[(edge + 1u) % 4u];
        area += rectangleEdgeArea(p, q, halfLength);
        if (analyticStrokeRound) {
            area += capEdgeArea(p, q, halfLength, -1.0) + capEdgeArea(p, q, halfLength, 1.0);
        }
    }
    let pixelArea = abs(cross2(pixelDx, pixelDy));
    if (pixelArea > 0.0) {
        return clamp(abs(area) / pixelArea, 0.0, 1.0);
    }
    return 0.0;
}

@fragment
fn fragmentMain(input: VertexOutput) -> @location(0) vec4<f32> {
    // Evaluate derivatives before branches, then remove the affine distortion
    // introduced by subpixel vertex rounding in the triangle rasterizer.
    let fieldDx = dpdx(input.localPosition);
    let fieldDy = dpdy(input.localPosition);
    let rasterDx = dpdx(input.pixelPosition);
    let rasterDy = dpdy(input.pixelPosition);
    let determinant = cross2(rasterDx, rasterDy);
    let pixelDx = (fieldDx * rasterDy.y - fieldDy * rasterDx.y) / determinant;
    let pixelDy = (fieldDy * rasterDx.x - fieldDx * rasterDy.x) / determinant;
    let offset = input.position.xy - input.pixelPosition;
    let position = input.localPosition + pixelDx * offset.x + pixelDy * offset.y;
    let coverage = strokeCoverage(position, pixelDx, pixelDy, input.halfLength);
    let alpha = input.color.a * input.tint.a * coverage;
    let color = srgbToLinear(input.color.rgb) * srgbToLinear(input.tint.rgb);
    return vec4<f32>(color * alpha, alpha);
}

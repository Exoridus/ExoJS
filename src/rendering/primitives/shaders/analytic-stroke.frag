#version 300 es
precision highp float;

in vec2 v_position;
in vec4 v_color;
in vec4 v_tint;
in vec2 v_pixelPosition;
flat in float v_halfLength;

layout(location = 0) out vec4 fragColor;

// The projection of a square pixel has a trapezoidal distribution. Its CDF
// integrates diagonal strips without replacing the square by an L2 ramp.
float projectionCdf(float value, vec2 gradient) {
    vec2 extent = abs(gradient);
    float major = max(extent.x, extent.y);
    float minor = min(extent.x, extent.y);
    if (major == 0.0) {
        return value >= 0.0 ? 1.0 : 0.0;
    }
    float x = value / major;
    float ratio = minor / major;
    float support = 0.5 * (1.0 + ratio);
    float plateau = 0.5 * (1.0 - ratio);
    if (x <= -support) {
        return 0.0;
    }
    if (x >= support) {
        return 1.0;
    }
    if (x < -plateau) {
        float tail = x + support;
        return 0.5 * tail * (tail / ratio);
    }
    if (x > plateau) {
        float tail = support - x;
        return 1.0 - 0.5 * tail * (tail / ratio);
    }
    return 0.5 + x;
}

float intervalCoverage(float value, vec2 gradient) {
    return projectionCdf(1.0 - value, gradient) - projectionCdf(-1.0 - value, gradient);
}

float cross2(vec2 a, vec2 b) {
    return a.x * b.y - a.y * b.x;
}

// Green's theorem with -clamp(y,-1,1) dx. Clip the pixel edge to the
// rectangle's x interval; the added vertical edges have zero contribution.
float rectangleEdgeArea(vec2 p, vec2 q, float halfLength) {
    float delta = q.x - p.x;
    if (delta == 0.0) {
        return 0.0;
    }
    float first = (-halfLength - p.x) / delta;
    float last = (halfLength - p.x) / delta;
    float start = max(0.0, min(first, last));
    float end = min(1.0, max(first, last));
    if (end <= start) {
        return 0.0;
    }
    float y0 = mix(p.y, q.y, start);
    float y1 = mix(p.y, q.y, end);
    float lower = min(y0, y1);
    float upper = max(y0, y1);
    float average;
    if (upper <= -1.0) {
        average = -1.0;
    } else if (lower >= 1.0) {
        average = 1.0;
    } else if (upper == lower) {
        average = lower;
    } else {
        float low = max(lower, -1.0);
        float high = min(upper, 1.0);
        average = (0.5 * (high - low) * (high + low)
            + max(upper - 1.0, 0.0) - max(-1.0 - lower, 0.0)) / (upper - lower);
    }
    return -(end - start) * delta * average;
}

#if EXO_STROKE_ROUND
// Exact unit-circle/polygon edge integral: straight segments inside the
// circle contribute triangle area; outside segments contribute sector area.
float circleEdgeArea(vec2 p, vec2 q) {
    vec2 delta = q - p;
    float squaredLength = dot(delta, delta);
    if (squaredLength == 0.0) {
        return 0.0;
    }
    float middle = -dot(p, delta) / squaredLength;
    vec2 nearest = p + middle * delta;
    float squaredHeight = 1.0 - dot(nearest, nearest);
    if (squaredHeight <= 0.0) {
        return 0.5 * atan(cross2(p, q), dot(p, q));
    }
    float span = sqrt(squaredHeight / squaredLength);
    float start = clamp(middle - span, 0.0, 1.0);
    float end = clamp(middle + span, 0.0, 1.0);
    vec2 a = p + start * delta;
    vec2 b = p + end * delta;
    float area = cross2(a, b);
    if (start > 0.0) {
        area += atan(cross2(p, a), dot(p, a));
    }
    if (end < 1.0) {
        area += atan(cross2(b, q), dot(b, q));
    }
    return 0.5 * area;
}

// The cap's clipping edge passes through its circle center, so its circle
// integral is zero. Only the retained portion of the original pixel edge
// contributes; no temporary clipped polygon is needed.
float capEdgeArea(vec2 p, vec2 q, float halfLength, float side) {
    p.x -= side * halfLength;
    q.x -= side * halfLength;
    float a = side * p.x;
    float b = side * q.x;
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
#endif

float strokeCoverage(vec2 position, vec2 pixelDx, vec2 pixelDy) {
    vec2 footprint = 0.5 * (abs(pixelDx) + abs(pixelDy));
#if EXO_STROKE_ROUND
    float halfLength = v_halfLength;
    float alongBound = halfLength + 1.0;
#else
    float halfLength = 1.0;
    float alongBound = 1.0;
#endif
    if (abs(position.x) - footprint.x >= alongBound || abs(position.y) - footprint.y >= 1.0) {
        return 0.0;
    }
    // Most fragments of a long line need only the exact strip integral.
    if (abs(position.x) + footprint.x <= halfLength) {
        return intervalCoverage(position.y, vec2(pixelDx.y, pixelDy.y));
    }
#if EXO_STROKE_ROUND
    vec2 farthest = vec2(max(abs(position.x) + footprint.x - halfLength, 0.0), abs(position.y) + footprint.y);
    if (dot(farthest, farthest) <= 1.0) {
        return 1.0;
    }
#else
    if (abs(position.y) + footprint.y <= 1.0) {
        return intervalCoverage(position.x, vec2(pixelDx.x, pixelDy.x));
    }
#endif
    vec2 corners[4] = vec2[4](
        position - 0.5 * pixelDx - 0.5 * pixelDy,
        position + 0.5 * pixelDx - 0.5 * pixelDy,
        position + 0.5 * pixelDx + 0.5 * pixelDy,
        position - 0.5 * pixelDx + 0.5 * pixelDy
    );
    float area = 0.0;
    for (int edge = 0; edge < 4; edge++) {
        vec2 p = corners[edge];
        vec2 q = corners[(edge + 1) % 4];
        area += rectangleEdgeArea(p, q, halfLength);
#if EXO_STROKE_ROUND
        area += capEdgeArea(p, q, halfLength, -1.0) + capEdgeArea(p, q, halfLength, 1.0);
#endif
    }
    float pixelArea = abs(cross2(pixelDx, pixelDy));
    return pixelArea > 0.0 ? clamp(abs(area) / pixelArea, 0.0, 1.0) : 0.0;
}

void main() {
    // Derivatives must be evaluated uniformly, before any coverage branches.
    vec2 fieldDx = dFdx(v_position);
    vec2 fieldDy = dFdy(v_position);
    vec2 rasterDx = dFdx(v_pixelPosition);
    vec2 rasterDy = dFdy(v_pixelPosition);
    float determinant = cross2(rasterDx, rasterDy);
    // Rasterizers may round vertex positions before interpolating varyings.
    // Recover the original affine field at the actual pixel center, so small
    // hulls and their two triangles cannot stretch the stroke differently.
    vec2 pixelDx = (fieldDx * rasterDy.y - fieldDy * rasterDx.y) / determinant;
    vec2 pixelDy = (fieldDy * rasterDx.x - fieldDx * rasterDy.x) / determinant;
    vec2 offset = gl_FragCoord.xy - v_pixelPosition;
    vec2 position = v_position + pixelDx * offset.x + pixelDy * offset.y;
    float coverage = strokeCoverage(position, pixelDx, pixelDy);
    float alpha = v_color.a * v_tint.a * coverage;
    vec3 color = srgbToLinear(v_color.rgb) * srgbToLinear(v_tint.rgb);
    fragColor = vec4(color * alpha, alpha);
}

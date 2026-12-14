struct VfxCollider3D {
    parameters: vec4<f32>,
    a: vec4<f32>,
    b: vec4<f32>,
}

struct VfxCollisionResult3D {
    position: vec3<f32>,
    flags: u32,
    velocity: vec3<f32>,
    normal: vec3<f32>,
}

// A caller loops over its bounded active collider count in the same order as the CPU list.
// Swept contacts stop at first contact; remaining integration time is discarded.
fn vfxCollide3D(c: VfxCollider3D, previous: vec3<f32>, position: vec3<f32>, velocity: vec3<f32>, radius: f32) -> VfxCollisionResult3D {
    var result: VfxCollisionResult3D;
    result.position = position;
    result.velocity = velocity;
    result.normal = vec3<f32>(0.0);
    result.flags = 0u;
    var contact = position;
    var normal = vec3<f32>(0.0, 1.0, 0.0);
    var hit = false;
    let kind = u32(c.parameters.x);
    if (kind == 0u) {
        normal = c.a.xyz;
        let boundary = c.a.w + radius;
        let start = dot(previous, normal) - boundary;
        let end = dot(position, normal) - boundary;
        if (end < 0.0) {
            if (start > 0.0) {
                contact = mix(previous, position, start / (start - end));
            } else {
                contact = position - normal * end;
            }
            hit = true;
        }
    } else if (kind == 1u) {
        let center = c.a.xyz;
        let expanded = c.a.w + radius;
        let startDelta = previous - center;
        let direction = position - previous;
        let start = dot(startDelta, startDelta) - expanded * expanded;
        let speed = dot(direction, direction);
        let inward = dot(startDelta, direction);
        let discriminant = inward * inward - speed * start;
        if (start >= 0.0 && speed > 1e-20 && inward < 0.0 && discriminant >= 0.0) {
            let t = start / (-inward + sqrt(discriminant));
            if (t >= 0.0 && t <= 1.0) {
                let delta = startDelta + direction * t;
                let magnitude = length(delta);
                if (magnitude > 1e-10) {
                    normal = delta / magnitude;
                }
                contact = center + normal * expanded;
                hit = true;
            }
        }
        if (!hit) {
            let delta = position - center;
            let magnitude = length(delta);
            if (magnitude < expanded) {
                if (magnitude > 1e-10) {
                    normal = delta / magnitude;
                }
                contact = center + normal * expanded;
                hit = true;
            }
        }
    } else if (kind == 2u) {
        let minimum = c.a.xyz - vec3<f32>(radius);
        let maximum = c.b.xyz + vec3<f32>(radius);
        let direction = position - previous;
        var entry = -3.402823e38;
        var leave = 3.402823e38;
        var normalAxis = 0u;
        var normalSign = 1.0;
        var startInside = true;
        var endInside = true;
        var nearest = 3.402823e38;
        var nearestAxis = 0u;
        var nearestSign = 1.0;
        var miss = false;
        for (var axis = 0u; axis < 3u; axis++) {
            startInside = startInside && previous[axis] > minimum[axis] && previous[axis] < maximum[axis];
            endInside = endInside && position[axis] > minimum[axis] && position[axis] < maximum[axis];
            let lower = position[axis] - minimum[axis];
            let upper = maximum[axis] - position[axis];
            if (lower < nearest) {
                nearest = lower;
                nearestAxis = axis;
                nearestSign = -1.0;
            }
            if (upper < nearest) {
                nearest = upper;
                nearestAxis = axis;
                nearestSign = 1.0;
            }
            if (abs(direction[axis]) <= 1e-10) {
                if (previous[axis] < minimum[axis] || previous[axis] > maximum[axis]) {
                    miss = true;
                }
            } else {
                let first = (minimum[axis] - previous[axis]) / direction[axis];
                let last = (maximum[axis] - previous[axis]) / direction[axis];
                let enter = min(first, last);
                if (enter > entry) {
                    entry = enter;
                    normalAxis = axis;
                    normalSign = select(1.0, -1.0, direction[axis] > 0.0);
                }
                leave = min(leave, max(first, last));
            }
        }
        normal = vec3<f32>(0.0);
        if (!miss && !startInside && entry >= 0.0 && entry <= 1.0 && leave >= entry) {
            contact = previous + direction * entry;
            normal[normalAxis] = normalSign;
            hit = true;
        } else if (!miss && endInside) {
            normal[nearestAxis] = nearestSign;
            contact = position + normal * nearest;
            hit = true;
        }
    } else if (kind == 3u) {
        let axis = c.b.xyz - c.a.xyz;
        let squared = dot(axis, axis);
        var t = 0.0;
        if (squared > 1e-20) {
            t = clamp(dot(position - c.a.xyz, axis) / squared, 0.0, 1.0);
        }
        let center = c.a.xyz + axis * t;
        let delta = position - center;
        let magnitude = length(delta);
        let expanded = c.a.w + radius;
        if (magnitude < expanded) {
            if (magnitude > 1e-10) {
                normal = delta / magnitude;
            } else {
                let sideLength = length(axis.xy);
                normal = vec3<f32>(1.0, 0.0, 0.0);
                if (sideLength > 1e-10) {
                    normal = vec3<f32>(-axis.y / sideLength, axis.x / sideLength, 0.0);
                }
            }
            contact = center + normal * expanded;
            hit = true;
        }
    }
    if (!hit) {
        return result;
    }
    result.normal = normal;
    result.flags = 1u;
    let response = u32(c.parameters.y);
    if (response == 2u) {
        result.flags = 5u;
        return result;
    }
    result.position = contact;
    if (response == 1u) {
        result.flags = 3u;
        return result;
    }
    let inward = dot(velocity, normal);
    if (inward < 0.0) {
        result.velocity = (velocity - normal * inward) * c.parameters.w - normal * inward * c.parameters.z;
    }
    return result;
}

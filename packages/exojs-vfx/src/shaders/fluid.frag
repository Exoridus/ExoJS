#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform vec2 uResolution;
uniform float uOrientation;
uniform vec4 uControl;
uniform vec4 uStep;
uniform vec4 uDomain;
uniform vec4 uRates;
uniform vec4 uForces;
uniform vec4 uWind;
uniform sampler2D uVelocity;
uniform sampler2D uScalars;
uniform sampler2D uPressure;
uniform sampler2D uAux;
uniform sampler2D uObstacles;
uniform sampler2D uSources;
uniform sampler2D uShapes;
uniform sampler2D uDye;
uniform sampler2D uScratch;
in vec2 vUv;
out vec4 fragColor;

// Coordinates in this solver always run right/down, independent of storage.
ivec2 storage(ivec2 c) {
    c = clamp(c, ivec2(0), ivec2(uResolution) - 1);
    if (uOrientation < 0.0) c.y = int(uResolution.y) - 1 - c.y;
    return c;
}
vec4 readCell(sampler2D t, ivec2 c) { return texelFetch(t, storage(c), 0); }
bool outside(ivec2 c) { return any(lessThan(c, ivec2(0))) || any(greaterThanEqual(c, ivec2(uResolution))); }
vec3 solid(ivec2 c) {
    if (outside(c)) return vec3(1.0, 0.0, 0.0);
    return readCell(uObstacles, c).rgb;
}
vec2 spacing() { return uDomain.zw / uResolution; }
vec2 point(ivec2 c) { return uDomain.xy + (vec2(c) + 0.5) * spacing(); }
vec4 centered(sampler2D t, vec2 p) {
    vec2 g = clamp((p - uDomain.xy) / spacing() - 0.5, vec2(0.0), uResolution - 1.0);
    ivec2 c = ivec2(floor(g));
    vec2 a = fract(g);
    vec4 result = vec4(0.0);
    float weight = 0.0;
    for (int j = 0; j < 2; j++) for (int i = 0; i < 2; i++) {
        ivec2 n = c + ivec2(i,j);
        float w = (i == 0 ? 1.0-a.x : a.x) * (j == 0 ? 1.0-a.y : a.y);
        if (solid(n).x < 0.5) { result += readCell(t,n) * w; weight += w; }
    }
    return result / max(weight, 0.000001);
}
vec2 face(ivec2 c) {
    if (outside(c)) return vec2(0.0);
    vec3 s = solid(c);
    vec3 r = solid(c + ivec2(1,0));
    vec3 b = solid(c + ivec2(0,1));
    vec2 v = readCell(uVelocity,c).rg;
    if (s.x > 0.5 || r.x > 0.5) v.x = s.x > 0.5 ? s.y : r.y;
    if (s.x > 0.5 || b.x > 0.5) v.y = s.x > 0.5 ? s.z : b.z;
    return clamp(v, -uStep.zz, uStep.zz);
}
vec2 sampledFace(ivec2 c, int component) {
    // Extend only tangential outer samples. Normal faces retain their wall
    // velocity; faces wholly inside a solid are not interpolation donors.
    if (component == 0) c.y = clamp(c.y,0,int(uResolution.y)-1);
    else c.x = clamp(c.x,0,int(uResolution.x)-1);
    ivec2 adjacent = c + (component == 0 ? ivec2(1,0) : ivec2(0,1));
    bool valid = solid(c).x < 0.5 || solid(adjacent).x < 0.5;
    vec2 v = face(c);
    return vec2(component == 0 ? v.x : v.y, valid ? 1.0 : 0.0);
}
float interpolateFace(vec2 index, int component) {
    ivec2 c = ivec2(floor(index));
    vec2 a = fract(index);
    float result = 0.0, weight = 0.0;
    for (int j = 0; j < 2; j++) for (int i = 0; i < 2; i++) {
        vec2 sampleValue = sampledFace(c+ivec2(i,j),component);
        float w = (i == 0 ? 1.0-a.x : a.x) * (j == 0 ? 1.0-a.y : a.y) * sampleValue.y;
        result += sampleValue.x*w;
        weight += w;
    }
    return weight > 0.0 ? result/weight : 0.0;
}
vec2 velocity(vec2 p) {
    vec2 g = (p-uDomain.xy) / spacing();
    return vec2(interpolateFace(g-vec2(1.0,0.5),0),interpolateFace(g-vec2(0.5,1.0),1));
}
vec2 traceDirection(vec2 p, float direction) {
    vec2 v = velocity(p);
    v *= min(1.0, uStep.z / max(length(v), 0.000001));
    vec2 delta = direction * uStep.x * v;
    vec2 result = p;
    // The velocity cap limits this trace to two cells. Four checks prevent
    // jumping a complete one-cell wall; solid donors are also excluded above.
    for (int k = 1; k <= 4; k++) {
        vec2 candidate = p + delta * (float(k) * 0.25);
        ivec2 c = ivec2(floor((candidate-uDomain.xy)/spacing()));
        if (solid(c).x > 0.5) break;
        result = candidate;
    }
    return result;
}
vec2 trace(vec2 p) { return traceDirection(p, -1.0); }
// Bounds of the fluid bilinear donors around p; a MacCormack correction outside them is clamped.
void donorRange(sampler2D t, vec2 p, vec4 fallback, out vec4 lo, out vec4 hi) {
    vec2 g = clamp((p - uDomain.xy) / spacing() - 0.5, vec2(0.0), uResolution - 1.0);
    ivec2 c = ivec2(floor(g));
    lo = vec4(1e30);
    hi = vec4(-1e30);
    for (int j = 0; j < 2; j++) for (int i = 0; i < 2; i++) {
        ivec2 n = c + ivec2(i,j);
        if (solid(n).x < 0.5) { vec4 s = readCell(t,n); lo = min(lo,s); hi = max(hi,s); }
    }
    if (lo.x > hi.x) { lo = fallback; hi = fallback; }
}
float sourceWeight(vec2 p, vec4 shape) {
    vec2 d = (p-shape.xy) / shape.z;
    float r2 = dot(d,d);
    float gain = shape.w > 0.5 ? uControl.w : uStep.x;
    return max(0.0, 1.0-r2) * max(0.0, 1.0-r2) * gain;
}
vec2 sourceForce(vec2 p) {
    vec2 sum = vec2(0.0);
    for (int k = 0; k < 64; k++) {
        if (float(k) >= uControl.y) break;
        vec4 shape = texelFetch(uSources, ivec2(0,k),0);
        vec4 force = texelFetch(uSources, ivec2(1,k),0);
        vec2 d = p-shape.xy;
        vec2 normal = d / max(length(d), 0.000001);
        sum += sourceWeight(p,shape) * (force.xy + normal*force.z + vec2(-normal.y,normal.x)*force.w);
    }
    return sum;
}
vec2 acceleration(vec2 p) {
    vec2 scalar = centered(uScalars,p).rg;
    vec2 result = uWind.xy + vec2(0.0, uForces.y*scalar.x - uForces.x*scalar.y);
    if (uForces.z > 0.0) {
        vec2 h = spacing();
        float curl = centered(uAux,p).g;
        vec2 grad = vec2(abs(centered(uAux,p+vec2(h.x,0.0)).g)-abs(centered(uAux,p-vec2(h.x,0.0)).g), abs(centered(uAux,p+vec2(0.0,h.y)).g)-abs(centered(uAux,p-vec2(0.0,h.y)).g)) / (2.0*h);
        vec2 normal = grad / max(length(grad), 0.000001);
        result += uForces.z*min(h.x,h.y)*curl*vec2(normal.y,-normal.x);
    }
    return result;
}
vec2 enforceFaces(ivec2 c, vec2 v) {
    vec3 s = solid(c), r = solid(c+ivec2(1,0)), b = solid(c+ivec2(0,1));
    if (s.x > 0.5 || r.x > 0.5) v.x = s.x > 0.5 ? s.y : r.y;
    if (s.x > 0.5 || b.x > 0.5) v.y = s.x > 0.5 ? s.z : b.z;
    return clamp(v, -uStep.zz, uStep.zz);
}
vec2 centerVelocity(ivec2 c) { return vec2((face(c).x + face(c-ivec2(1,0)).x)*0.5, (face(c).y + face(c-ivec2(0,1)).y)*0.5); }

void main() {
    vec2 uv = vec2(vUv.x, 0.5 + (vUv.y-0.5)*uOrientation);
    ivec2 c = ivec2(floor(uv*uResolution));
    vec2 h = spacing();
    vec2 p = point(c);
    int operation = int(uControl.x);
    vec4 value = vec4(0.0,0.0,0.0,1.0);
    if (operation == 0) {
        for (int k = 0; k < 16; k++) {
            if (float(k) >= uControl.z) break;
            vec4 shape = texelFetch(uShapes,ivec2(0,k),0);
            vec4 wall = texelFetch(uShapes,ivec2(1,k),0);
            vec2 d = abs(p-shape.xy) / shape.zw;
            bool inside = wall.z < 0.5 ? dot(d,d) <= 1.0 : max(d.x,d.y) <= 1.0;
            if (inside) value.rgb = vec3(1.0,clamp(wall.xy,-uStep.zz,uStep.zz));
        }
    } else if (operation == 1) {
        vec2 pu = p + vec2(h.x*0.5,0.0), pv = p + vec2(0.0,h.y*0.5);
        vec2 v = vec2(velocity(trace(pu)).x,velocity(trace(pv)).y) * exp(-uRates.x*uStep.x);
        value.rg = enforceFaces(c,v);
    } else if (operation == 2) {
        // Free slip: tangential ghost values equal the adjacent fluid value.
        // Zero ghosts create artificial wall curl that confinement amplifies.
        vec2 center = centerVelocity(c);
        float right = solid(c+ivec2(1,0)).x > 0.5 ? center.y : centerVelocity(c+ivec2(1,0)).y;
        float left = solid(c-ivec2(1,0)).x > 0.5 ? center.y : centerVelocity(c-ivec2(1,0)).y;
        float below = solid(c+ivec2(0,1)).x > 0.5 ? center.x : centerVelocity(c+ivec2(0,1)).x;
        float above = solid(c-ivec2(0,1)).x > 0.5 ? center.x : centerVelocity(c-ivec2(0,1)).x;
        float curl = (right-left)/(2.0*h.x) - (below-above)/(2.0*h.y);
        value.g = solid(c).x < 0.5 ? curl : 0.0;
    } else if (operation == 3) {
        vec2 pu = p + vec2(h.x*0.5,0.0), pv = p + vec2(0.0,h.y*0.5);
        vec2 change = vec2(acceleration(pu).x,acceleration(pv).y)*uStep.x + vec2(sourceForce(pu).x,sourceForce(pv).y);
        value.rg = enforceFaces(c,face(c)+change);
    } else if (operation == 4) {
        value.g = readCell(uAux,c).g;
        value.r = solid(c).x < 0.5 ? (face(c).x-face(c-ivec2(1,0)).x)/h.x + (face(c).y-face(c-ivec2(0,1)).y)/h.y : 0.0;
    } else if (operation == 5) {
        if (solid(c).x < 0.5) {
            vec2 ratio = min(h.x,h.y)/h;
            vec2 weights = ratio*ratio;
            float total = 0.0, sum = 0.0;
            for (int axis = 0; axis < 2; axis++) for (int signIndex = 0; signIndex < 2; signIndex++) {
                int signValue = signIndex == 0 ? -1 : 1;
                ivec2 n = c + (axis == 0 ? ivec2(signValue,0) : ivec2(0,signValue));
                float w = axis == 0 ? weights.x : weights.y;
                if (solid(n).x < 0.5) { total += w; sum += w*readCell(uPressure,n).r; }
            }
            float rhs = readCell(uAux,c).r * min(h.x,h.y) / uStep.z;
            float relaxed = total > 0.0 ? (sum-rhs)/total : 0.0;
            value.r = total > 0.0 ? mix(readCell(uPressure,c).r,relaxed,uStep.w) : 0.0;
            value.r = clamp(value.r,-2048.0,2048.0);
        }
    } else if (operation == 6) {
        float center = readCell(uPressure,c).r;
        float right = solid(c+ivec2(1,0)).x > 0.5 ? center : readCell(uPressure,c+ivec2(1,0)).r;
        float below = solid(c+ivec2(0,1)).x > 0.5 ? center : readCell(uPressure,c+ivec2(0,1)).r;
        vec2 gradient = vec2(right-center,below-center)*(min(h.x,h.y)/h)*uStep.z;
        value.rg = enforceFaces(c,face(c)-gradient);
    } else if (operation == 10 || operation == 13) {
        // Forward MacCormack prediction only; decay and sources follow the correction.
        if (solid(c).x < 0.5) value = operation == 10 ? centered(uScalars,trace(p)) : centered(uDye,trace(p));
        value.a = 1.0;
    } else if (operation == 7 || operation == 8 || operation == 11 || operation == 12) {
        if (solid(c).x < 0.5) {
            bool scalars = operation == 7 || operation == 11;
            vec2 previous = trace(p);
            if (operation >= 11) {
                vec4 forward = readCell(uScratch,c);
                vec4 original = scalars ? readCell(uScalars,c) : readCell(uDye,c);
                vec4 corrected = forward + 0.5*(original - centered(uScratch,traceDirection(p,1.0)));
                vec4 lo, hi;
                if (scalars) donorRange(uScalars,previous,forward,lo,hi);
                else donorRange(uDye,previous,forward,lo,hi);
                value = clamp(corrected,lo,hi);
            } else {
                value = scalars ? centered(uScalars,previous) : centered(uDye,previous);
            }
            value *= exp(-(scalars ? vec4(uRates.y,uRates.z,0.0,0.0) : vec4(uRates.w))*uStep.x);
            for (int k = 0; k < 64; k++) {
                if (float(k) >= uControl.y) break;
                vec4 shape = texelFetch(uSources,ivec2(0,k),0);
                vec2 amount = texelFetch(uSources,ivec2(2,k),0).rg * sourceWeight(p,shape);
                if (scalars) value.rg += amount;
                else value.rgb += texelFetch(uSources,ivec2(3,k),0).rgb * amount.r;
            }
            value.rgb = clamp(value.rgb,vec3(0.0),vec3(uForces.w));
        }
        value.a = 1.0;
    }
    fragColor = value;
}

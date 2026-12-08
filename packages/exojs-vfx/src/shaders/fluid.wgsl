@group(0) @binding(0) var<uniform> uResolution: vec2<f32>;
@group(0) @binding(3) var<uniform> uOrientation: f32;
struct Uniforms {
    uControl: vec4<f32>,
    uStep: vec4<f32>,
    uDomain: vec4<f32>,
    uRates: vec4<f32>,
    uForces: vec4<f32>,
    uWind: vec4<f32>,
};
@group(1) @binding(0) var<uniform> uniforms: Uniforms;
@group(1) @binding(1) var uVelocity: texture_2d<f32>;
@group(1) @binding(3) var uScalars: texture_2d<f32>;
@group(1) @binding(5) var uPressure: texture_2d<f32>;
@group(1) @binding(7) var uAux: texture_2d<f32>;
@group(1) @binding(9) var uObstacles: texture_2d<f32>;
@group(1) @binding(11) var uSources: texture_2d<f32>;
@group(1) @binding(13) var uShapes: texture_2d<f32>;
@group(1) @binding(15) var uDye: texture_2d<f32>;
@group(1) @binding(17) var uScratch: texture_2d<f32>;

// Coordinates run right/down, independent of the attachment's storage order.
fn storage(cell: vec2<i32>) -> vec2<i32> {
    var c = clamp(cell, vec2<i32>(0), vec2<i32>(uResolution)-1);
    if (uOrientation < 0.0) { c.y = i32(uResolution.y)-1-c.y; }
    return c;
}
fn readCell(t: texture_2d<f32>, c: vec2<i32>) -> vec4<f32> { return textureLoad(t, storage(c), 0); }
fn outside(c: vec2<i32>) -> bool { return any(c < vec2<i32>(0)) || any(c >= vec2<i32>(uResolution)); }
fn solid(c: vec2<i32>) -> vec3<f32> {
    if (outside(c)) { return vec3<f32>(1.0,0.0,0.0); }
    return readCell(uObstacles,c).rgb;
}
fn spacing() -> vec2<f32> { return uniforms.uDomain.zw/uResolution; }
fn point(c: vec2<i32>) -> vec2<f32> { return uniforms.uDomain.xy + (vec2<f32>(c)+0.5)*spacing(); }
fn centered(t: texture_2d<f32>, p: vec2<f32>) -> vec4<f32> {
    let g = clamp((p-uniforms.uDomain.xy)/spacing()-0.5,vec2<f32>(0.0),uResolution-1.0);
    let c = vec2<i32>(floor(g));
    let a = fract(g);
    var result = vec4<f32>(0.0);
    var weight = 0.0;
    for (var j = 0; j < 2; j++) { for (var i = 0; i < 2; i++) {
        let n = c+vec2<i32>(i,j);
        let w = select(a.x,1.0-a.x,i == 0)*select(a.y,1.0-a.y,j == 0);
        if (solid(n).x < 0.5) { result += readCell(t,n)*w; weight += w; }
    }}
    return result/max(weight,0.000001);
}
fn face(c: vec2<i32>) -> vec2<f32> {
    if (outside(c)) { return vec2<f32>(0.0); }
    let s = solid(c);
    let r = solid(c+vec2<i32>(1,0));
    let b = solid(c+vec2<i32>(0,1));
    var v = readCell(uVelocity,c).rg;
    if (s.x > 0.5 || r.x > 0.5) { v.x = select(r.y,s.y,s.x > 0.5); }
    if (s.x > 0.5 || b.x > 0.5) { v.y = select(b.z,s.z,s.x > 0.5); }
    return clamp(v,-uniforms.uStep.zz,uniforms.uStep.zz);
}
fn sampledFace(cell: vec2<i32>, component: i32) -> vec2<f32> {
    var c = cell;
    if (component == 0) { c.y = clamp(c.y,0,i32(uResolution.y)-1); }
    else { c.x = clamp(c.x,0,i32(uResolution.x)-1); }
    let adjacent = c+select(vec2<i32>(0,1),vec2<i32>(1,0),component == 0);
    let valid = solid(c).x < 0.5 || solid(adjacent).x < 0.5;
    let v = face(c);
    return vec2<f32>(select(v.y,v.x,component == 0),select(0.0,1.0,valid));
}
fn interpolateFace(index: vec2<f32>, component: i32) -> f32 {
    let c = vec2<i32>(floor(index));
    let a = fract(index);
    var result = 0.0;
    var weight = 0.0;
    for (var j = 0; j < 2; j++) { for (var i = 0; i < 2; i++) {
        let sampleValue = sampledFace(c+vec2<i32>(i,j),component);
        let w = select(a.x,1.0-a.x,i == 0)*select(a.y,1.0-a.y,j == 0)*sampleValue.y;
        result += sampleValue.x*w;
        weight += w;
    }}
    if (weight > 0.0) { return result/weight; }
    return 0.0;
}
fn velocity(p: vec2<f32>) -> vec2<f32> {
    let g = (p-uniforms.uDomain.xy)/spacing();
    return vec2<f32>(interpolateFace(g-vec2<f32>(1.0,0.5),0),interpolateFace(g-vec2<f32>(0.5,1.0),1));
}
fn traceDirection(p: vec2<f32>, direction: f32) -> vec2<f32> {
    var v = velocity(p);
    v *= min(1.0,uniforms.uStep.z/max(length(v),0.000001));
    let delta = direction*uniforms.uStep.x*v;
    var result = p;
    for (var k = 1; k <= 4; k++) {
        let candidate = p+delta*(f32(k)*0.25);
        let c = vec2<i32>(floor((candidate-uniforms.uDomain.xy)/spacing()));
        if (solid(c).x > 0.5) { break; }
        result = candidate;
    }
    return result;
}
fn trace(p: vec2<f32>) -> vec2<f32> { return traceDirection(p,-1.0); }
// Bounds of the fluid bilinear donors around p; a MacCormack correction outside them is clamped.
fn clampToDonors(t: texture_2d<f32>, p: vec2<f32>, value: vec4<f32>, fallback: vec4<f32>) -> vec4<f32> {
    let g = clamp((p-uniforms.uDomain.xy)/spacing()-0.5,vec2<f32>(0.0),uResolution-1.0);
    let c = vec2<i32>(floor(g));
    var lo = vec4<f32>(1e30);
    var hi = vec4<f32>(-1e30);
    for (var j = 0; j < 2; j++) { for (var i = 0; i < 2; i++) {
        let n = c+vec2<i32>(i,j);
        if (solid(n).x < 0.5) { let s = readCell(t,n); lo = min(lo,s); hi = max(hi,s); }
    }}
    if (lo.x > hi.x) { return fallback; }
    return clamp(value,lo,hi);
}
fn sourceWeight(p: vec2<f32>, shape: vec4<f32>) -> f32 {
    let d = (p-shape.xy)/shape.z;
    let r2 = dot(d,d);
    let gain = select(uniforms.uStep.x,uniforms.uControl.w,shape.w > 0.5);
    return max(0.0,1.0-r2)*max(0.0,1.0-r2)*gain;
}
fn sourceForce(p: vec2<f32>) -> vec2<f32> {
    var sum = vec2<f32>(0.0);
    for (var k = 0; k < 64; k++) {
        if (f32(k) >= uniforms.uControl.y) { break; }
        let shape = textureLoad(uSources,vec2<i32>(0,k),0);
        let force = textureLoad(uSources,vec2<i32>(1,k),0);
        let d = p-shape.xy;
        let normal = d/max(length(d),0.000001);
        sum += sourceWeight(p,shape)*(force.xy+normal*force.z+vec2<f32>(-normal.y,normal.x)*force.w);
    }
    return sum;
}
fn acceleration(p: vec2<f32>) -> vec2<f32> {
    let scalar = centered(uScalars,p).rg;
    var result = uniforms.uWind.xy+vec2<f32>(0.0,uniforms.uForces.y*scalar.x-uniforms.uForces.x*scalar.y);
    if (uniforms.uForces.z > 0.0) {
        let h = spacing();
        let curl = centered(uAux,p).g;
        let grad = vec2<f32>(abs(centered(uAux,p+vec2<f32>(h.x,0.0)).g)-abs(centered(uAux,p-vec2<f32>(h.x,0.0)).g),abs(centered(uAux,p+vec2<f32>(0.0,h.y)).g)-abs(centered(uAux,p-vec2<f32>(0.0,h.y)).g))/(2.0*h);
        let normal = grad/max(length(grad),0.000001);
        result += uniforms.uForces.z*min(h.x,h.y)*curl*vec2<f32>(normal.y,-normal.x);
    }
    return result;
}
fn enforceFaces(c: vec2<i32>, inputVelocity: vec2<f32>) -> vec2<f32> {
    let s = solid(c);
    let r = solid(c+vec2<i32>(1,0));
    let b = solid(c+vec2<i32>(0,1));
    var v = inputVelocity;
    if (s.x > 0.5 || r.x > 0.5) { v.x = select(r.y,s.y,s.x > 0.5); }
    if (s.x > 0.5 || b.x > 0.5) { v.y = select(b.z,s.z,s.x > 0.5); }
    return clamp(v,-uniforms.uStep.zz,uniforms.uStep.zz);
}
fn centerVelocity(c: vec2<i32>) -> vec2<f32> {
    return vec2<f32>((face(c).x+face(c-vec2<i32>(1,0)).x)*0.5,(face(c).y+face(c-vec2<i32>(0,1)).y)*0.5);
}
@fragment
fn fragmentMain(@location(0) vUv: vec2<f32>) -> @location(0) vec4<f32> {
    let uv = vec2<f32>(vUv.x,0.5+(vUv.y-0.5)*uOrientation);
    let c = vec2<i32>(floor(uv*uResolution));
    let h = spacing();
    let p = point(c);
    let operation = i32(uniforms.uControl.x);
    var value = vec4<f32>(0.0,0.0,0.0,1.0);
    if (operation == 0) {
        for (var k = 0; k < 16; k++) {
            if (f32(k) >= uniforms.uControl.z) { break; }
            let shape = textureLoad(uShapes,vec2<i32>(0,k),0);
            let wall = textureLoad(uShapes,vec2<i32>(1,k),0);
            let d = abs(p-shape.xy)/shape.zw;
            let inside = select(max(d.x,d.y) <= 1.0,dot(d,d) <= 1.0,wall.z < 0.5);
            if (inside) { value = vec4<f32>(1.0,clamp(wall.xy,-uniforms.uStep.zz,uniforms.uStep.zz),1.0); }
        }
    } else if (operation == 1) {
        let pu = p+vec2<f32>(h.x*0.5,0.0);
        let pv = p+vec2<f32>(0.0,h.y*0.5);
        let v = vec2<f32>(velocity(trace(pu)).x,velocity(trace(pv)).y)*exp(-uniforms.uRates.x*uniforms.uStep.x);
        value = vec4<f32>(enforceFaces(c,v),0.0,1.0);
    } else if (operation == 2) {
        let center = centerVelocity(c);
        let right = select(centerVelocity(c+vec2<i32>(1,0)).y,center.y,solid(c+vec2<i32>(1,0)).x > 0.5);
        let left = select(centerVelocity(c-vec2<i32>(1,0)).y,center.y,solid(c-vec2<i32>(1,0)).x > 0.5);
        let below = select(centerVelocity(c+vec2<i32>(0,1)).x,center.x,solid(c+vec2<i32>(0,1)).x > 0.5);
        let above = select(centerVelocity(c-vec2<i32>(0,1)).x,center.x,solid(c-vec2<i32>(0,1)).x > 0.5);
        let curl = (right-left)/(2.0*h.x)-(below-above)/(2.0*h.y);
        value.g = select(0.0,curl,solid(c).x < 0.5);
    } else if (operation == 3) {
        let pu = p+vec2<f32>(h.x*0.5,0.0);
        let pv = p+vec2<f32>(0.0,h.y*0.5);
        let change = vec2<f32>(acceleration(pu).x,acceleration(pv).y)*uniforms.uStep.x+vec2<f32>(sourceForce(pu).x,sourceForce(pv).y);
        value = vec4<f32>(enforceFaces(c,face(c)+change),0.0,1.0);
    } else if (operation == 4) {
        value.g = readCell(uAux,c).g;
        let divergence = (face(c).x-face(c-vec2<i32>(1,0)).x)/h.x+(face(c).y-face(c-vec2<i32>(0,1)).y)/h.y;
        value.r = select(0.0,divergence,solid(c).x < 0.5);
    } else if (operation == 5) {
        if (solid(c).x < 0.5) {
            let ratio = min(h.x,h.y)/h;
            let weights = ratio*ratio;
            var total = 0.0;
            var sum = 0.0;
            for (var axis = 0; axis < 2; axis++) { for (var signIndex = 0; signIndex < 2; signIndex++) {
                let signValue = select(1,-1,signIndex == 0);
                let n = c+select(vec2<i32>(0,signValue),vec2<i32>(signValue,0),axis == 0);
                let w = select(weights.y,weights.x,axis == 0);
                if (solid(n).x < 0.5) { total += w; sum += w*readCell(uPressure,n).r; }
            }}
            let rhs = readCell(uAux,c).r*min(h.x,h.y)/uniforms.uStep.z;
            var relaxed = 0.0;
            if (total > 0.0) { relaxed = (sum-rhs)/total; }
            value.r = select(0.0,mix(readCell(uPressure,c).r,relaxed,uniforms.uStep.w),total > 0.0);
            value.r = clamp(value.r,-2048.0,2048.0);
        }
    } else if (operation == 6) {
        let center = readCell(uPressure,c).r;
        let right = select(readCell(uPressure,c+vec2<i32>(1,0)).r,center,solid(c+vec2<i32>(1,0)).x > 0.5);
        let below = select(readCell(uPressure,c+vec2<i32>(0,1)).r,center,solid(c+vec2<i32>(0,1)).x > 0.5);
        let gradient = vec2<f32>(right-center,below-center)*(min(h.x,h.y)/h)*uniforms.uStep.z;
        value = vec4<f32>(enforceFaces(c,face(c)-gradient),0.0,1.0);
    } else if (operation == 10 || operation == 13) {
        // Forward MacCormack prediction only; decay and sources follow the correction.
        if (solid(c).x < 0.5) {
            if (operation == 10) { value = centered(uScalars,trace(p)); } else { value = centered(uDye,trace(p)); }
        }
        value.a = 1.0;
    } else if (operation == 7 || operation == 8 || operation == 11 || operation == 12) {
        if (solid(c).x < 0.5) {
            let scalars = operation == 7 || operation == 11;
            let previous = trace(p);
            if (operation >= 11) {
                let forward = readCell(uScratch,c);
                let backward = centered(uScratch,traceDirection(p,1.0));
                if (scalars) {
                    value = clampToDonors(uScalars,previous,forward+0.5*(readCell(uScalars,c)-backward),forward);
                } else {
                    value = clampToDonors(uDye,previous,forward+0.5*(readCell(uDye,c)-backward),forward);
                }
            } else if (scalars) {
                value = centered(uScalars,previous);
            } else {
                value = centered(uDye,previous);
            }
            if (scalars) {
                value *= exp(-vec4<f32>(uniforms.uRates.y,uniforms.uRates.z,0.0,0.0)*uniforms.uStep.x);
            } else {
                value *= exp(-vec4<f32>(uniforms.uRates.w)*uniforms.uStep.x);
            }
            for (var k = 0; k < 64; k++) {
                if (f32(k) >= uniforms.uControl.y) { break; }
                let shape = textureLoad(uSources,vec2<i32>(0,k),0);
                let amount = textureLoad(uSources,vec2<i32>(2,k),0).rg*sourceWeight(p,shape);
                if (scalars) { value = vec4<f32>(value.rg+amount,value.ba); }
                else { value = vec4<f32>(value.rgb+textureLoad(uSources,vec2<i32>(3,k),0).rgb*amount.r,value.a); }
            }
            value = vec4<f32>(clamp(value.rgb,vec3<f32>(0.0),vec3<f32>(uniforms.uForces.w)),value.a);
        }
        value.a = 1.0;
    }
    return value;
}

@group(0) @binding(0) var<uniform> uResolution: vec2<f32>;
@group(0) @binding(3) var<uniform> uOrientation: f32;
struct Uniforms {
    uControl: vec4<f32>,
    uStep: vec4<f32>,
    uDomain: vec4<f32>,
};
@group(1) @binding(0) var<uniform> uniforms: Uniforms;
@group(1) @binding(5) var uPressure: texture_2d<f32>;
@group(1) @binding(7) var uAux: texture_2d<f32>;
@group(1) @binding(9) var uObstacles: texture_2d<f32>;
@group(1) @binding(17) var uLevel: texture_2d<f32>;
@group(1) @binding(19) var uCoarse: texture_2d<f32>;

fn inside(t: texture_2d<f32>, c: vec2<i32>) -> bool { return all(c >= vec2<i32>(0)) && all(c < vec2<i32>(textureDimensions(t))); }
fn load(t: texture_2d<f32>, cell: vec2<i32>) -> vec4<f32> {
    var c = cell;
    if (uOrientation < 0.0) { c.y = i32(textureDimensions(t).y)-1-c.y; }
    return textureLoad(t,c,0);
}
// x value, y right-hand side, z solid. Coarse levels store exactly this; the finest level is the
// field itself with the normalized right-hand side of the Jacobi pass. Outside cells are solid.
fn cell(c: vec2<i32>, fine: bool) -> vec3<f32> {
    if (!fine) {
        if (inside(uLevel,c)) { return load(uLevel,c).rgb; }
        return vec3<f32>(0.0,0.0,1.0);
    }
    if (!inside(uPressure,c)) { return vec3<f32>(0.0,0.0,1.0); }
    let h = uniforms.uDomain.zw/vec2<f32>(textureDimensions(uPressure));
    return vec3<f32>(load(uPressure,c).r,load(uAux,c).r*min(h.x,h.y)/uniforms.uStep.z,step(0.5,load(uObstacles,c).r));
}
// Weighted sum and total weight of the fluid neighbours. Halving both axes keeps the coefficients.
fn neighbours(c: vec2<i32>, fine: bool) -> vec2<f32> {
    let h = uniforms.uDomain.zw/vec2<f32>(textureDimensions(uPressure));
    let w = min(h.x,h.y)/h;
    var result = vec2<f32>(0.0);
    for (var axis = 0; axis < 2; axis++) { for (var signIndex = 0; signIndex < 2; signIndex++) {
        let signValue = select(1,-1,signIndex == 0);
        let n = cell(c+select(vec2<i32>(0,signValue),vec2<i32>(signValue,0),axis == 0),fine);
        let weight = select(w.y*w.y,w.x*w.x,axis == 0);
        if (n.z < 0.5) { result += vec2<f32>(weight*n.x,weight); }
    }}
    return result;
}
fn residual(c: vec2<i32>, fine: bool) -> f32 {
    let s = cell(c,fine);
    let n = neighbours(c,fine);
    return select(s.y-n.x+n.y*s.x,0.0,s.z > 0.5);
}
@fragment
fn fragmentMain(@location(0) vUv: vec2<f32>) -> @location(0) vec4<f32> {
    let uv = vec2<f32>(vUv.x,0.5+(vUv.y-0.5)*uOrientation);
    let c = vec2<i32>(floor(uv*uResolution));
    let operation = i32(uniforms.uControl.x);
    let fine = operation == 1 || operation == 5;
    var value = vec4<f32>(0.0,0.0,1.0,1.0);
    if (operation <= 2) {
        // Restriction sums the child residuals: the coarse cell is four times larger, so this is
        // the rediscretized coarse equation. A coarse cell is solid only when all children are.
        for (var j = 0; j < 2; j++) { for (var i = 0; i < 2; i++) {
            let child = 2*c+vec2<i32>(i,j);
            value.g += residual(child,fine);
            value.b = min(value.b,cell(child,fine).z);
        }}
    } else if (operation == 3) {
        let s = cell(c,false);
        let n = neighbours(c,false);
        var relaxed = 0.0;
        if (s.z < 0.5 && n.y > 0.0) { relaxed = mix(s.x,(n.x-s.y)/n.y,uniforms.uStep.w); }
        value = vec4<f32>(relaxed,s.yz,1.0);
    } else {
        // Bilinear prolongation from fluid coarse cells only, as the scalar sampler does.
        let s = cell(c,fine);
        let g = vec2<f32>(c)*0.5-0.25;
        let base = vec2<i32>(floor(g));
        let a = fract(g);
        var sum = 0.0;
        var weight = 0.0;
        for (var j = 0; j < 2; j++) { for (var i = 0; i < 2; i++) {
            let n = base+vec2<i32>(i,j);
            var e = vec3<f32>(0.0,0.0,1.0);
            if (inside(uCoarse,n)) { e = load(uCoarse,n).rgb; }
            let w = select(a.x,1.0-a.x,i == 0)*select(a.y,1.0-a.y,j == 0);
            if (e.z < 0.5) { sum += w*e.x; weight += w; }
        }}
        var corrected = 0.0;
        if (s.z < 0.5) { corrected = clamp(s.x+select(0.0,sum/weight,weight > 0.0),-2048.0,2048.0); }
        value = vec4<f32>(corrected,select(s.yz,vec2<f32>(0.0),fine),1.0);
    }
    return value;
}

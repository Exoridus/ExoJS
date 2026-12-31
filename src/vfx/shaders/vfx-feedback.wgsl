@group(0) @binding(1) var uTexture: texture_2d<f32>;
@group(0) @binding(3) var<uniform> uOrientation: f32;
struct Uniforms {
    uEvolution: vec4<f32>,
    uFlags: vec4<f32>,
    uHistoryDomain: vec4<f32>,
    uSourceDomain: vec4<f32>,
    uVelocityDomain: vec4<f32>,
};
@group(1) @binding(0) var<uniform> uniforms: Uniforms;
@group(1) @binding(1) var uSource: texture_2d<f32>;
@group(1) @binding(3) var uVelocity: texture_2d<f32>;

fn cell(t: texture_2d<f32>, inputCell: vec2<i32>) -> vec4<f32> {
    let size = vec2<i32>(textureDimensions(t));
    var c = inputCell;
    if (any(c < vec2<i32>(0)) || any(c >= size)) { return vec4<f32>(0.0); }
    if (uOrientation < 0.0) { c.y = size.y-1-c.y; }
    return textureLoad(t,c,0);
}
fn interpolate(t: texture_2d<f32>, index: vec2<f32>) -> vec4<f32> {
    let c = vec2<i32>(floor(index));
    let a = fract(index);
    return mix(mix(cell(t,c),cell(t,c+vec2<i32>(1,0)),a.x),mix(cell(t,c+vec2<i32>(0,1)),cell(t,c+vec2<i32>(1,1)),a.x),a.y);
}
fn centered(t: texture_2d<f32>, p: vec2<f32>, domain: vec4<f32>) -> vec4<f32> {
    let uv = (p-domain.xy)/domain.zw;
    if (any(uv < vec2<f32>(0.0)) || any(uv > vec2<f32>(1.0))) { return vec4<f32>(0.0); }
    return interpolate(t,uv*vec2<f32>(textureDimensions(t))-0.5);
}
fn velocity(p: vec2<f32>) -> vec2<f32> {
    let uv = (p-uniforms.uVelocityDomain.xy)/uniforms.uVelocityDomain.zw;
    if (any(uv < vec2<f32>(0.0)) || any(uv > vec2<f32>(1.0))) { return vec2<f32>(0.0); }
    let g = uv*vec2<f32>(textureDimensions(uVelocity));
    if (uniforms.uFlags.z < 0.5) { return interpolate(uVelocity,g-0.5).rg; }
    return vec2<f32>(interpolate(uVelocity,g-vec2<f32>(1.0,0.5)).r,interpolate(uVelocity,g-vec2<f32>(0.5,1.0)).g);
}
@fragment
fn fragmentMain(@location(0) vUv: vec2<f32>) -> @location(0) vec4<f32> {
    let uv = vec2<f32>(vUv.x,0.5+(vUv.y-0.5)*uOrientation);
    let p = uniforms.uHistoryDomain.xy+uv*uniforms.uHistoryDomain.zw;
    var previous = p;
    if (uniforms.uFlags.y > 0.5) { previous -= velocity(p)*uniforms.uFlags.w; }
    var value = centered(uTexture,previous,uniforms.uHistoryDomain)*uniforms.uEvolution.x;
    if (uniforms.uFlags.x > 0.5) { value += centered(uSource,p,uniforms.uSourceDomain)*uniforms.uEvolution.y*uniforms.uEvolution.z; }
    return clamp(value,vec4<f32>(-uniforms.uEvolution.w),vec4<f32>(uniforms.uEvolution.w));
}

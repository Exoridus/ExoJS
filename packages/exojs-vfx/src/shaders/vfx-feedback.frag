#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D uTexture;
uniform sampler2D uSource;
uniform sampler2D uVelocity;
uniform float uOrientation;
uniform vec4 uEvolution;
uniform vec4 uFlags;
uniform vec4 uHistoryDomain;
uniform vec4 uSourceDomain;
uniform vec4 uVelocityDomain;
in vec2 vUv;
out vec4 fragColor;

vec4 cell(sampler2D t, ivec2 c) {
    ivec2 size = textureSize(t,0);
    if (any(lessThan(c,ivec2(0))) || any(greaterThanEqual(c,size))) return vec4(0.0);
    if (uOrientation < 0.0) c.y = size.y-1-c.y;
    return texelFetch(t,c,0);
}
vec4 interpolate(sampler2D t, vec2 index) {
    ivec2 c = ivec2(floor(index));
    vec2 a = fract(index);
    return mix(mix(cell(t,c),cell(t,c+ivec2(1,0)),a.x),mix(cell(t,c+ivec2(0,1)),cell(t,c+ivec2(1,1)),a.x),a.y);
}
vec4 centered(sampler2D t, vec2 p, vec4 domain) {
    vec2 uv = (p-domain.xy)/domain.zw;
    if (any(lessThan(uv,vec2(0.0))) || any(greaterThan(uv,vec2(1.0)))) return vec4(0.0);
    return interpolate(t,uv*vec2(textureSize(t,0))-0.5);
}
vec2 velocity(vec2 p) {
    vec2 uv = (p-uVelocityDomain.xy)/uVelocityDomain.zw;
    if (any(lessThan(uv,vec2(0.0))) || any(greaterThan(uv,vec2(1.0)))) return vec2(0.0);
    vec2 g = uv*vec2(textureSize(uVelocity,0));
    if (uFlags.z < 0.5) return interpolate(uVelocity,g-0.5).rg;
    // FluidField R and G live on different MAC faces, not a common texel center.
    return vec2(interpolate(uVelocity,g-vec2(1.0,0.5)).r,interpolate(uVelocity,g-vec2(0.5,1.0)).g);
}
void main() {
    vec2 uv = vec2(vUv.x,0.5+(vUv.y-0.5)*uOrientation);
    vec2 p = uHistoryDomain.xy+uv*uHistoryDomain.zw;
    vec2 previous = p;
    if (uFlags.y > 0.5) previous -= velocity(p)*uFlags.w;
    vec4 value = centered(uTexture,previous,uHistoryDomain)*uEvolution.x;
    if (uFlags.x > 0.5) value += centered(uSource,p,uSourceDomain)*uEvolution.y*uEvolution.z;
    fragColor = clamp(value,vec4(-uEvolution.w),vec4(uEvolution.w));
}

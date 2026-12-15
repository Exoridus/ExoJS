#version 300 es
precision highp float;
precision highp int;
layout(std140) uniform DistortionDraw3D {
  mat4 u_projection;
  vec4 u_center; vec4 u_right; vec4 u_up; vec4 u_effect;
  vec4 u_viewport; vec4 u_surface; vec4 u_depth;
};
uniform sampler2D u_sceneColor;
uniform sampler2D u_sceneDepth;
in vec2 v_local;
layout(location=0) out vec4 outColor;
layout(location=1) out vec4 outReveal;

float viewDistance(float depth) {
  float ndc = depth * 2. - 1.;
  return -(u_depth.y - ndc * u_depth.w) / (ndc * u_depth.z - u_depth.x);
}
float depthAt(ivec2 pixel) {
  ivec2 low = ivec2(u_viewport.xy);
  ivec2 high = ivec2(u_viewport.xy + u_viewport.zw) - 1;
  return texelFetch(u_sceneDepth, clamp(pixel, low, high), 0).r;
}
float filterDepth(vec2 pixel) {
  ivec2 base = ivec2(floor(pixel - 0.5));
  return min(min(depthAt(base), depthAt(base + ivec2(1,0))), min(depthAt(base + ivec2(0,1)), depthAt(base + ivec2(1,1))));
}
void main() {
  float r2 = dot(v_local, v_local);
  if (r2 >= 1.) discard;
  float background = depthAt(ivec2(gl_FragCoord.xy));
  if (gl_FragCoord.z > background + 1e-6) discard;
  float radius = sqrt(r2);
  float edge = 1. - smoothstep(0.75, 1., radius);
  float coverage = edge;
  vec2 offset;
  if (u_effect.w < 0.5) {
    float phase = u_effect.z;
    offset = vec2(sin(v_local.y*11. + v_local.x*4. + phase*2.) * cos(v_local.x*7. - v_local.y*3. - phase),
                  cos(v_local.x*9. + v_local.y*6. - phase*3.) * sin(v_local.y*5. + phase));
    offset /= max(1., length(offset));
    offset *= edge * (1. - r2);
  } else if (u_effect.w < 1.5) {
    float ring = u_effect.z / 6.28318530718;
    float distance = radius - ring;
    float band = distance / 0.09;
    coverage *= exp(-band * band) * smoothstep(0., 0.08, ring);
    offset = v_local / max(radius, 1e-6) * (sin(distance * 35.) * coverage);
  } else {
    offset = v_local * (1. - r2) * edge;
  }
  offset *= vec2(1., u_surface.w) * u_effect.x;
  vec2 pixel = clamp(gl_FragCoord.xy + offset, u_viewport.xy + 0.5, u_viewport.xy + u_viewport.zw - 0.5);
  // Reject every bilinear tap that could import an opaque foreground silhouette.
  if (gl_FragCoord.z > filterDepth(pixel) + 1e-6) pixel = gl_FragCoord.xy;
  vec4 color = texture(u_sceneColor, pixel / u_surface.xy);
  float alpha = color.a * coverage * u_effect.y;
  if (u_surface.z > 0.) alpha *= clamp((viewDistance(background) - u_center.w) / u_surface.z, 0., 1.);
  if (alpha <= 1e-6) discard;
  vec3 rgb = color.rgb / max(color.a, 1e-6);
  float weight = clamp(alpha * max(1e-2, 3e3 * pow(max(1. - max(u_center.w, 0.1) / 90., 0.02), 3.)), 1e-3, 1e3);
  outColor = vec4(rgb * alpha * weight, alpha * weight);
  outReveal = vec4(alpha);
}

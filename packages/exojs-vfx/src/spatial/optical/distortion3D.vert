#version 300 es
precision highp float;
layout(std140) uniform DistortionDraw3D {
  mat4 u_projection;
  vec4 u_center; vec4 u_right; vec4 u_up; vec4 u_effect;
  vec4 u_viewport; vec4 u_surface; vec4 u_depth;
};
out vec2 v_local;
const vec2 corners[6] = vec2[6](vec2(-1.,-1.),vec2(1.,-1.),vec2(1.,1.),vec2(-1.,-1.),vec2(1.,1.),vec2(-1.,1.));
void main() {
  v_local = corners[gl_VertexID];
  vec3 world = u_center.xyz + u_right.xyz * (v_local.x * u_right.w) + u_up.xyz * (v_local.y * u_up.w);
  gl_Position = u_projection * vec4(world, 1.);
}

#version 300 es
precision highp float;
precision highp int;
layout(location=0) in vec4 a_positionAge;
layout(location=1) in vec4 a_velocityLife;
layout(location=2) in vec4 a_sizeAngle;
layout(location=3) in uvec4 a_identity;
layout(location=4) in vec3 a_meshPosition;
layout(location=5) in vec3 a_meshNormal;
layout(location=6) in vec2 a_meshUv;
layout(std140) uniform ParticleDraw3D {
  mat4 u_projection; mat4 u_world; mat4 u_view;
  vec4 u_right; vec4 u_up; uvec4 u_render; vec4 u_effects;
  vec4 u_sheet; vec4 u_depth; vec4 u_surface;
  vec4 u_ambient; vec4 u_sunDirection; vec4 u_sunColor;
  uvec4 u_textureFlags; vec4 u_uvRect;
};
out vec2 v_uv; out vec4 v_color; out vec3 v_normal; out float v_distance; out vec2 v_local;
vec3 safeNormalize3D(vec3 value,vec3 fallback) { float length2=dot(value,value); return length2>1e-12?value*inversesqrt(length2):fallback; }
vec3 linear3D(vec3 value) { return mix(pow((value+0.055)/1.055,vec3(2.4)),value/12.92,lessThanEqual(value,vec3(0.04045))); }
void main() {
  vec2 corners[6]=vec2[](vec2(-.5,-.5),vec2(.5,-.5),vec2(.5,.5),vec2(-.5,-.5),vec2(.5,.5),vec2(-.5,.5));
  vec2 corner=corners[gl_VertexID%6]; vec2 uv=corner+.5;
  uint packed=a_identity.x;
  vec3 srgb=vec3(float(packed&255u),float((packed>>8u)&255u),float((packed>>16u)&255u))/255.;
  float age=a_positionAge.w; float lifetime=a_velocityLife.w; float alpha=float(packed>>24u)/255.;
  if(u_surface.z>0.) alpha*=clamp(age/max(lifetime*u_surface.z,1e-6),0.,1.);
  if(u_surface.w>0.) alpha*=clamp((lifetime-age)/max(lifetime*u_surface.w,1e-6),0.,1.);
  vec3 center=(u_world*vec4(a_positionAge.xyz,1.)).xyz;
  vec3 right=u_right.xyz; vec3 up=u_up.xyz;
  vec3 velocity=(u_world*vec4(a_velocityLife.xyz,0.)).xyz; uint mode=u_render.z;
  if(mode==1u) { up=vec3(0.,1.,0.); right=safeNormalize3D(vec3(u_right.x,0.,u_right.z),vec3(1.,0.,0.)); }
  if(mode==2u) { right=safeNormalize3D(u_world[0].xyz,vec3(1.,0.,0.)); up=safeNormalize3D(u_world[1].xyz,vec3(0.,1.,0.)); }
  if(mode==3u||mode==4u) { vec2 screen=vec2(dot(velocity,u_right.xyz),dot(velocity,u_up.xyz)); vec2 axis=dot(screen,screen)>1e-12?normalize(screen):vec2(0.,1.); up=u_right.xyz*axis.x+u_up.xyz*axis.y; right=u_right.xyz*axis.y-u_up.xyz*axis.x; }
  float c=cos(a_sizeAngle.z),s=sin(a_sizeAngle.z);
  vec2 extent=a_sizeAngle.xy*vec2(length(u_world[0].xyz),length(u_world[1].xyz));
  if(mode==4u) extent.y+=length(velocity)*u_effects.w;
  vec2 scaledCorner=corner*extent;
  vec2 rotated=vec2(c*scaledCorner.x-s*scaledCorner.y,s*scaledCorner.x+c*scaledCorner.y);
  vec3 position=center+right*rotated.x+up*rotated.y;
  if(mode==2u) {
    vec2 local=corner*a_sizeAngle.xy;
    vec2 oriented=vec2(c*local.x-s*local.y,s*local.x+c*local.y);
    position=center+u_world[0].xyz*oriented.x+u_world[1].xyz*oriented.y;
  }
  vec3 normal=safeNormalize3D(cross(right,up),vec3(0.,0.,1.));
  if(mode==5u) {
    vec3 local=a_meshPosition*vec3(a_sizeAngle.xy,a_sizeAngle.x);
    local.xy=mat2(c,s,-s,c)*local.xy;
    position=(u_world*vec4(a_positionAge.xyz+local,1.)).xyz;
    vec3 adjusted=a_meshNormal/max(vec3(a_sizeAngle.xy,a_sizeAngle.x),vec3(1e-6)); adjusted.xy=mat2(c,s,-s,c)*adjusted.xy;
    normal=safeNormalize3D(transpose(inverse(mat3(u_world)))*adjusted,vec3(0.,1.,0.)); uv=a_meshUv; corner=vec2(0.);
  }
  uint frame=uint(max(0.,floor(age*u_sheet.z)))%max(1u,uint(u_sheet.x*u_sheet.y));
  uv=(uv+vec2(float(frame%uint(u_sheet.x)),float(frame/uint(u_sheet.x))))/u_sheet.xy;
  uv=u_uvRect.xy+uv*u_uvRect.zw; if(u_textureFlags.z!=0u) uv.y=1.-uv.y;
  gl_Position=u_projection*vec4(position,1.); v_uv=uv; v_color=vec4(linear3D(srgb),alpha); v_normal=normal;
  v_distance=-(u_view*vec4(position,1.)).z; v_local=corner*2.;
}

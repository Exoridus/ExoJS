#version 300 es
precision highp float;
precision highp int;
layout(std140) uniform ParticleDraw3D {
  mat4 u_projection; mat4 u_world; mat4 u_view;
  vec4 u_right; vec4 u_up; uvec4 u_render; vec4 u_effects;
  vec4 u_sheet; vec4 u_depth; vec4 u_surface;
  vec4 u_ambient; vec4 u_sunDirection; vec4 u_sunColor;
  uvec4 u_textureFlags; vec4 u_uvRect;
};
uniform sampler2D u_texture;
uniform sampler2D u_sceneDepth;
in vec2 v_uv; in vec4 v_color; in vec3 v_normal; in float v_distance; in vec2 v_local;
layout(location=0) out vec4 outColor;
#ifdef PARTICLE_WEIGHTED
layout(location=1) out vec4 outReveal;
#endif
float viewDistance3D(float depth) { float ndc=depth*2.-1.; return -(u_depth.y-ndc*u_depth.w)/(ndc*u_depth.z-u_depth.x); }
void main() {
  vec4 tex=texture(u_texture,v_uv); if(u_textureFlags.y!=0u) tex.a=1.;
  if(u_textureFlags.x!=0u&&tex.a>1e-6) tex.rgb/=tex.a;
  float alpha=tex.a*v_color.a;
  if(u_sheet.w>0.) alpha*=pow(max(0.,1.-dot(v_local,v_local)),2.);
  if(u_effects.y>0.) alpha*=clamp(v_distance/u_effects.y,0.,1.);
#ifdef PARTICLE_WEIGHTED
  float background=texelFetch(u_sceneDepth,ivec2(gl_FragCoord.xy),0).r;
  if(gl_FragCoord.z>background+1e-5) discard;
  if(u_effects.x>0.) alpha*=clamp((viewDistance3D(background)-v_distance)/u_effects.x,0.,1.);
#endif
  vec3 illumination=vec3(1.);
  if(u_render.w!=0u) illumination=u_ambient.xyz+u_sunColor.xyz*max(0.,dot(normalize(v_normal),-u_sunDirection.xyz));
  vec3 rgb=tex.rgb*v_color.rgb*(illumination+u_effects.z);
#ifdef PARTICLE_WEIGHTED
  float weight=clamp(alpha*max(1e-2,3e3*pow(max(1.-max(v_distance,.1)/90.,.02),3.)),1e-3,1e3);
  outColor=vec4(rgb*alpha*weight,alpha*weight); outReveal=vec4(alpha);
#else
  outColor=vec4(rgb*alpha,alpha);
#endif
}

struct PbrSurfaceOutput {
  @location(0) normalDepth: vec4<f32>,
  @location(1) diffuse: vec4<f32>,
  @location(2) radiance: vec4<f32>,
  @location(3) shaded: vec4<f32>,
};

@fragment
fn surfaceFragmentMain(in: VertexOutput, @builtin(front_facing) frontFacing: bool) -> PbrSurfaceOutput {
  let surface = pbrReadSurface(in);
  let flags = i32(in.materialMeta.y + 0.5);
  if ((flags & 8) != 0 && surface.base.a < pbrParameter(2).w) { discard; }
  let shading = pbrShade(in, surface, frontFacing, true);
  let linearDepth = dot(scene.cameraPos.xyz - in.worldPos, cross(scene.cameraRight.xyz, scene.cameraUp.xyz));
  return PbrSurfaceOutput(
    vec4<f32>(shading.normal, linearDepth),
    shading.diffuseResponse,
    vec4<f32>(shading.diffuseRadiance, 1.0),
    vec4<f32>(shading.color, 1.0),
  );
}

fn deformationPose(index: u32) -> vec4<f32> {
  let width = textureDimensions(tex11, 0).x;
  return textureLoad(tex11, vec2<i32>(i32(index % width), i32(index / width)), 0);
}
fn deformationSkin(index: u32) -> vec4<f32> {
  let width = textureDimensions(tex9, 0).x;
  return textureLoad(tex9, vec2<i32>(i32(index % width), i32(index / width)), 0);
}
fn deformationMorph(index: u32) -> vec4<f32> {
  let width = textureDimensions(tex10, 0).x;
  return textureLoad(tex10, vec2<i32>(i32(index % width), i32(index / width)), 0);
}
fn deformationJoint(joint: u32) -> mat4x4<f32> {
  let offset = 4u + joint * 4u;
  return mat4x4<f32>(deformationPose(offset), deformationPose(offset + 1u), deformationPose(offset + 2u), deformationPose(offset + 3u));
}

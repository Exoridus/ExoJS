uniform highp sampler2D u_textures[12];
vec4 deformationPose(int row, int index) {
  int width = textureSize(u_textures[11], 0).x;
  return texelFetch(u_textures[11], ivec2(index % width, row + index / width), 0);
}
vec4 deformationSkin(int index) {
  int width = textureSize(u_textures[9], 0).x;
  return texelFetch(u_textures[9], ivec2(index % width, index / width), 0);
}
vec4 deformationMorph(int index) {
  int width = textureSize(u_textures[10], 0).x;
  return texelFetch(u_textures[10], ivec2(index % width, index / width), 0);
}
mat4 deformationJoint(int row, int joint) {
  int offset = 4 + joint * 4;
  return mat4(deformationPose(row, offset), deformationPose(row, offset + 1), deformationPose(row, offset + 2), deformationPose(row, offset + 3));
}

vec4 deformationHeader = deformationPose(deformationRow, 0);
int deformationJointCount = int(deformationHeader.z);
int deformationActiveCount = int(deformationHeader.w);
for (int morphIndex = 0; morphIndex < deformationActiveCount; morphIndex++) {
  vec4 record = deformationPose(deformationRow, 4 + deformationJointCount * 4 + morphIndex);
  vec3 offsets = deformationMorph(int(record.x)).xyz;
  if (offsets.x >= 0.0) spatialPosition += deformationMorph(int(offsets.x) + gl_VertexID).xyz * record.y;
  if (offsets.y >= 0.0) vertexNormal += deformationMorph(int(offsets.y) + gl_VertexID).xyz * record.y;
  if (offsets.z >= 0.0) spatialTangent.xyz += deformationMorph(int(offsets.z) + gl_VertexID).xyz * record.y;
}
int deformationSets = int(deformationHeader.y) / 4;
if (deformationSets > 0) {
  mat4 deformationMatrix = mat4(0.0);
  float deformationWeight = 0.0;
  for (int setIndex = 0; setIndex < deformationSets; setIndex++) {
    int offset = (gl_VertexID * deformationSets + setIndex) * 2;
    vec4 joints = deformationSkin(offset);
    vec4 weights = deformationSkin(offset + 1);
    for (int component = 0; component < 4; component++) {
      if (weights[component] > 0.0) {
        deformationMatrix += deformationJoint(deformationRow, int(joints[component])) * weights[component];
        deformationWeight += weights[component];
      }
    }
  }
  deformationMatrix /= deformationWeight;
  mat3 deformationLinear = mat3(deformationMatrix);
  spatialPosition = (deformationMatrix * vec4(spatialPosition, 1.0)).xyz;
  vertexNormal = spatialNormal(deformationLinear, vertexNormal);
  spatialTangent.xyz = deformationLinear * spatialTangent.xyz;
  spatialTangent.w *= dot(deformationLinear[0], cross(deformationLinear[1], deformationLinear[2])) < 0.0 ? -1.0 : 1.0;
}

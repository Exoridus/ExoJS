let deformationHeader = deformationPose(deformationRow, 0u);
let deformationJointCount = u32(deformationHeader.z);
let deformationActiveCount = u32(deformationHeader.w);
for (var morphIndex = 0u; morphIndex < deformationActiveCount; morphIndex++) {
  let record = deformationPose(deformationRow, 4u + deformationJointCount * 4u + morphIndex);
  let offsets = deformationMorph(u32(record.x)).xyz;
  if (offsets.x >= 0.0) { spatialPosition += deformationMorph(u32(offsets.x) + in.vertexIndex).xyz * record.y; }
  if (offsets.y >= 0.0) { vertexNormal += deformationMorph(u32(offsets.y) + in.vertexIndex).xyz * record.y; }
  if (offsets.z >= 0.0) { spatialTangent = vec4<f32>(spatialTangent.xyz + deformationMorph(u32(offsets.z) + in.vertexIndex).xyz * record.y, spatialTangent.w); }
}
let deformationSets = u32(deformationHeader.y) / 4u;
if (deformationSets > 0u) {
  var deformationMatrix = mat4x4<f32>();
  var deformationWeight = 0.0;
  for (var setIndex = 0u; setIndex < deformationSets; setIndex++) {
    let offset = (in.vertexIndex * deformationSets + setIndex) * 2u;
    let joints = deformationSkin(offset);
    let weights = deformationSkin(offset + 1u);
    for (var component = 0u; component < 4u; component++) {
      if (weights[component] > 0.0) {
        deformationMatrix += deformationJoint(deformationRow, u32(joints[component])) * weights[component];
        deformationWeight += weights[component];
      }
    }
  }
  deformationMatrix *= 1.0 / deformationWeight;
  let deformationLinear = mat3x3<f32>(deformationMatrix[0].xyz, deformationMatrix[1].xyz, deformationMatrix[2].xyz);
  spatialPosition = (deformationMatrix * vec4<f32>(spatialPosition, 1.0)).xyz;
  vertexNormal = spatialNormal(deformationLinear, vertexNormal);
  let deformationOrientation = select(1.0, -1.0, dot(deformationLinear[0], cross(deformationLinear[1], deformationLinear[2])) < 0.0);
  spatialTangent = vec4<f32>(deformationLinear * spatialTangent.xyz, spatialTangent.w * deformationOrientation);
}

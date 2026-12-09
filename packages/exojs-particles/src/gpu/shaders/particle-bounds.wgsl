var<workgroup> extentLow: array<vec2<f32>, 64>;
var<workgroup> extentHigh: array<vec2<f32>, 64>;
fn orderedKey(value: f32) -> u32 {
  let bits = bitcast<u32>(value);
  return select(bits | 0x80000000u, ~bits, (bits >> 31u) != 0u);
}
@compute @workgroup_size(1)
fn boundsReset() {
  atomicStore(&arena[34], 0xffffffffu); atomicStore(&arena[35], 0xffffffffu);
  atomicStore(&arena[36], 0u); atomicStore(&arena[37], 0u);
}
// Extent of every live position grown by its quad radius (frame.extension.x times the scale length).
@compute @workgroup_size(64)
fn bounds(@builtin(global_invocation_id) id: vec3<u32>, @builtin(local_invocation_index) local: u32) {
  var low = vec2(3.0e38); var high = vec2(-3.0e38);
  if (id.x < atomicLoad(&arena[0])) {
    let base = id.x * 10u;
    let center = vec2(bitcast<f32>(instances[base]), bitcast<f32>(instances[base + 1u]));
    let radius = length(vec2(bitcast<f32>(instances[base + 2u]), bitcast<f32>(instances[base + 3u]))) * frame.extension.x;
    low = center - radius; high = center + radius;
  }
  extentLow[local] = low; extentHigh[local] = high;
  workgroupBarrier();
  for (var stride = 32u; stride > 0u; stride >>= 1u) {
    if (local < stride) {
      extentLow[local] = min(extentLow[local], extentLow[local + stride]);
      extentHigh[local] = max(extentHigh[local], extentHigh[local + stride]);
    }
    workgroupBarrier();
  }
  if (local == 0u && extentLow[0].x <= extentHigh[0].x) {
    atomicMin(&arena[34], orderedKey(extentLow[0].x)); atomicMin(&arena[35], orderedKey(extentLow[0].y));
    atomicMax(&arena[36], orderedKey(extentHigh[0].x)); atomicMax(&arena[37], orderedKey(extentHigh[0].y));
  }
}

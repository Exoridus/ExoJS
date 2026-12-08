// Member m of slot s lives at word m * capacity + s, so each member access of a workgroup is one
// contiguous transaction instead of an 80-byte strided gather.
@group(0) @binding(1) var<storage, read_write> particles: array<u32>;
fn member(slot: u32, index: u32) -> u32 { return index * frame.step.x + slot; }
fn particleGeneration(slot: u32) -> u32 { return particles[member(slot, 13u)]; }
fn clearParticle(slot: u32) { particles[member(slot, 15u)] = 0u; }
fn loadParticle(slot: u32) -> Particle {
  var p: Particle;
  p.position = vec2(bitcast<f32>(particles[member(slot, 0u)]), bitcast<f32>(particles[member(slot, 1u)]));
  p.velocity = vec2(bitcast<f32>(particles[member(slot, 2u)]), bitcast<f32>(particles[member(slot, 3u)]));
  p.scale = vec2(bitcast<f32>(particles[member(slot, 4u)]), bitcast<f32>(particles[member(slot, 5u)]));
  p.age = bitcast<f32>(particles[member(slot, 6u)]);
  p.lifetime = bitcast<f32>(particles[member(slot, 7u)]);
  p.rotation = bitcast<f32>(particles[member(slot, 8u)]);
  p.rotationSpeed = bitcast<f32>(particles[member(slot, 9u)]);
  p.color = particles[member(slot, 10u)];
  p.seed = particles[member(slot, 11u)];
  p.stage = particles[member(slot, 12u)];
  p.generation = particles[member(slot, 13u)];
  p.depth = particles[member(slot, 14u)];
  p.alive = particles[member(slot, 15u)];
  p.distance = bitcast<f32>(particles[member(slot, 16u)]);
  p.parentSlot = particles[member(slot, 17u)];
  p.parentGeneration = particles[member(slot, 18u)];
  p.slot = particles[member(slot, 19u)];
  return p;
}
fn storeParticle(slot: u32, p: Particle) {
  particles[member(slot, 0u)] = bitcast<u32>(p.position.x); particles[member(slot, 1u)] = bitcast<u32>(p.position.y);
  particles[member(slot, 2u)] = bitcast<u32>(p.velocity.x); particles[member(slot, 3u)] = bitcast<u32>(p.velocity.y);
  particles[member(slot, 4u)] = bitcast<u32>(p.scale.x); particles[member(slot, 5u)] = bitcast<u32>(p.scale.y);
  particles[member(slot, 6u)] = bitcast<u32>(p.age);
  particles[member(slot, 7u)] = bitcast<u32>(p.lifetime);
  particles[member(slot, 8u)] = bitcast<u32>(p.rotation);
  particles[member(slot, 9u)] = bitcast<u32>(p.rotationSpeed);
  particles[member(slot, 10u)] = p.color;
  particles[member(slot, 11u)] = p.seed;
  particles[member(slot, 12u)] = p.stage;
  particles[member(slot, 13u)] = p.generation;
  particles[member(slot, 14u)] = p.depth;
  particles[member(slot, 15u)] = p.alive;
  particles[member(slot, 16u)] = bitcast<u32>(p.distance);
  particles[member(slot, 17u)] = p.parentSlot;
  particles[member(slot, 18u)] = p.parentGeneration;
  particles[member(slot, 19u)] = p.slot;
}
// Simulation changes only integrated members; writing back the rest would double dense-step bandwidth.
fn storeIntegrated(slot: u32, p: Particle) {
  particles[member(slot, 0u)] = bitcast<u32>(p.position.x); particles[member(slot, 1u)] = bitcast<u32>(p.position.y);
  particles[member(slot, 2u)] = bitcast<u32>(p.velocity.x); particles[member(slot, 3u)] = bitcast<u32>(p.velocity.y);
  particles[member(slot, 6u)] = bitcast<u32>(p.age);
  particles[member(slot, 8u)] = bitcast<u32>(p.rotation);
  particles[member(slot, 15u)] = p.alive;
  particles[member(slot, 16u)] = bitcast<u32>(p.distance);
}

// One global atomic per workgroup and list instead of one per particle; a single shared
// counter otherwise serializes every invocation of dense and expiry-heavy steps.
var<workgroup> groupDraws: atomic<u32>;
var<workgroup> groupFrees: atomic<u32>;
var<workgroup> groupDrawBase: u32;
var<workgroup> groupFreeBase: u32;
fn claimDraw(born: bool) -> u32 { return atomicAdd(&groupDraws, 1u); }
fn claimFree() -> u32 { return atomicAdd(&groupFrees, 1u); }
fn reserveGroup(local: u32, born: bool) {
  workgroupBarrier();
  if (local == 0u) {
    let draws = atomicLoad(&groupDraws); let frees = atomicLoad(&groupFrees);
    if (draws > 0u) { groupDrawBase = atomicAdd(&arena[1], draws); if (born) { atomicAdd(&arena[9], draws); } }
    if (frees > 0u) { groupFreeBase = atomicAdd(&arena[2], frees); atomicAdd(&arena[10], frees); }
  }
  workgroupBarrier();
}

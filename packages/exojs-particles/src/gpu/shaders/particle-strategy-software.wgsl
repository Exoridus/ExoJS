// Interleaved 80-byte records. Software adapters vectorize whole-record access better than
// separate member arrays.
@group(0) @binding(1) var<storage, read_write> particles: array<Particle>;
fn particleGeneration(slot: u32) -> u32 { return particles[slot].generation; }
fn clearParticle(slot: u32) { particles[slot].alive = 0u; }
fn loadParticle(slot: u32) -> Particle { return particles[slot]; }
fn storeParticle(slot: u32, p: Particle) { particles[slot] = p; }
fn storeIntegrated(slot: u32, p: Particle) { particles[slot] = p; }

// Software adapters emulate workgroup memory and barriers per invocation, which costs more than
// per-particle global tickets. No workgroup variable may be referenced: its zero initialization
// alone inserts a barrier.
const groupDrawBase = 0u;
const groupFreeBase = 0u;
fn claimDraw(born: bool) -> u32 {
  if (born) { atomicAdd(&arena[9], 1u); }
  return atomicAdd(&arena[1], 1u);
}
fn claimFree() -> u32 {
  atomicAdd(&arena[10], 1u);
  return atomicAdd(&arena[2], 1u);
}
fn reserveGroup(local: u32, born: bool) {}

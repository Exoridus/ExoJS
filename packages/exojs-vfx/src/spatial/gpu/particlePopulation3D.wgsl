struct Frame3D {
  control: vec4u,
  time: vec4f,
  acceleration: vec4f,
  events: vec4u,
  children: vec4f,
  timing: vec4f,
  morphStart: vec4f,
  morphEnd: vec4f,
  extra: vec4u,
  morphParams: vec4f,
}
struct Particle3D {
  position: vec3f, age: f32,
  velocity: vec3f, lifetime: f32,
  size: vec2f, rotation: f32, angular: f32,
  color: u32, seed: u32, emitter: u32, identityBits: u32,
}
struct Emission3D { a: vec4u, b: vec4u, c: vec4u, d: vec4u, e: vec4u }
struct Shape3D { source: vec4u, destination: vec4u }
@group(0) @binding(0) var<uniform> frame: Frame3D;
@group(0) @binding(1) var<storage, read_write> state: array<u32>;
@group(0) @binding(2) var<storage, read_write> arena: array<atomic<u32>>;
@group(0) @binding(3) var<storage, read> commands: array<Emission3D>;
@group(0) @binding(4) var<storage, read_write> eventData: array<Particle3D>;
@group(0) @binding(5) var<storage, read> shapes: array<Shape3D>;
@group(0) @binding(6) var<storage, read> colliders: array<VfxCollider3D>;

fn at3D(slot: u32, member: u32) -> u32 { return member * frame.control.x + slot; }
fn freeAt3D(index: u32) -> u32 { return 32u + index; }
fn aliveAt3D(index: u32, bank: u32) -> u32 { return 32u + frame.control.x * (1u + bank) + index; }
fn load3D(slot: u32) -> Particle3D {
  var p: Particle3D;
  p.position = vec3f(bitcast<f32>(state[at3D(slot, 0u)]), bitcast<f32>(state[at3D(slot, 1u)]), bitcast<f32>(state[at3D(slot, 2u)]));
  p.age = bitcast<f32>(state[at3D(slot, 3u)]);
  p.velocity = vec3f(bitcast<f32>(state[at3D(slot, 4u)]), bitcast<f32>(state[at3D(slot, 5u)]), bitcast<f32>(state[at3D(slot, 6u)]));
  p.lifetime = bitcast<f32>(state[at3D(slot, 7u)]);
  p.size = vec2f(bitcast<f32>(state[at3D(slot, 8u)]), bitcast<f32>(state[at3D(slot, 9u)]));
  p.rotation = bitcast<f32>(state[at3D(slot, 10u)]); p.angular = bitcast<f32>(state[at3D(slot, 11u)]);
  p.color = state[at3D(slot, 12u)]; p.seed = state[at3D(slot, 13u)]; p.emitter = state[at3D(slot, 14u)]; p.identityBits = state[at3D(slot, 15u)];
  return p;
}
fn store3D(slot: u32, p: Particle3D) {
  state[at3D(slot, 0u)] = bitcast<u32>(p.position.x); state[at3D(slot, 1u)] = bitcast<u32>(p.position.y); state[at3D(slot, 2u)] = bitcast<u32>(p.position.z);
  state[at3D(slot, 3u)] = bitcast<u32>(p.age);
  state[at3D(slot, 4u)] = bitcast<u32>(p.velocity.x); state[at3D(slot, 5u)] = bitcast<u32>(p.velocity.y); state[at3D(slot, 6u)] = bitcast<u32>(p.velocity.z);
  state[at3D(slot, 7u)] = bitcast<u32>(p.lifetime);
  state[at3D(slot, 8u)] = bitcast<u32>(p.size.x); state[at3D(slot, 9u)] = bitcast<u32>(p.size.y);
  state[at3D(slot, 10u)] = bitcast<u32>(p.rotation); state[at3D(slot, 11u)] = bitcast<u32>(p.angular);
  state[at3D(slot, 12u)] = p.color; state[at3D(slot, 13u)] = p.seed; state[at3D(slot, 14u)] = p.emitter; state[at3D(slot, 15u)] = p.identityBits;
}
fn hash3D(value: u32) -> u32 {
  var x = value; x = (x ^ (x >> 16u)) * 0x7feb352du; x = (x ^ (x >> 15u)) * 0x846ca68bu; return x ^ (x >> 16u);
}
fn random3D(value: u32) -> f32 { return f32(hash3D(value) >> 8u) / 16777216.0; }
fn morphUnit3D(value: u32) -> f32 { return f32(hash3D(value) >> 8u) / 16777215.0; }
fn direction3D(seed: u32) -> vec3f {
  let z = 2.0 * random3D(seed ^ 0x9e3779b9u) - 1.0; let phi = 6.28318530718 * random3D(seed ^ 0x85ebca6bu);
  // Keep sin/cos inside the WGSL specified accuracy interval.
  let angle = select(phi, phi - 6.28318530718, phi > 3.14159265359);
  let r = sqrt(max(0.0, 1.0 - z * z)); return vec3f(r * cos(angle), r * sin(angle), z);
}
fn morph3D(particle: Particle3D) -> Particle3D {
  var p = particle;
  let count = u32(frame.timing.z);
  if (count == 0u) { return p; }
  let entry = shapes[p.seed % count];
  let delay = morphUnit3D((p.seed ^ frame.extra.z) ^ 0x68bc21ebu) * frame.morphStart.w;
  var progress = clamp(frame.time.w, 0.0, 1.0);
  if (frame.morphParams.y == 0.0) { progress = clamp((p.age - delay) / max(0.000001, frame.morphParams.x), 0.0, 1.0); }
  let t = progress * progress * (3.0 - 2.0 * progress);
  let scatterSeed = p.seed ^ frame.extra.z;
  let scatter = vec3f(morphUnit3D(scatterSeed), morphUnit3D(scatterSeed ^ 0x9e3779b9u), morphUnit3D(scatterSeed ^ 0x85ebca6bu)) * 2.0 - 1.0;
  let start = bitcast<vec3f>(entry.source.xyz) + frame.morphStart.xyz;
  let destination = bitcast<vec3f>(entry.destination.xyz) + frame.morphEnd.xyz;
  if (progress == 0.0) { p.position = start; }
  else if (progress == 1.0) { p.position = destination; }
  else { p.position = mix(start, destination, t) + scatter * (frame.timing.w * 4.0 * progress * (1.0 - progress)); }
  if (frame.morphEnd.w > 0.0) {
    let a = vec4f(f32(entry.source.w & 255u), f32((entry.source.w >> 8u) & 255u), f32((entry.source.w >> 16u) & 255u), f32(entry.source.w >> 24u));
    let b = vec4f(f32(entry.destination.w & 255u), f32((entry.destination.w >> 8u) & 255u), f32((entry.destination.w >> 16u) & 255u), f32(entry.destination.w >> 24u));
    let c = vec4u(floor(mix(a, b, t) + 0.5)); p.color = c.x | (c.y << 8u) | (c.z << 16u) | (c.w << 24u);
  }
  p.velocity = vec3f(0.0);
  return p;
}
// Cumulative counters keep a sticky precision-loss flag instead of silently wrapping.
fn incrementDiagnostic3D(index: u32, amount: u32) {
  let previous = atomicAdd(&arena[index], amount);
  if (previous > 0xffffffffu - amount) { atomicStore(&arena[9], 1u); }
}
fn appendEvent3D(p: Particle3D) {
  if (frame.events.y == 0u || ((p.identityBits >> 16u) & 255u) >= frame.events.z) { return; }
  let index = atomicAdd(&arena[7], 1u);
  if (index < frame.control.w) { eventData[index] = p; }
  else { incrementDiagnostic3D(8u, 1u); }
}
var<workgroup> survivorCount3D: atomic<u32>;
var<workgroup> deadCount3D: atomic<u32>;
var<workgroup> survivorBase3D: u32;
var<workgroup> deadBase3D: u32;
@compute @workgroup_size(64) fn initialize3D(@builtin(global_invocation_id) id: vec3u) {
  if (id.x < frame.control.x) {
    atomicStore(&arena[freeAt3D(id.x)], frame.control.x - id.x - 1u);
    for (var member = 0u; member < 16u; member++) { state[at3D(id.x, member)] = 0u; }
  }
  if (id.x == 0u) {
    for (var index = 0u; index < 32u; index++) { atomicStore(&arena[index], 0u); }
    atomicStore(&arena[2], frame.control.x);
    atomicStore(&arena[16], frame.extra.w); atomicStore(&arena[18], 0u); atomicStore(&arena[19], 0u);
    atomicStore(&arena[25], 1u); atomicStore(&arena[26], 1u);
  }
}
@compute @workgroup_size(1) fn begin3D() {
  atomicStore(&arena[1], 0u); atomicStore(&arena[7], 0u);
  incrementDiagnostic3D(10u, 1u);
}
@compute @workgroup_size(64) fn simulate3D(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) local: u32) {
  if (local == 0u) { atomicStore(&survivorCount3D, 0u); atomicStore(&deadCount3D, 0u); }
  workgroupBarrier();
  let isLive = id.x < atomicLoad(&arena[0]);
  var slot = 0u; var survivor = 0u; var dead = 0u; var expires = false;
  if (isLive) {
    slot = atomicLoad(&arena[aliveAt3D(id.x, frame.control.y)]);
    var p = load3D(slot); let previous = p.position; let oldAge = p.age;
    let dt = min(frame.time.x, max(0.0, p.lifetime - p.age));
    p.velocity = (p.velocity + frame.acceleration.xyz * dt) * exp(-frame.time.y * dt);
    p.position += p.velocity * dt; p.rotation += p.angular * dt; p.age += frame.time.x;
    p = morph3D(p);
    var collision = 0u;
    for (var index = 0u; index < frame.extra.x; index++) {
      let result = vfxCollide3D(colliders[index], previous, p.position, p.velocity, frame.time.z);
      p.position = result.position; p.velocity = result.velocity; collision |= result.flags;
      if ((result.flags & 2u) != 0u) { break; }
    }
    if ((collision & 1u) != 0u) { incrementDiagnostic3D(6u, 1u); if (frame.events.x == 2u) { appendEvent3D(p); } }
    expires = p.age >= p.lifetime || (collision & 2u) != 0u;
    if (frame.events.x == 3u && frame.events.y > 0u && ((p.identityBits >> 16u) & 255u) < frame.events.z) {
      let crossings = u32(max(0.0, floor(min(p.age, p.lifetime) / frame.timing.x) - floor(oldAge / frame.timing.x)));
      for (var event = 0u; event < min(crossings, 8u); event++) { var snapshot = p; snapshot.identityBits |= event << 24u; appendEvent3D(snapshot); }
      if (crossings > 8u) { incrementDiagnostic3D(8u, crossings - 8u); }
    }
    if (expires) {
      if (frame.events.x == 1u) { appendEvent3D(p); }
      p.lifetime = 0.0; dead = atomicAdd(&deadCount3D, 1u);
    } else { survivor = atomicAdd(&survivorCount3D, 1u); }
    store3D(slot, p);
  }
  workgroupBarrier();
  if (local == 0u) {
    let survivors = atomicLoad(&survivorCount3D); let deaths = atomicLoad(&deadCount3D);
    survivorBase3D = atomicAdd(&arena[1], survivors); deadBase3D = atomicAdd(&arena[2], deaths);
    incrementDiagnostic3D(5u, deaths);
  }
  workgroupBarrier();
  if (isLive) {
    if (expires) { atomicStore(&arena[freeAt3D(deadBase3D + dead)], slot); }
    else { atomicStore(&arena[aliveAt3D(survivorBase3D + survivor, 1u - frame.control.y)], slot); }
  }
}
@compute @workgroup_size(1) fn reserveEvents3D() {
  let wanted = min(atomicLoad(&arena[7]), frame.control.w) * frame.events.y;
  let count = min(wanted, atomicLoad(&arena[2]));
  atomicStore(&arena[11], count); atomicStore(&arena[12], atomicSub(&arena[2], count) - count);
  atomicStore(&arena[13], atomicAdd(&arena[1], count)); incrementDiagnostic3D(3u, wanted - count); incrementDiagnostic3D(4u, count);
  atomicStore(&arena[28], (count + 63u) / 64u); atomicStore(&arena[29], 1u); atomicStore(&arena[30], 1u);
}
@compute @workgroup_size(64) fn spawnEvents3D(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= atomicLoad(&arena[11])) { return; }
  let slot = atomicLoad(&arena[freeAt3D(atomicLoad(&arena[12]) + id.x)]);
  let parent = eventData[id.x / frame.events.y];
  var p = parent; let child = (id.x % frame.events.y) + (parent.identityBits >> 24u) * frame.events.y;
  p.seed = hash3D(parent.seed ^ ((child + 1u) * 0x9e3779b9u) ^ atomicLoad(&arena[10]));
  p.velocity = parent.velocity * frame.children.w + direction3D(p.seed) * frame.children.z;
  p.lifetime = frame.children.x; p.age = 0.0; p.size = vec2f(frame.children.y);
  if (frame.events.w == 0u) { p.color = frame.extra.y; }
  let generation = (state[at3D(slot, 15u)] + 1u) & 65535u;
  p.identityBits = generation | ((((parent.identityBits >> 16u) & 255u) + 1u) << 16u);
  store3D(slot, p); atomicStore(&arena[aliveAt3D(atomicLoad(&arena[13]) + id.x, 1u - frame.control.y)], slot);
}
@compute @workgroup_size(1) fn reserveHost3D() {
  var wanted = 0u;
  if (frame.control.z > 0u) { let last = commands[frame.control.z - 1u]; wanted = last.d.w + last.a.w; }
  let count = min(wanted, atomicLoad(&arena[2]));
  atomicStore(&arena[11], count); atomicStore(&arena[12], atomicSub(&arena[2], count) - count);
  atomicStore(&arena[13], atomicAdd(&arena[1], count)); incrementDiagnostic3D(3u, wanted - count); incrementDiagnostic3D(4u, count);
  atomicStore(&arena[28], (count + 63u) / 64u); atomicStore(&arena[29], 1u); atomicStore(&arena[30], 1u);
}
@compute @workgroup_size(64) fn spawnHost3D(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= atomicLoad(&arena[11])) { return; }
  var lo = 0u; var hi = frame.control.z;
  loop { if (lo + 1u >= hi) { break; } let mid = (lo + hi) / 2u; if (commands[mid].d.w <= id.x) { lo = mid; } else { hi = mid; } }
  let command = commands[lo]; let slot = atomicLoad(&arena[freeAt3D(atomicLoad(&arena[12]) + id.x)]);
  var p: Particle3D; p.seed = command.d.y + id.x - command.d.w;
  p.position = bitcast<vec3f>(command.a.xyz);
  let radius = bitcast<f32>(command.e.x); let spread = bitcast<f32>(command.e.y);
  p.position += direction3D(p.seed) * (radius * pow(random3D(p.seed ^ 0xc2b2ae35u), 1.0 / 3.0));
  p.velocity = bitcast<vec3f>(command.b.xyz) + direction3D(p.seed ^ 0x27d4eb2fu) * spread;
  p.lifetime = bitcast<f32>(command.b.w); p.age = 0.0; p.size = bitcast<vec2f>(command.c.xy);
  p.rotation = bitcast<f32>(command.c.z); p.angular = bitcast<f32>(command.c.w);
  p.color = command.d.x; p.emitter = command.d.z; p.identityBits = (state[at3D(slot, 15u)] + 1u) & 65535u;
  let shapeCount = u32(frame.timing.y);
  if (shapeCount > 0u) { let shape = shapes[p.seed % shapeCount]; p.position += bitcast<vec3f>(shape.source.xyz); p.color = shape.source.w; }
  p = morph3D(p);
  store3D(slot, p); atomicStore(&arena[aliveAt3D(atomicLoad(&arena[13]) + id.x, 1u - frame.control.y)], slot);
}
@compute @workgroup_size(1) fn finalize3D() {
  let count = atomicLoad(&arena[1]); atomicStore(&arena[0], count);
  atomicStore(&arena[16], frame.extra.w); atomicStore(&arena[17], count); atomicStore(&arena[18], 0u); atomicStore(&arena[19], 0u);
  atomicStore(&arena[20], 0u); atomicStore(&arena[24], (count + 63u) / 64u); atomicStore(&arena[25], 1u); atomicStore(&arena[26], 1u);
}

struct Particle {
  position: vec2<f32>, velocity: vec2<f32>, scale: vec2<f32>, age: f32, lifetime: f32,
  rotation: f32, rotationSpeed: f32, color: u32, seed: u32,
  stage: u32, generation: u32, depth: u32, alive: u32,
  distance: f32, parentSlot: u32, parentGeneration: u32, slot: u32,
}
struct Stage {
  positionMin: vec2<f32>, positionMax: vec2<f32>, velocityMin: vec2<f32>, velocityMax: vec2<f32>,
  scaleMin: vec2<f32>, scaleMax: vec2<f32>, acceleration: vec2<f32>, lifetimeMin: f32, lifetimeMax: f32,
  rotationMin: f32, rotationMax: f32, spinMin: f32, spinMax: f32,
  drag: f32, color: u32, eventStart: u32, eventCount: u32,
  restitution: f32, planeOffset: f32, planeNormal: vec2<f32>,
  collision: u32, radius: f32, curlStrength: f32, curlFrequency: f32,
  curlTimeScale: f32, unused0: u32, unused1: u32, unused2: u32,
}
struct Rule { kind: u32, stage: u32, count: u32, flags: u32, interval: f32, velocity: f32, attributes: u32, unused: u32 }
struct Program {
  stages: array<Stage, {{stages}}>, rules: array<Rule, {{rules}}>, defaults: array<u32, {{defaults}}>,
}
struct Event { parent: Particle, rule: u32, first: u32, count: u32, unused: u32 }
struct Emission { position: vec2<f32>, velocity: vec2<f32>, count: u32, stage: u32, seed: u32, first: u32 }
struct Frame { step: vec4<u32>, limits: vec4<u32>, time: vec4<f32>, uv: vec4<f32>, velocityBounds: vec4<f32>, scalarBounds: vec4<f32>, fieldParams: vec4<f32>, fieldModes: vec4<u32>, collisionBounds: vec4<f32>, collisionParams: vec4<f32>, shapeBounds: vec4<f32>, shapeParams: vec4<f32>, distanceBounds: vec4<f32>, distanceParams: vec4<f32>, surfaceMatrix: vec4<f32>, surfaceParams: vec4<f32>, contactParams: vec4<f32>, emissions: array<Emission, 256> }
@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(2) var<storage, read_write> arena: array<atomic<u32>>;
@group(0) @binding(3) var<storage, read_write> events: array<Event>;
@group(0) @binding(4) var<storage, read> program: Program;
@group(0) @binding(5) var<storage, read_write> instances: array<u32>;
@group(0) @binding(6) var<storage, read_write> attributes: array<u32>;
@group(0) @binding(7) var<storage, read_write> history: array<vec4<u32>>;
@group(0) @binding(8) var<storage, read_write> ribbons: array<u32>;
@group(1) @binding(0) var velocityField: texture_2d<f32>;
@group(1) @binding(1) var scalarField: texture_2d<f32>;
@group(1) @binding(2) var collisionField: texture_2d<f32>;
@group(1) @binding(3) var shapeField: texture_2d<f32>;
@group(1) @binding(4) var distanceField: texture_2d<f32>;
@group(1) @binding(5) var surfaceField: texture_2d<f32>;

fn fieldTexel(field: texture_2d<f32>, index: vec2<i32>, orientation: f32) -> vec4<f32> {
  let size = vec2<i32>(textureDimensions(field));
  var p = clamp(index, vec2<i32>(0), size - vec2<i32>(1));
  if (orientation < 0.0) { p.y = size.y - 1 - p.y; }
  return textureLoad(field, p, 0);
}
fn fieldSample(field: texture_2d<f32>, point: vec2<f32>, bounds: vec4<f32>, offset: vec2<f32>, orientation: f32) -> vec4<f32> {
  let uv = (point - bounds.xy) / bounds.zw;
  if (any(uv < vec2(0.0)) || any(uv > vec2(1.0))) { return vec4(0.0); }
  let p = uv * vec2<f32>(textureDimensions(field)) - offset;
  let index = vec2<i32>(floor(p)); let blend = fract(p);
  return mix(mix(fieldTexel(field, index, orientation), fieldTexel(field, index + vec2(1, 0), orientation), blend.x),
    mix(fieldTexel(field, index + vec2(0, 1), orientation), fieldTexel(field, index + vec2(1, 1), orientation), blend.x), blend.y);
}
fn solidAt(point: vec2<f32>) -> bool {
  let uv = (point - frame.collisionBounds.xy) / frame.collisionBounds.zw;
  if (any(uv < vec2(0.0)) || any(uv >= vec2(1.0))) { return false; }
  return fieldTexel(collisionField, vec2<i32>(floor(uv * vec2<f32>(textureDimensions(collisionField)))), frame.collisionParams.x).r > 0.5;
}
// Per-axis response against an occupancy raster: a blocked axis keeps its previous coordinate and reflects.
fn collideGrid(before: vec2<f32>, p: ptr<function, Particle>) -> bool {
  if (frame.collisionParams.z < 0.5 || !solidAt((*p).position)) { return false; }
  let blockedX = solidAt(vec2((*p).position.x, before.y));
  let blockedY = solidAt(vec2(before.x, (*p).position.y));
  let both = !blockedX && !blockedY;
  if (blockedX || both) { (*p).position.x = before.x; (*p).velocity.x *= -frame.collisionParams.y; }
  if (blockedY || both) { (*p).position.y = before.y; (*p).velocity.y *= -frame.collisionParams.y; }
  // Friction acts on the one free axis; a corner contact has no tangent.
  if (blockedX != blockedY) { if (blockedX) { (*p).velocity.y *= 1.0 - frame.contactParams.x; } else { (*p).velocity.x *= 1.0 - frame.contactParams.x; } }
  return true;
}
// A lower bound on the distance to any obstacle: inside the bounds the sampled field, outside it the
// larger of the gap to the bounds and the edge sample minus that gap (the field is 1-Lipschitz).
fn distanceAt(point: vec2<f32>) -> f32 {
  let b = frame.distanceBounds;
  let edge = clamp(point, b.xy, b.xy + b.zw);
  let value = fieldSample(distanceField, edge, b, vec2(0.5), frame.distanceParams.x).r;
  let gap = length(point - edge);
  return select(value, max(gap, value - gap), gap > 0.0);
}
// Sphere tracing from the previous to the integrated position; see GpuParticleFieldBindings.distance.
fn collideDistance(before: vec2<f32>, p: ptr<function, Particle>) -> bool {
  if (frame.distanceParams.w < 0.5) { return false; }
  let size = vec2<f32>(textureDimensions(distanceField));
  let h = min(frame.distanceBounds.z / size.x, frame.distanceBounds.w / size.y);
  let segment = (*p).position - before; let span = length(segment);
  let direction = select(vec2(0.0), segment / span, span > 0.0);
  var t = 0.0; var x = before; var depth = 0.0; var contact = false;
  for (var i = 0u; i < 64u; i++) {
    if (f32(i) >= frame.distanceParams.z) { break; }
    x = before + direction * t; depth = distanceAt(x) - frame.distanceParams.y;
    if (depth <= 0.0) { contact = true; break; }
    if (t >= span) { break; }
    t = min(t + max(depth, h * 0.25), span);
  }
  (*p).position = x;
  if (!contact) { return false; }
  var n = vec2(distanceAt(x + vec2(h, 0.0)) - distanceAt(x - vec2(h, 0.0)), distanceAt(x + vec2(0.0, h)) - distanceAt(x - vec2(0.0, h)));
  let norm = length(n);
  if (norm > 1e-9 * h) { n /= norm; } else if (span > 0.0) { n = -direction; } else { n = vec2(0.0, -1.0); }
  (*p).position = x - n * depth;
  let speed = dot((*p).velocity, n);
  if (speed >= 0.0) { return false; }
  (*p).velocity = ((*p).velocity - n * speed) * (1.0 - frame.contactParams.x) - n * (speed * frame.collisionParams.y);
  return true;
}
// Area-weighted triangle, then uniform barycentric coordinates; w is 0 for a surface without area.
fn surfaceTexel(index: u32) -> vec4<f32> { return textureLoad(surfaceField, vec2<i32>(i32(index % 4096u), i32(index / 4096u)), 0); }
fn sampleSurface(seed: u32) -> vec3<f32> {
  let count = u32(frame.surfaceParams.z);
  if (count == 0u) { return vec3(0.0); }
  let pick = random(seed, 200u) * frame.surfaceParams.w;
  var low = 0u; var high = count - 1u;
  for (var i = 0u; i < 17u; i++) {
    if (low >= high) { break; }
    let middle = (low + high) / 2u;
    if (surfaceTexel(middle * 2u + 1u).z <= pick) { low = middle + 1u; } else { high = middle; }
  }
  let a = surfaceTexel(low * 2u); let b = surfaceTexel(low * 2u + 1u);
  let root = sqrt(random(seed, 201u)); let u = 1.0 - root; let v = root * random(seed, 202u);
  let local = u * a.xy + v * a.zw + (1.0 - u - v) * b.xy;
  let m = frame.surfaceMatrix;
  return vec3(local.x * m.x + local.y * m.y + frame.surfaceParams.x, local.x * m.z + local.y * m.w + frame.surfaceParams.y, 1.0);
}
// Weighted rejection sampling; w is 0 when no attempt is accepted.
fn sampleShape(seed: u32) -> vec3<f32> {
  if (frame.shapeParams.z < 0.5) { return vec3(0.0); }
  let size = vec2<f32>(textureDimensions(shapeField));
  for (var attempt = 0u; attempt < 32u; attempt++) {
    let uv = vec2(random(seed, 32u + attempt * 3u), random(seed, 33u + attempt * 3u));
    let weight = fieldTexel(shapeField, vec2<i32>(min(floor(uv * size), size - 1.0)), frame.shapeParams.x).r;
    if (random(seed, 34u + attempt * 3u) < weight) { return vec3(frame.shapeBounds.xy + uv * frame.shapeBounds.zw, 1.0); }
  }
  return vec3(0.0);
}
fn sampleFields(p: ptr<function, Particle>, dt: f32) {
  if (frame.fieldModes.x != 0u) {
    var vxOffset = vec2(0.5); var vyOffset = vec2(0.5);
    if (frame.fieldModes.y != 0u) { vxOffset.x = 1.0; vyOffset.y = 1.0; }
    let vx = fieldSample(velocityField, (*p).position, frame.velocityBounds, vxOffset, frame.fieldParams.y).r;
    let vy = fieldSample(velocityField, (*p).position, frame.velocityBounds, vyOffset, frame.fieldParams.y).g;
    (*p).velocity = mix((*p).velocity, vec2(vx, vy), 1.0 - exp(-frame.fieldParams.x * dt));
  }
  if (frame.fieldModes.z != 0xffffffffu || frame.fieldModes.w != 0xffffffffu) {
    let value = fieldSample(scalarField, (*p).position, frame.scalarBounds, vec2(0.5), frame.fieldParams.z);
    if (frame.fieldModes.z != 0xffffffffu) { attributes[(*p).slot * {{attributeStride}}u + frame.fieldModes.z] = bitcast<u32>(value.r); }
    if (frame.fieldModes.w != 0xffffffffu) { attributes[(*p).slot * {{attributeStride}}u + frame.fieldModes.w] = bitcast<u32>(value.g); }
  }
}

{{strategy}}
// Matches the host CurlNoise module: analytic gradient of Hermite-smoothed value noise.
fn curlHash(x: f32, y: f32) -> f32 {
  var n = (bitcast<u32>(i32(x)) * 0x1f123bb5u) ^ (bitcast<u32>(i32(y)) * 0x5f356495u);
  n = (n ^ (n >> 16u)) * 0x7feb352du; n = (n ^ (n >> 15u)) * 0x846ca68bu; n = n ^ (n >> 16u);
  return f32(n >> 8u) / 16777216.0;
}
fn curlGradient(point: vec2<f32>) -> vec2<f32> {
  let i = floor(point); let f = point - i;
  let u = f * f * (3.0 - 2.0 * f);
  let a = curlHash(i.x, i.y); let b = curlHash(i.x + 1.0, i.y); let c = curlHash(i.x, i.y + 1.0); let d = curlHash(i.x + 1.0, i.y + 1.0);
  return vec2(((b - a) + ((d - c) - (b - a)) * u.y) * 6.0 * f.x * (1.0 - f.x), ((c + (d - c) * u.x) - (a + (b - a) * u.x)) * 6.0 * f.y * (1.0 - f.y));
}
fn aliveBase(bank: u32) -> u32 { return 40u + frame.step.x * (bank + 1u); }
fn healthy(p: Particle) -> bool {
  return all(abs(p.position) <= vec2(1e15)) && all(abs(p.velocity) <= vec2(1e15)) && all(abs(p.scale) <= vec2(1e15)) && abs(p.rotation) <= 1e15;
}
fn mixSeed(value: u32) -> u32 {
  var x = value; x = (x ^ (x >> 16u)) * 0x7feb352du; x = (x ^ (x >> 15u)) * 0x846ca68bu;
  return x ^ (x >> 16u);
}
fn random(seed: u32, channel: u32) -> f32 { return f32(mixSeed(seed ^ (channel * 0x9e3779b9u)) >> 8u) / 16777216.0; }
fn pack(p: Particle) { packAt(p, atomicAdd(&arena[1], 1u)); }
fn packAt(p: Particle, draw: u32) {
  atomicStore(&arena[aliveBase(1u - frame.step.y) + draw], p.slot);
  let base = draw * 10u;
  instances[base] = bitcast<u32>(p.position.x); instances[base + 1u] = bitcast<u32>(p.position.y);
  // A lingering particle (alive 4) keeps only its ribbon.
  let scale = select(p.scale, vec2(0.0), p.alive == 4u);
  instances[base + 2u] = bitcast<u32>(scale.x); instances[base + 3u] = bitcast<u32>(scale.y);
  instances[base + 4u] = bitcast<u32>(p.rotation); instances[base + 5u] = p.color;
  instances[base + 6u] = bitcast<u32>(frame.uv.x); instances[base + 7u] = bitcast<u32>(frame.uv.y);
  instances[base + 8u] = bitcast<u32>(frame.uv.z); instances[base + 9u] = bitcast<u32>(frame.uv.w);
  if ({{exportMotion}}) {
    let motion = frame.step.x * 10u + draw * 4u;
    instances[motion] = bitcast<u32>(p.velocity.x); instances[motion + 1u] = bitcast<u32>(p.velocity.y);
    instances[motion + 2u] = p.stage; instances[motion + 3u] = 0u;
  }
}
fn appendEvent(p: Particle, ruleIndex: u32) {
  let rule = program.rules[ruleIndex];
  if (p.depth >= frame.limits.y) { atomicAdd(&arena[15], 1u); return; }
  let index = atomicAdd(&arena[3], 1u);
  if (index >= frame.limits.x) { atomicAdd(&arena[11], 1u); return; }
  let first = atomicAdd(&arena[4], rule.count);
  events[index] = Event(p, ruleIndex, first, rule.count, 0u);
  for (var channel = 0u; channel < {{attributes}}u; channel++) {
    attributes[(frame.step.x + index) * {{attributeStride}}u + channel] = attributes[p.slot * {{attributeStride}}u + channel];
  }
}
fn emitRules(before: Particle, after: Particle, collided: bool, dying: bool) {
  let stage = program.stages[after.stage];
  for (var index = stage.eventStart; index < stage.eventStart + stage.eventCount; index++) {
    let rule = program.rules[index];
    var fire = false;
    switch (rule.kind) {
      case 0u: { fire = before.alive == 2u; }
      case 1u: { fire = dying; }
      case 2u: { fire = collided; }
      case 3u: { fire = before.age < before.lifetime * rule.interval && after.age >= after.lifetime * rule.interval; }
      case 4u, 5u: {
        let oldValue = select(before.age, before.distance, rule.kind == 5u);
        let newValue = select(after.age, after.distance, rule.kind == 5u);
        // Bound before float-to-integer conversion, including impractically tiny intervals.
        let crossings = u32(min(max(floor(newValue / rule.interval) - floor(oldValue / rule.interval), 0.0), f32(frame.limits.z + 1u)));
        let accepted = min(crossings, frame.limits.z);
        for (var crossing = 0u; crossing < accepted; crossing++) { appendEvent(after, index); }
        if (crossings > accepted) { atomicAdd(&arena[21], 1u); }
      }
      default: {}
    }
    if (fire) { appendEvent(after, index); }
  }
}
fn spawn(slot: u32, stageIndex: u32, origin: vec2<f32>, velocity: vec2<f32>, seed: u32, depth: u32, parentSlot: u32, parentGeneration: u32, eventIndex: u32, out: ptr<function, Particle>) -> bool {
  let oldGeneration = particleGeneration(slot);
  if (oldGeneration == 0xffffffffu) { atomicAdd(&arena[13], 1u); return false; }
  let stage = program.stages[stageIndex];
  var p: Particle;
  p.position = origin + mix(stage.positionMin, stage.positionMax, vec2(random(seed, 1u), random(seed, 2u)));
  p.velocity = velocity + mix(stage.velocityMin, stage.velocityMax, vec2(random(seed, 3u), random(seed, 4u)));
  p.scale = mix(stage.scaleMin, stage.scaleMax, vec2(random(seed, 5u), random(seed, 6u)));
  p.lifetime = mix(stage.lifetimeMin, stage.lifetimeMax, random(seed, 7u));
  p.rotation = mix(stage.rotationMin, stage.rotationMax, random(seed, 8u));
  p.rotationSpeed = mix(stage.spinMin, stage.spinMax, random(seed, 9u));
  p.color = stage.color; p.seed = seed; p.stage = stageIndex; p.generation = oldGeneration + 1u;
  p.depth = depth; p.alive = 2u; p.slot = slot; p.parentSlot = parentSlot; p.parentGeneration = parentGeneration;
  var inherited = 0u;
  if (eventIndex != 0xffffffffu) {
    let event = events[eventIndex]; let rule = program.rules[event.rule]; inherited = rule.attributes;
    if ((rule.flags & 1u) != 0u) { p.color = event.parent.color; }
    if ((rule.flags & 2u) != 0u) { p.scale *= event.parent.scale; }
  }
  for (var channel = 0u; channel < {{attributes}}u; channel++) {
    var value = program.defaults[stageIndex * {{attributeStride}}u + channel];
    if ((inherited & (1u << channel)) != 0u) { value = attributes[(frame.step.x + eventIndex) * {{attributeStride}}u + channel]; }
    attributes[slot * {{attributeStride}}u + channel] = value;
  }
  if (!healthy(p)) {
    p.position = vec2(0.0); p.velocity = vec2(0.0); p.scale = vec2(0.0); p.lifetime = 0.0; p.rotation = 0.0; p.rotationSpeed = 0.0; p.alive = 3u;
    atomicAdd(&arena[22], 1u);
  }
  if ({{trailPoints}}u > 0u) {
    let base = slot * {{trailStride}}u;
    history[base] = vec4(0u, 1u, bitcast<u32>(p.age), p.generation);
    history[base + 1u] = vec4(bitcast<u32>(p.position.x), bitcast<u32>(p.position.y), bitcast<u32>(p.age), p.generation);
  }
  storeParticle(slot, p);
  *out = p;
  return true;
}

@compute @workgroup_size(64)
fn initialize(@builtin(global_invocation_id) id: vec3<u32>) {
  let slot = id.x;
  if (slot < frame.step.x) { clearParticle(slot); atomicStore(&arena[40u + slot], slot); }
  if (slot == 0u) {
    for (var index = 0u; index < 40u; index++) { atomicStore(&arena[index], 0u); }
    atomicStore(&arena[2], frame.step.x); atomicStore(&arena[16], 6u);
  }
}
@compute @workgroup_size(1)
fn begin() {
  for (var index = 1u; index < 13u; index++) { if (index != 2u) { atomicStore(&arena[index], 0u); } }
  atomicStore(&arena[15], 0u); atomicStore(&arena[21], 0u); atomicStore(&arena[22], 0u); atomicStore(&arena[23], 0u);
  atomicStore(&arena[24], (atomicLoad(&arena[0]) + 63u) / 64u); atomicStore(&arena[25], 1u); atomicStore(&arena[26], 1u);
}
@compute @workgroup_size(64)
fn simulate(@builtin(global_invocation_id) id: vec3<u32>, @builtin(local_invocation_index) local: u32) {
  let inRange = id.x < atomicLoad(&arena[0]);
  var slot = 0u; var p: Particle; var dying = false; var ticket = 0u;
  if (inRange) {
    slot = atomicLoad(&arena[aliveBase(frame.step.y) + id.x]);
    let before = loadParticle(slot); p = before; let stage = program.stages[p.stage];
    let lingering = before.alive == 4u;
    let dt = min(frame.time.x, max(p.lifetime - p.age, 0.0));
    if (!lingering) {
      p.velocity = (p.velocity + stage.acceleration * dt) * exp(-stage.drag * dt);
      if (stage.curlStrength != 0.0) {
        let gradient = curlGradient(vec2(p.position.x * stage.curlFrequency + frame.time.y * stage.curlTimeScale, p.position.y * stage.curlFrequency));
        p.velocity += vec2(gradient.y, -gradient.x) * (stage.curlStrength * dt / 1.5);
      }
      sampleFields(&p, dt);
    }
    // A lingering particle ages past its lifetime by up to one ribbon length; dt is zero for it.
    let linger = select(0.0, {{trailInterval}} * f32({{trailPoints}}u + 1u), lingering);
    p.position += p.velocity * dt; p.rotation += p.rotationSpeed * dt; p.age = min(p.age + frame.time.x, p.lifetime + linger);
    p.distance += length(p.position - before.position); p.alive = select(1u, 4u, lingering);
    var collided = false;
    if (stage.collision != 0u && !lingering) {
      let penetration = dot(p.position, stage.planeNormal) - stage.planeOffset - stage.radius;
      if (penetration < 0.0) {
        p.position -= stage.planeNormal * penetration;
        let speed = dot(p.velocity, stage.planeNormal);
        if (speed < 0.0) { p.velocity -= stage.planeNormal * ((1.0 + stage.restitution) * speed); collided = true; }
      }
    }
    if (!lingering) {
      let contact = collideDistance(before.position, &p) || collideGrid(before.position, &p);
      collided = contact || collided;
      // A killing contact ends the particle this step, so its collision and death rules both fire.
      if (contact && frame.contactParams.y > 0.5) { p.age = max(p.age, p.lifetime); }
    }
    if ({{trailPoints}}u > 0u) {
      let base = slot * {{trailStride}}u; var state = history[base];
      if (p.age - bitcast<f32>(state.z) >= {{trailInterval}}) {
        state.x = (state.x + 1u) % max({{trailPoints}}u, 1u); state.y = min(state.y + 1u, {{trailPoints}}u); state.z = bitcast<u32>(p.age);
        history[base] = state;
        history[base + 1u + state.x] = vec4(bitcast<u32>(p.position.x), bitcast<u32>(p.position.y), bitcast<u32>(p.age), p.generation);
      }
    }
    let valid = healthy(p); dying = p.age >= p.lifetime + linger || !valid;
    if (valid && before.alive != 3u && !lingering) { emitRules(before, p, collided, dying); }
    if ({{trailDetach}} && dying && valid && !lingering && before.alive != 3u) {
      // The ribbon retracts into the stopped head as the history ring fills with it.
      p.alive = 4u; p.velocity = vec2(0.0); dying = false;
    }
    if (!valid) { atomicAdd(&arena[22], 1u); }
    if (dying) { p.alive = 0u; ticket = claimFree(); } else { ticket = claimDraw(false); }
  }
  reserveGroup(local, false);
  if (inRange) {
    if (dying) { atomicStore(&arena[40u + groupFreeBase + ticket], slot); } else { packAt(p, groupDrawBase + ticket); }
    storeIntegrated(slot, p);
  }
}
@compute @workgroup_size(1)
fn reserveEvents() {
  let free = atomicLoad(&arena[2]); let requested = atomicLoad(&arena[4]); let accepted = min(free, requested);
  atomicStore(&arena[5], accepted); atomicStore(&arena[7], free); atomicStore(&arena[2], free - accepted);
  atomicAdd(&arena[12], requested - accepted);
  atomicStore(&arena[28], (min(atomicLoad(&arena[3]), frame.limits.x) + 63u) / 64u); atomicStore(&arena[29], 1u); atomicStore(&arena[30], 1u);
}
@compute @workgroup_size(64)
fn spawnEvents(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= min(atomicLoad(&arena[3]), frame.limits.x)) { return; }
  let event = events[id.x]; let rule = program.rules[event.rule];
  for (var child = 0u; child < event.count; child++) {
    let ticket = event.first + child;
    if (ticket >= atomicLoad(&arena[5])) { break; }
    let slot = atomicLoad(&arena[40u + atomicLoad(&arena[7]) - 1u - ticket]);
    var p: Particle;
    if (spawn(slot, rule.stage, event.parent.position, event.parent.velocity * rule.velocity,
      // Parent state only, never the reservation order, so a replay assigns the same children the same seeds.
      mixSeed(event.parent.seed ^ bitcast<u32>(event.parent.age) ^ (event.rule * 8191u) ^ (child * 131071u)),
      event.parent.depth + 1u, event.parent.slot, event.parent.generation, id.x, &p)) {
      atomicAdd(&arena[9], 1u); pack(p);
    }
  }
}
@compute @workgroup_size(1)
fn reserveHost() {
  let free = atomicLoad(&arena[2]); let requested = frame.step.z; let accepted = min(free, requested);
  atomicStore(&arena[6], accepted); atomicStore(&arena[8], free); atomicStore(&arena[2], free - accepted);
  atomicAdd(&arena[12], requested - accepted);
}
@compute @workgroup_size(64)
fn spawnHost(@builtin(global_invocation_id) id: vec3<u32>, @builtin(local_invocation_index) local: u32) {
  let ticket = id.x; var p: Particle; var spawned = false; var draw = 0u;
  if (ticket < atomicLoad(&arena[6])) {
    // Commands are ordered by their first ticket, so the owner is the last one starting at or before it.
    var low = 0u; var high = frame.step.w;
    while (high - low > 1u) { let middle = (low + high) / 2u; if (frame.emissions[middle].first <= ticket) { low = middle; } else { high = middle; } }
    let command = frame.emissions[low];
    let slot = atomicLoad(&arena[40u + atomicLoad(&arena[8]) - 1u - ticket]);
    let seed = mixSeed(command.seed ^ (ticket - command.first));
    var origin = command.position; var uncovered = false;
    if ((command.stage & 0x80000000u) != 0u) { let sample = sampleShape(seed); origin += sample.xy; uncovered = sample.z == 0.0; }
    if ((command.stage & 0x40000000u) != 0u) { let sample = sampleSurface(seed); origin += sample.xy; uncovered = sample.z == 0.0; }
    spawned = spawn(slot, command.stage & 31u, origin, command.velocity, seed, 0u, 0xffffffffu, 0u, 0xffffffffu, &p);
    if (spawned && uncovered) {
      // Same treatment as an unhealthy spawn: invisible, no events, freed next step.
      p.scale = vec2(0.0); p.lifetime = 0.0; p.alive = 3u; storeParticle(slot, p);
      atomicAdd(&arena[23], 1u);
    }
  }
  if (spawned) { draw = claimDraw(true); }
  reserveGroup(local, true);
  if (spawned) { packAt(p, groupDrawBase + draw); }
}
@compute @workgroup_size(1)
fn finalize() {
  let count = atomicLoad(&arena[1]); atomicStore(&arena[0], count); atomicStore(&arena[17], count);
  atomicStore(&arena[24], (count + 63u) / 64u); atomicStore(&arena[25], 1u); atomicStore(&arena[26], 1u);
  atomicStore(&arena[32], count * {{trailPoints}}u * 6u); atomicStore(&arena[33], 1u);
}


@compute @workgroup_size(64)
fn trails(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= atomicLoad(&arena[0])) { return; }
  let slot = atomicLoad(&arena[aliveBase(1u - frame.step.y) + id.x]); let p = loadParticle(slot);
  let base = slot * {{trailStride}}u; let state = history[base];
  var start = p.position;
  let indices = array<u32, 6>(0u, 1u, 2u, 2u, 1u, 3u);
  for (var segment = 0u; segment < {{trailPoints}}u; segment++) {
    let record = history[base + 1u + (state.x + {{trailPoints}}u - segment) % max({{trailPoints}}u, 1u)];
    var end = vec2(bitcast<f32>(record.x), bitcast<f32>(record.y));
    if (segment >= state.y || record.w != p.generation) { end = start; }
    let delta = end - start; let distance = length(delta);
    let normal = vec2(-delta.y, delta.x) / max(distance, 0.000001);
    let width = {{trailWidth}} * p.scale.x * 0.5;
    for (var vertex = 0u; vertex < 6u; vertex++) {
      let corner = indices[vertex]; let tail = corner >= 2u;
      let fraction = f32(segment + select(0u, 1u, tail)) / f32(max(state.y, 1u));
      let position = select(start, end, tail) + normal * width * select(-1.0, 1.0, (corner & 1u) != 0u);
      let alpha = u32(f32(p.color >> 24u) * max(1.0 - fraction, 0.0));
      let output = (id.x * {{trailPoints}}u * 6u + segment * 6u + vertex) * 5u;
      ribbons[output] = bitcast<u32>(position.x); ribbons[output + 1u] = bitcast<u32>(position.y);
      ribbons[output + 2u] = bitcast<u32>(fraction); ribbons[output + 3u] = bitcast<u32>(f32(corner & 1u));
      ribbons[output + 4u] = (p.color & 0x00ffffffu) | (alpha << 24u);
    }
    start = end;
  }
}

// Fluid exchange: a separate entry point with its own bindings, run before simulate. Integer face and
// cell increments are the single source of truth for both the fluid and the particle side.
struct Exchange { bounds: vec4<f32>, body: vec4<f32>, modes: vec4<u32>, rates: vec4<f32> }
@group(2) @binding(0) var exchangeVelocity: texture_2d<f32>;
@group(2) @binding(1) var exchangeSolids: texture_2d<f32>;
@group(2) @binding(2) var<uniform> exchange: Exchange;
@group(2) @binding(3) var<storage, read_write> exchangeAccumulator: array<atomic<i32>>;
const EXCHANGE_SCALE = 16384.0;
const EXCHANGE_LIMIT = 268435456.0;
fn exchangeSolid(cell: vec2<i32>, size: vec2<i32>) -> bool {
  if (any(cell < vec2<i32>(0)) || any(cell >= size)) { return true; }
  return fieldTexel(exchangeSolids, cell, exchange.body.w).r > 0.5;
}
fn exchangeFaceOpen(face: vec2<i32>, axis: u32, size: vec2<i32>) -> bool {
  return !exchangeSolid(face, size) && !exchangeSolid(face + select(vec2<i32>(0, 1), vec2<i32>(1, 0), axis == 0u), size);
}
fn exchangeAxis(g: vec2<f32>, axis: u32, velocity: f32, dt: f32, area: f32) -> f32 {
  let size = vec2<i32>(textureDimensions(exchangeVelocity));
  let q = g - select(vec2(0.5, 1.0), vec2(1.0, 0.5), axis == 0u);
  let base = vec2<i32>(floor(q)); let t = fract(q);
  var weights = array<f32, 4>(0.0, 0.0, 0.0, 0.0);
  var total = 0.0; var sum = 0.0; var squares = 0.0;
  for (var k = 0u; k < 4u; k++) {
    let corner = vec2<i32>(i32(k & 1u), i32(k >> 1u));
    let face = base + corner;
    let w = select(t.x, 1.0 - t.x, corner.x == 0) * select(t.y, 1.0 - t.y, corner.y == 0);
    if (exchangeFaceOpen(face, axis, size)) {
      let value = fieldTexel(exchangeVelocity, face, exchange.body.w);
      weights[k] = w; total += w; sum += w * select(value.g, value.r, axis == 0u); squares += w * w;
    }
  }
  if (total < 1e-6) { return velocity; }
  let mass = exchange.body.x; let cell = exchange.body.y * area;
  let mu = mass * squares / (total * total) / cell;
  let beta = (1.0 - exp(-exchange.body.z * dt)) / (1.0 + mu);
  let change = -mass * beta * (sum / total - velocity) / cell;
  var net = 0;
  for (var k = 0u; k < 4u; k++) {
    if (weights[k] > 0.0) {
      let corner = vec2<i32>(i32(k & 1u), i32(k >> 1u));
      let at = base + corner;
      let increment = i32(round(clamp(change * weights[k] / total * EXCHANGE_SCALE, -EXCHANGE_LIMIT, EXCHANGE_LIMIT)));
      atomicAdd(&exchangeAccumulator[axis * u32(size.x * size.y) + u32(at.y * size.x + at.x)], increment);
      net += increment;
    }
  }
  return velocity - cell * f32(net) / (EXCHANGE_SCALE * mass);
}
// Returns the amount deposited into the accumulator.
fn exchangeScalar(g: vec2<f32>, amount: f32, plane: u32, area: f32) -> f32 {
  let size = vec2<i32>(textureDimensions(exchangeVelocity));
  let q = g - vec2(0.5); let base = vec2<i32>(floor(q)); let t = fract(q);
  var weights = array<f32, 4>(0.0, 0.0, 0.0, 0.0);
  var total = 0.0;
  for (var k = 0u; k < 4u; k++) {
    let corner = vec2<i32>(i32(k & 1u), i32(k >> 1u));
    if (!exchangeSolid(base + corner, size)) {
      let w = select(t.x, 1.0 - t.x, corner.x == 0) * select(t.y, 1.0 - t.y, corner.y == 0);
      weights[k] = w; total += w;
    }
  }
  if (total < 1e-6 || amount <= 0.0) { return 0.0; }
  var net = 0;
  for (var k = 0u; k < 4u; k++) {
    if (weights[k] > 0.0) {
      let at = base + vec2<i32>(i32(k & 1u), i32(k >> 1u));
      // Truncation keeps the released total at or below the carried amount.
      let increment = i32(clamp(amount * weights[k] / total / area * EXCHANGE_SCALE, 0.0, EXCHANGE_LIMIT));
      atomicAdd(&exchangeAccumulator[plane * u32(size.x * size.y) + u32(at.y * size.x + at.x)], increment);
      net += increment;
    }
  }
  return area * f32(net) / EXCHANGE_SCALE;
}
@compute @workgroup_size(64)
fn exchangeFluid(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= atomicLoad(&arena[0])) { return; }
  let slot = atomicLoad(&arena[aliveBase(frame.step.y) + id.x]);
  var p = loadParticle(slot);
  if ((p.alive != 1u && p.alive != 2u) || ((exchange.modes.x >> p.stage) & 1u) == 0u) { return; }
  let dt = min(frame.time.x, max(p.lifetime - p.age, 0.0));
  let uv = (p.position - exchange.bounds.xy) / exchange.bounds.zw;
  if (dt <= 0.0 || any(uv < vec2(0.0)) || any(uv >= vec2(1.0))) { return; }
  let size = vec2<f32>(textureDimensions(exchangeVelocity));
  let g = uv * size; let area = exchange.bounds.z * exchange.bounds.w / (size.x * size.y);
  p.velocity = vec2(exchangeAxis(g, 0u, p.velocity.x, dt, area), exchangeAxis(g, 1u, p.velocity.y, dt, area));
  storeParticle(slot, p);
  for (var plane = 0u; plane < 2u; plane++) {
    let channel = (exchange.modes.y >> (plane * 16u)) & 0xffffu;
    if (channel != 0xffffu) {
      let index = slot * {{attributeStride}}u + channel;
      let released = 1.0 - exp(-exchange.rates[plane] * dt);
      let carried = bitcast<f32>(attributes[index]);
      attributes[index] = bitcast<u32>(max(0.0, carried - exchangeScalar(g, carried * released, 2u + plane, area)));
    }
  }
}

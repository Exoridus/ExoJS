struct VisibilityViews {
  planes: array<vec4<f32>, 12>,
  panels: array<vec4<f32>, 12>,
};

struct VisibilityParameters {
  count: u32,
  orderStride: u32,
  indexCount: u32,
  viewMask: u32,
  radius: f32,
  cull: u32,
  localRecords: u32,
  panelCount: u32,
  population: array<vec4<f32>, 3>,
};

struct VisibilityInstance {
  r0: vec4<f32>,
  r1: vec4<f32>,
  r2: vec4<f32>,
  color: vec4<f32>,
  uvRect: vec4<f32>,
  materialMeta: vec4<f32>,
};

struct IndexedArguments {
  indexCount: u32,
  instanceCount: atomic<u32>,
  firstIndex: u32,
  baseVertex: i32,
  firstInstance: u32,
};

@group(0) @binding(0) var<uniform> views: VisibilityViews;
@group(0) @binding(1) var<uniform> parameters: VisibilityParameters;
@group(0) @binding(2) var<storage, read> instances: array<VisibilityInstance>;
@group(0) @binding(3) var<storage, read> membership: array<u32>;
@group(0) @binding(4) var<storage, read_write> visible: array<u32>;
@group(0) @binding(5) var<storage, read_write> arguments: array<IndexedArguments>;

fn maximumComponent(value: vec3<f32>) -> f32 {
  return max(max(abs(value.x), abs(value.y)), abs(value.z));
}

fn orientationColumn(value: vec3<f32>) -> vec3<f32> {
  let maximum = maximumComponent(value);
  if (maximum == 0.0) { return vec3<f32>(0.0); }
  return value / maximum;
}

// Each face is an independent proof of coverage. The guard accounts for
// world-to-clip cancellation, plane packing and projection roundoff.
fn behindPanel(origin: vec3<f32>, radius: f32, base: u32) -> bool {
  let guard = views.panels[base + 5u];
  let scale = maximumComponent(origin) + radius;
  let depth = views.panels[base];
  if (!(dot(depth.xyz, origin) + depth.w > radius + scale * guard.x + guard.y)) { return false; }
  let edgeRadius = radius + scale * guard.z + guard.w;
  for (var i = 1u; i < 5u; i++) {
    let edge = views.panels[base + i];
    if (!(dot(edge.xyz, origin) + edge.w > edgeRadius)) { return false; }
  }
  return true;
}

fn insideFrustum(instance: VisibilityInstance, view: u32) -> bool {
  if (parameters.cull == 0u) { return true; }
  let origin = vec3<f32>(instance.r0.w, instance.r1.w, instance.r2.w);
  let maximum = max(max(maximumComponent(instance.r0.xyz), maximumComponent(instance.r1.xyz)), maximumComponent(instance.r2.xyz));
  var norm = 0.0;
  if (maximum > 0.0) {
    let c0 = instance.r0.xyz / maximum;
    let c1 = instance.r1.xyz / maximum;
    let c2 = instance.r2.xyz / maximum;
    norm = sqrt(dot(c0, c0) + dot(c1, c1) + dot(c2, c2));
  }

  for (var index = 0u; index < 6u; index++) {
    let plane = views.planes[view * 6u + index];
    // A zero normal represents the absent far plane of an infinite projection.
    if (maximumComponent(plane.xyz) == 0.0) { continue; }
    let scale = max(max(maximumComponent(origin), abs(plane.w)), max(maximum, 1e-30));
    let center = origin / scale;
    let constant = plane.w / scale;
    let distance = dot(plane.xyz, center) + constant;
    // All normalized plane distances above are at most four. Clamp before the
    // final multiply so even very large finite transforms cannot overflow.
    let radius = min(parameters.radius * (maximum / scale), 4.0) * norm;
    // Plane packing and fused GPU arithmetic can round differently from the
    // double-precision CPU oracle. Include touching spheres conservatively.
    let tolerance = 2e-6 * max(1.0, dot(abs(plane.xyz), abs(center)) + abs(constant) + radius);
    if (distance < -radius - tolerance) { return false; }
  }

  if (view == 0u && parameters.panelCount != 0u && maximumComponent(origin) < 1e20 &&
      maximum < 1e15 && parameters.radius < 1e15) {
    let radius = parameters.radius * maximum * norm;
    if (behindPanel(origin, radius, 0u)) { return false; }
    if (parameters.panelCount == 2u && behindPanel(origin, radius, 6u)) { return false; }
  }
  return true;
}

@compute @workgroup_size(1)
fn resetArguments(@builtin(global_invocation_id) id: vec3<u32>) {
  let group = id.x;
  if ((parameters.viewMask & (1u << (group / 2u))) == 0u) { return; }
  arguments[group].indexCount = parameters.indexCount;
  atomicStore(&arguments[group].instanceCount, 0u);
  arguments[group].firstIndex = 0u;
  arguments[group].baseVertex = 0;
  // Separate order-buffer binding ranges keep firstInstance zero, including on
  // devices that do not enable the optional indirect-first-instance feature.
  arguments[group].firstInstance = 0u;
}

@compute @workgroup_size(64)
fn compactVisibility(@builtin(global_invocation_id) id: vec3<u32>) {
  let slot = id.x;
  let view = id.y;
  if (slot >= parameters.count || (parameters.viewMask & (1u << view)) == 0u) { return; }
  let live = (membership[slot / 4u] >> ((slot % 4u) * 8u)) & 255u;
  if (live == 0u) { return; }
  var instance = instances[slot];
  if (parameters.localRecords != 0u) {
    let population = mat3x3<f32>(parameters.population[0].xyz, parameters.population[1].xyz, parameters.population[2].xyz);
    let origin = population * vec3<f32>(instance.r0.w, instance.r1.w, instance.r2.w) + vec3<f32>(parameters.population[0].w, parameters.population[1].w, parameters.population[2].w);
    instance.r0 = vec4<f32>(population * instance.r0.xyz, origin.x);
    instance.r1 = vec4<f32>(population * instance.r1.xyz, origin.y);
    instance.r2 = vec4<f32>(population * instance.r2.xyz, origin.z);
  }
  if (view == 1u && (u32(instance.materialMeta.y + 0.5) & 32u) == 0u) { return; }
  if (!insideFrustum(instance, view)) { return; }
  let reflected = dot(orientationColumn(instance.r0.xyz), cross(orientationColumn(instance.r1.xyz), orientationColumn(instance.r2.xyz))) < 0.0;
  let group = view * 2u + select(0u, 1u, reflected);
  let offset = atomicAdd(&arguments[group].instanceCount, 1u);
  visible[group * parameters.orderStride + offset] = slot;
}

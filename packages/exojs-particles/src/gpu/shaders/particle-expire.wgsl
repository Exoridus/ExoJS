struct ExpiryUniforms {
    count: u32,
    _padding0: u32,
    _padding1: u32,
    _padding2: u32,
}

@group(0) @binding(0) var<uniform> expiry: ExpiryUniforms;
@group(0) @binding(1) var<storage, read> commands: array<vec2<u32>>;
@group(0) @binding(2) var<storage, read_write> rotations: array<vec4<f32>>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
    if (id.x >= expiry.count) { return; }
    let command = commands[id.x];
    rotations[command.x].w = select(-3.0, -1.0, command.y == 1u);
}

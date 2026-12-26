#include "exo/random"
fn exo_lattice(p: vec2f) -> f32 {
    return exo_random((bitcast<u32>(i32(p.x)) * 0x1f123bb5u) ^ (bitcast<u32>(i32(p.y)) * 0x5f356495u));
}

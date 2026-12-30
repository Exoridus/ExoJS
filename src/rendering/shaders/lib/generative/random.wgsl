#include "exo/hash"
fn exo_random(seed: u32) -> f32 { return f32(exo_hash(seed) >> 8u) / 16777216.0; }

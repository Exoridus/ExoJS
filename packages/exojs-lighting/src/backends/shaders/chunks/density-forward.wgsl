// A sprite fragment receives each light along the planar ray from its nearest emitting point.
fn mediumLight(world: vec2<f32>, toLight: vec2<f32>, reach: f32) -> vec3<f32> {
    if (reach <= 0.0) { return vec3<f32>(1.0); }
    return mediumTransmit(world + toLight, -toLight);
}

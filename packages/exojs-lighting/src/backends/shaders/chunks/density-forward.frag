// A sprite fragment receives each light along the planar ray from its nearest emitting point.
vec3 mediumLight(vec2 world, vec2 toLight, float reach) {
    if (reach <= 0.0) return vec3(1.0);
    return mediumTransmit(world + toLight, -toLight);
}

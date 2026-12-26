highp float exo_grainNoise(highp vec2 p) {
    highp vec2 i = floor(p);
    highp vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(exo_grainHash(i), exo_grainHash(i + vec2(1.0, 0.0)), f.x),
               mix(exo_grainHash(i + vec2(0.0, 1.0)), exo_grainHash(i + vec2(1.0)), f.x), f.y);
}

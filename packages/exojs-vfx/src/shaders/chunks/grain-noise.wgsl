fn ejs_grainNoise(p: vec2<f32>) -> f32 {
    let i = floor(p);
    var f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(ejs_grainHash(i), ejs_grainHash(i + vec2<f32>(1.0, 0.0)), f.x),
               mix(ejs_grainHash(i + vec2<f32>(0.0, 1.0)), ejs_grainHash(i + vec2<f32>(1.0)), f.x), f.y);
}

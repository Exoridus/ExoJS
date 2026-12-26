fn ejs_grainHash(position: vec2<f32>) -> f32 {
    var p = fract(position * vec2<f32>(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
}

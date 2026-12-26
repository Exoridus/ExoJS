highp vec2 ejs_noiseGradient(highp vec2 point) {
    highp vec2 i = floor(point);
    highp vec2 f = point - i;
    highp vec2 u = f * f * (3.0 - 2.0 * f);
    highp float a = ejs_lattice(i);
    highp float b = ejs_lattice(i + vec2(1.0, 0.0));
    highp float c = ejs_lattice(i + vec2(0.0, 1.0));
    highp float d = ejs_lattice(i + vec2(1.0));

    return vec2(((b - a) + ((d - c) - (b - a)) * u.y) * 6.0 * f.x * (1.0 - f.x),
                ((c + (d - c) * u.x) - (a + (b - a) * u.x)) * 6.0 * f.y * (1.0 - f.y));
}

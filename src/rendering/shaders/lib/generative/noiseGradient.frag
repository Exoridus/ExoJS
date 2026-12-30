#include "exo/lattice"
highp vec2 exo_noiseGradient(highp vec2 point) {
    highp vec2 i = floor(point);
    highp vec2 f = point - i;
    highp vec2 u = f * f * (3.0 - 2.0 * f);
    highp float a = exo_lattice(i);
    highp float b = exo_lattice(i + vec2(1.0, 0.0));
    highp float c = exo_lattice(i + vec2(0.0, 1.0));
    highp float d = exo_lattice(i + vec2(1.0));

    return vec2(((b - a) + ((d - c) - (b - a)) * u.y) * 6.0 * f.x * (1.0 - f.x),
                ((c + (d - c) * u.x) - (a + (b - a) * u.x)) * 6.0 * f.y * (1.0 - f.y));
}

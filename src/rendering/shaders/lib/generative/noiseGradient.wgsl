#include "exo/lattice"
fn exo_noiseGradient(point: vec2f) -> vec2f {
    let i = floor(point);
    let f = point - i;
    let u = f * f * (3.0 - 2.0 * f);
    let a = exo_lattice(i);
    let b = exo_lattice(i + vec2f(1.0, 0.0));
    let c = exo_lattice(i + vec2f(0.0, 1.0));
    let d = exo_lattice(i + vec2f(1.0));

    return vec2f(((b - a) + ((d - c) - (b - a)) * u.y) * 6.0 * f.x * (1.0 - f.x),
                 ((c + (d - c) * u.x) - (a + (b - a) * u.x)) * 6.0 * f.y * (1.0 - f.y));
}

#include "exo/random"
highp float exo_lattice(highp vec2 p) {
    return exo_random(uint(int(p.x)) * 0x1f123bb5u ^ uint(int(p.y)) * 0x5f356495u);
}

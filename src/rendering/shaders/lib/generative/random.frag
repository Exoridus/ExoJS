#include "exo/hash"
highp float exo_random(highp uint seed) { return float(exo_hash(seed) >> 8u) / 16777216.0; }

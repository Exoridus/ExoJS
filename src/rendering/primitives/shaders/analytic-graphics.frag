#version 300 es
precision highp float;

in vec2 v_position;
in vec4 v_color;
in vec4 v_tint;

layout(location = 0) out vec4 fragColor;

// Return the level-set value followed by its gradient in coverage coordinates.
vec3 shapeDistance(vec2 position) {
    float radius = length(position);
    return vec3(radius - 1.0, position / max(radius, 1e-12));
}

void main() {
    // Differentiate the cell's affine coordinate field before applying distance.
    vec2 pixelDx = dFdx(v_position);
    vec2 pixelDy = dFdy(v_position);
    vec3 field = shapeDistance(v_position);
    vec2 gradient = vec2(dot(field.yz, pixelDx), dot(field.yz, pixelDy));
    float coverage = clamp(0.5 - field.x / max(length(gradient), 1e-12), 0.0, 1.0);
    float alpha = v_color.a * v_tint.a * coverage;
    vec3 color = srgbToLinear(v_color.rgb) * srgbToLinear(v_tint.rgb);

    fragColor = vec4(color * alpha, alpha);
}

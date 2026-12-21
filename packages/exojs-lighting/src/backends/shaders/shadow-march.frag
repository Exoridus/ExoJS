#version 300 es
// highp throughout: the march walks world coordinates that can be thousands of
// units from the origin, and a 10-bit mantissa turns a step of one texel into
// no step at all out there.
precision highp float;
precision highp int;

// The occluder mask, covering the camera's view and a margin around it.
uniform sampler2D uTexture;
// One column per light: row 0 is (x, y, reach, 0), row 1 is (axisX, axisY, 0, 0).
uniform highp sampler2D uLights;

in vec2 vUv;
out vec4 fragColor;

const float PI = 3.14159265359;

vec2 clipAxis(float origin, float direction, float reach) {
    if (direction == 0.0) {
        return abs(origin) <= 1.0 ? vec2(0.0, reach) : vec2(reach, 0.0);
    }

    vec2 ends = (vec2(-1.0, 1.0) - origin) / direction;

    return vec2(min(ends.x, ends.y), max(ends.x, ends.y));
}

// The mask is filtered, so its 0.5 contour lies between texel centres rather than on texel edges.
bool maskBlocked(vec2 world) {
    vec2 clip = vec2(dot(uniforms.uToField.xy, world), dot(uniforms.uToField.zw, world)) + uniforms.uFieldOffset;
    vec2 uv = clip * 0.5 + 0.5;

    return all(greaterThanEqual(uv, vec2(0.0))) && all(lessThanEqual(uv, vec2(1.0))) && texture(uTexture, uv).a > 0.5;
}

void main() {
    // Marched bins have no partial blocker or corner, so one texel holds the depth.
    int bin = int(floor(vUv.x * uniforms.uBins));
    int row = int(floor(vUv.y * uniforms.uRows));

    vec4 light = texelFetch(uLights, ivec2(row, 0), 0);
    vec4 axis = texelFetch(uLights, ivec2(row, 1), 0);
    float reach = light.z;

    // A row past the last active light, and a light with no reach at all: both
    // read as "nothing blocks" rather than as a shadow over everything.
    if (reach <= 0.0) {
        fragColor = vec4(0.0, 0.0, 1.0, 1.0);

        return;
    }

    // Bin centres, where the CPU builder measures a bin an occluder covers
    // whole. The march cannot tell a partly covered bin, so its silhouettes
    // stay accurate to half a bin plus a step.
    float angle = -PI + (float(bin) + 0.5) * (2.0 * PI / uniforms.uBins);
    vec2 local = vec2(cos(angle), sin(angle));
    // The rows are built in the light's own frame, so the bin's direction has to
    // be turned back into the world by the light's axis.
    vec2 direction = vec2(axis.x * local.x - axis.y * local.y, axis.y * local.x + axis.x * local.y);
    vec2 origin = vec2(dot(uniforms.uToField.xy, light.xy), dot(uniforms.uToField.zw, light.xy)) + uniforms.uFieldOffset;
    vec2 ray = vec2(dot(uniforms.uToField.xy, direction), dot(uniforms.uToField.zw, direction));
    vec2 xRange = clipAxis(origin.x, ray.x, reach);
    vec2 yRange = clipAxis(origin.y, ray.y, reach);
    // Keep a candidate on each side of the clipped interval: rounding the
    // clip-space intersection must not skip a sample on the mask border.
    float first = max(1.0, floor(max(xRange.x, yRange.x) / uniforms.uStep));
    float last = min(xRange.y, yRange.y) + uniforms.uStep;
    float walked = reach;

    for (int taken = 0; taken < int(uniforms.uMaxSteps); taken++) {
        float distance = (first + float(taken)) * uniforms.uStep;

        if (distance >= reach || distance > last) {
            break;
        }

        // Project the world-space sample independently of the clip interval.
        // WebGL2 writes the render target bottom-up, so clip -1 is the first row.
        if (maskBlocked(light.xy + direction * distance)) {
            walked = distance;

            break;
        }
    }

    // The step only brackets the edge; bisecting the last step puts it within 1/16 of a texel, which keeps
    // neighbouring bins from snapping to different whole steps.
    if (walked < reach) {
        float open = max(walked - uniforms.uStep, 0.0);

        for (int split = 0; split < 4; split++) {
            float middle = 0.5 * (open + walked);

            if (maskBlocked(light.xy + direction * middle)) {
                walked = middle;
            } else {
                open = middle;
            }
        }
    }

    // The high part is an exact multiple of 1/2048 in half precision. The low
    // part uses the partial-bin channel, which the march otherwise leaves idle.
    float scaledDepth = (walked / reach) * 2048.0;
    float highDepth = floor(scaledDepth) / 2048.0;
    fragColor = vec4(fract(scaledDepth), 0.0, highDepth, highDepth);
}

#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D uTexture;
uniform sampler2D uRadiance;
uniform sampler2D uDiffuse;
in vec2 vUv;
out vec4 fragColor;

vec3 reconstructPosition(vec2 uv, float depth) {
  vec2 ndc = ((uv - uniforms.viewport.xy) / uniforms.viewport.zw) * 2.0 - 1.0;
  vec4 nearH = uniforms.inverseViewProjection * vec4(ndc, uniforms.eye.w, 1.0);
  vec4 farH = uniforms.inverseViewProjection * vec4(ndc, 0.5, 1.0);
  vec3 a = nearH.xyz / nearH.w;
  vec3 b = farH.xyz / farH.w;
  vec3 line = b - a;
  return a + line * ((depth - dot(a - uniforms.eye.xyz, uniforms.forward.xyz)) / dot(line, uniforms.forward.xyz));
}

vec2 projectPosition(vec3 position) {
  vec4 clip = uniforms.viewProjection * vec4(position, 1.0);
  return (clip.xy / clip.w * 0.5 + 0.5) * uniforms.viewport.zw + uniforms.viewport.xy;
}

bool inViewport(vec2 uv) {
  return all(greaterThanEqual(uv, uniforms.viewport.xy)) && all(lessThan(uv, uniforms.viewport.xy + uniforms.viewport.zw));
}

float clipEdge(float start, float end, float fraction) {
  return end < 0.0 ? min(fraction, max(start, 0.0) / max(start - end, 1e-8)) : fraction;
}

float clipRay(vec4 start, vec4 end) {
  float fraction = 1.0;
  fraction = clipEdge(start.w + start.x, end.w + end.x, fraction);
  fraction = clipEdge(start.w - start.x, end.w - end.x, fraction);
  fraction = clipEdge(start.w + start.y, end.w + end.y, fraction);
  fraction = clipEdge(start.w - start.y, end.w - end.y, fraction);
  fraction = clipEdge(start.w + start.z, end.w + end.z, fraction);
  return clipEdge(start.w - start.z, end.w - end.z, fraction) * 0.99999;
}

vec3 interpolateRay(vec3 start, vec3 end, vec2 reciprocalW, float fraction) {
  return mix(start * reciprocalW.x, end * reciprocalW.y, fraction) / mix(reciprocalW.x, reciprocalW.y, fraction);
}

void main() {
  vec2 dimensions = vec2(textureSize(uTexture, 0));
  vec2 receiverUv = (floor(vUv * dimensions) + 0.5) / dimensions;
  vec4 surface = textureLod(uTexture, receiverUv, 0.0);
  if (!inViewport(vUv) || surface.a <= 0.0 || dot(textureLod(uDiffuse, receiverUv, 0.0).rgb, vec3(1.0)) == 0.0) {
    fragColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }
  vec3 normal = normalize(surface.xyz);
  vec3 position = reconstructPosition(receiverUv, surface.a);
  vec3 tangent = normalize(cross(abs(normal.y) < 0.95 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0), normal));
  vec3 bitangent = cross(normal, tangent);
  int rays = int(uniforms.sampling.z);
  int maxSteps = int(uniforms.sampling.w);
  float radius = uniforms.sampling.x;
  float thickness = uniforms.sampling.y;
  float bias = max(0.002, thickness * 0.05);
  vec3 origin = position + normal * bias;
  vec4 originClip = uniforms.viewProjection * vec4(origin, 1.0);
  vec2 originUv = projectPosition(origin);
  vec3 radiance = vec3(0.0);
  float blocked = 0.0;
  for (int ray = 0; ray < 64; ray++) {
    if (ray >= rays) { break; }
    float r2 = (float(ray) + 0.5) / float(rays);
    float angle = float(ray) * 2.399963229728653;
    vec3 direction = tangent * (sqrt(r2) * cos(angle)) + bitangent * (sqrt(r2) * sin(angle)) + normal * sqrt(1.0 - r2);
    vec3 end = origin + direction * radius;
    vec4 endClip = uniforms.viewProjection * vec4(end, 1.0);
    float clipped = clipRay(originClip, endClip);
    if (clipped <= 0.0) { continue; }
    end = origin + direction * (radius * clipped);
    endClip = uniforms.viewProjection * vec4(end, 1.0);
    vec2 endUv = projectPosition(end);
    vec2 reciprocalW = 1.0 / vec2(originClip.w, endClip.w);
    vec2 pixelSpan = abs((endUv - originUv) * dimensions);
    int steps = max(1, min(maxSteps, int(ceil(max(pixelSpan.x, pixelSpan.y)))));
    float previousDistance = 0.0;
    for (int stepIndex = 0; stepIndex < 128; stepIndex++) {
      if (stepIndex >= steps) { break; }
      float fraction = (float(stepIndex) + 1.0) / float(steps);
      vec3 samplePosition = interpolateRay(origin, end, reciprocalW, fraction);
      float distanceOnRay = dot(samplePosition - origin, direction);
      float nextFraction = min((float(stepIndex) + 2.0) / float(steps), 1.0);
      float nextDistance = dot(interpolateRay(origin, end, reciprocalW, nextFraction) - origin, direction);
      vec2 projected = mix(originUv, endUv, fraction);
      vec2 uv = (floor(projected * dimensions) + 0.5) / dimensions;
      if (!inViewport(uv)) { break; }
      vec4 hit = textureLod(uTexture, uv, 0.0);
      if (hit.a > 0.0) {
        vec3 hitNormal = normalize(hit.xyz);
        float denominator = dot(direction, hitNormal);
        if (abs(denominator) > 1e-5) {
          // Intersect the sampled surface plane, then verify the projected surface.
          // Perpendicular thickness remains meaningful for grazing silhouettes.
          float planeDistance = dot(reconstructPosition(uv, hit.a) - origin, hitNormal) / denominator;
          if (planeDistance > bias && planeDistance >= previousDistance && planeDistance <= nextDistance && planeDistance <= radius) {
            vec3 candidate = origin + direction * planeDistance;
            vec2 candidateUv = (floor(projectPosition(candidate) * dimensions) + 0.5) / dimensions;
            if (inViewport(candidateUv)) {
              vec4 verified = textureLod(uTexture, candidateUv, 0.0);
              if (verified.a > 0.0) {
                vec3 verifiedNormal = normalize(verified.xyz);
                float residual = abs(dot(candidate - reconstructPosition(candidateUv, verified.a), verifiedNormal));
                if (dot(hitNormal, verifiedNormal) > 0.95 && residual <= thickness) {
                  blocked += 1.0;
                  if (dot(verifiedNormal, -direction) > 0.0) {
                    radiance += textureLod(uRadiance, candidateUv, 0.0).rgb;
                  }
                  break;
                }
              }
            }
          }
        }
      }
      previousDistance = distanceOnRay;
    }
  }
  // Cosine-weighted hemisphere rays average over every ray, including misses.
  fragColor = vec4(radiance / float(rays), 1.0 - blocked / float(rays));
}

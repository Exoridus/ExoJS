#version 300 es
precision highp float;
precision highp sampler2D;
precision highp int;
layout(std140) uniform LightingUniforms {
  mat4 inverseViewProjection;
  mat4 viewProjection;
  vec4 eye;
  vec4 forward;
  vec4 viewport;
  vec4 sampling;
  vec4 ambientSky;
  vec4 ambientGround;
  vec4 fog;
  vec4 lighting;
} light;
uniform sampler2D uSurface;
uniform sampler2D uDiffuse;
uniform sampler2D uIndirect;
uniform sampler2D uShaded;
out vec4 outColor;

vec3 reconstructPosition(vec2 uv, float depth) {
  vec2 ndc = ((uv - light.viewport.xy) / light.viewport.zw) * 2.0 - 1.0;
  vec4 nearH = light.inverseViewProjection * vec4(ndc, light.eye.w, 1.0);
  vec4 farH = light.inverseViewProjection * vec4(ndc, 0.5, 1.0);
  vec3 a = nearH.xyz / nearH.w;
  vec3 line = farH.xyz / farH.w - a;
  return a + line * ((depth - dot(a - light.eye.xyz, light.forward.xyz)) / dot(line, light.forward.xyz));
}

void main() {
  vec2 uv = gl_FragCoord.xy / vec2(textureSize(uSurface, 0));
  vec4 surface = textureLod(uSurface, uv, 0.0);
  if (surface.a <= 0.0 || any(lessThan(uv, light.viewport.xy)) || any(greaterThanEqual(uv, light.viewport.xy + light.viewport.zw))) {
    discard;
  }
  vec3 normal = normalize(surface.xyz);
  vec2 size = vec2(textureSize(uIndirect, 0));
  vec2 position = uv * size - 0.5;
  vec2 base = floor(position);
  vec2 fraction = fract(position);
  vec4 gathered = vec4(0.0);
  float total = 0.0;
  for (int y = 0; y < 2; y++) {
    for (int x = 0; x < 2; x++) {
      vec2 offset = vec2(float(x), float(y));
      vec2 sampleUv = (base + offset + 0.5) / size;
      if (any(lessThan(sampleUv, light.viewport.xy)) || any(greaterThanEqual(sampleUv, light.viewport.xy + light.viewport.zw))) { continue; }
      vec4 neighbour = textureLod(uSurface, sampleUv, 0.0);
      if (neighbour.a <= 0.0) { continue; }
      vec2 bilinear = mix(vec2(1.0) - fraction, fraction, offset);
      float normalWeight = pow(max(dot(normal, normalize(neighbour.xyz)), 0.0), 32.0);
      float depthWeight = exp(-abs(neighbour.a - surface.a) / max(light.sampling.y * 0.5, surface.a * 0.002));
      float weight = bilinear.x * bilinear.y * normalWeight * depthWeight;
      gathered += textureLod(uIndirect, sampleUv, 0.0) * weight;
      total += weight;
    }
  }
  gathered = total > 1e-6 ? gathered / total : vec4(0.0, 0.0, 0.0, 1.0);
  vec4 diffuse = textureLod(uDiffuse, uv, 0.0);
  vec3 ambient = diffuse.rgb * diffuse.a * mix(light.ambientGround.rgb, light.ambientSky.rgb, clamp(normal.y * 0.5 + 0.5, 0.0, 1.0));
  float distanceToEye = length(reconstructPosition(uv, surface.a) - light.eye.xyz);
  float fogAmount = clamp(clamp((distanceToEye - light.fog.x) / max(light.fog.y - light.fog.x, 0.001), 0.0, 1.0) * light.fog.z, 0.0, 0.92);
  vec3 correction = (diffuse.rgb * gathered.rgb * light.lighting.x - ambient * (1.0 - gathered.a) * light.lighting.y) * (1.0 - fogAmount);
  outColor = vec4(max(textureLod(uShaded, uv, 0.0).rgb + correction, vec3(0.0)), 1.0);
}

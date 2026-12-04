// Forward lighting for one sprite fragment: point, cone and segment lights. The engine prepends its
// sprite-material prologue, which declares `VertexOutput`, the group(0)
// projection, the group(1) base-texture slot table and `sampleBase()`.
//
// group(2) binding 0 is the engine's user-uniform buffer, which carries this
// material's `emissive`, `normalY` and `receiverElevation`. The light count and the ambient
// term travel in the light texture instead.
@group(2) @binding(1) var u_normalMap: texture_2d<f32>;
@group(2) @binding(2) var u_normalMapSampler: sampler;
@group(2) @binding(3) var u_lights: texture_2d<f32>;
@group(2) @binding(4) var u_lightsSampler: sampler;

@fragment
fn fragmentMain(input: VertexOutput) -> @location(0) vec4<f32> {
    let base = sampleBase(input.textureSlot, input.texcoord);

    // Rotate the tangent-space normal by the instance's local-to-world basis so
    // a spinning or mirrored sprite keeps its bumps facing the right way.
    // Green above the midpoint means "leans towards the top of the image" in
    // the canonical OpenGL convention, and the top of a sprite is local -y
    // here, so the tangent normal's y is negated on the way in. `normalY`
    // carries the source's own convention and is -1 for a DirectX map, which
    // undoes that negation. Without either, a normal map lights its vertical
    // detail from the wrong side while its horizontal detail stays correct,
    // which is what makes it hard to see.
    let encodedNormal = textureSample(u_normalMap, u_normalMapSampler, input.texcoord).xyz * 2.0 - 1.0;
    let tangentNormal = vec3<f32>(encodedNormal.x, -encodedNormal.y * uniforms.normalY, encodedNormal.z);
    let axisX = normalize(vec2<f32>(input.basis.x, input.basis.z));
    let axisY = normalize(vec2<f32>(input.basis.y, input.basis.w));
    let normal = normalize(vec3<f32>(axisX * tangentNormal.x + axisY * tangentNormal.y, tangentNormal.z));

    let count = i32(textureLoad(u_lights, vec2<i32>(0, 0), 0).x);
    var lit = textureLoad(u_lights, vec2<i32>(0, 1), 0).rgb;

    for (var index = 0; index < count; index = index + 1) {
        let light = textureLoad(u_lights, vec2<i32>(index + 1, 0), 0);
        let tint = textureLoad(u_lights, vec2<i32>(index + 1, 1), 0);
        let cone = textureLoad(u_lights, vec2<i32>(index + 1, 2), 0);
        var toLight = light.xy - input.worldPosition;
        var coneTerm = 1.0;

        // A line uses cone.z == -2 as a shape marker, cone.xy as its world
        // axis and cone.w as its half-length. Find the closest segment point;
        // the falloff radius and 3D normal direction both use that point.
        if (cone.z < -1.0) {
            let along = clamp(dot(input.worldPosition - light.xy, cone.xy), -cone.w, cone.w);
            toLight = light.xy + along * cone.xy - input.worldPosition;
        } else if ((cone.z != -1.0 || cone.w != -1.0) && dot(toLight, toLight) > 0.0) {
            // The cone includes its XY apex; only elevation sets incidence there.
            let fromLight = normalize(-toLight);
            let alignment = dot(fromLight, cone.xy);

            if (cone.z == cone.w) {
                coneTerm = step(cone.z, alignment);
            } else {
                coneTerm = smoothstep(cone.z, cone.w, alignment);
            }
        }

        let falloff = clamp(1.0 - length(toLight) / light.z, 0.0, 1.0);
        let offset = vec3<f32>(toLight, tint.w - uniforms.receiverElevation);
        let squaredLength = dot(offset, offset);
        let direction = offset * inverseSqrt(select(1.0, squaredLength, squaredLength > 0.0));

        lit = lit + tint.rgb * (max(dot(normal, direction), 0.0) * falloff * falloff * light.w * coneTerm);
    }

    // Emission is added to the light rather than to the colour, so it scales
    // the albedo the same way a light does and a transparent pixel stays
    // transparent instead of glowing through its own alpha.
    return vec4<f32>(base.rgb * (lit + uniforms.emissive), base.a) * input.color;
}

#version 300 es
precision highp float;
precision highp int;

#ifdef EXO_INDEXED
// Persistent rows store bounds and UVs in two texels. The texture slot
// occupies the otherwise unused fourth component of the translation row.
layout(location = 0) in uint a_slot;
uniform highp int u_samplePremultiplyMask;
uniform sampler2D u_slotAttributes;
#else
// Per-instance attributes (divisor = 1). Each Sprite contributes one entry
// to the per-instance buffer; gl_VertexID 0..3 selects which corner of the
// quad this invocation is computing.
layout(location = 0) in vec4 a_localBounds;     // left, top, right, bottom (local space)
layout(location = 3) in vec4 a_uvBounds;        // uMin, vMin, uMax, vMax (normalised, already flipY-swapped)
layout(location = 5) in uint a_textureSlot;
layout(location = 6) in uint a_nodeIndex;       // row into the shared transform buffer
#endif

uniform mat3 u_projection;
uniform mat3 u_group;
uniform vec4 u_viewport;                        // device-pixel viewport rect (x, y, width, height) for position snapping
uniform sampler2D u_transforms;                 // shared per-frame transform buffer (2 texels/row)
uniform sampler2D u_tintTexture;                // shared per-frame tint buffer (rgba8, 1 texel/row)

// #exo-include transform-texture

out vec2 v_texcoord;
out vec4 v_color;
flat out uint v_textureSlot;
#ifdef EXO_MATERIAL
out vec2 v_worldPosition;
flat out vec4 v_basis;
#endif

void main(void) {
#ifdef EXO_INDEXED
    int row = int(a_slot);
    vec4 a_localBounds = texelFetch(u_slotAttributes, exoTransformTexel(row, 0), 0);
    vec4 a_uvBounds = texelFetch(u_slotAttributes, exoTransformTexel(row, 1), 0);
#else
    int row = int(a_nodeIndex);
#endif
    vec4 m0 = texelFetch(u_transforms, exoTransformTexel(row, 0), 0);
    vec4 m1 = texelFetch(u_transforms, exoTransformTexel(row, 1), 0);
    vec4 m2 = texelFetch(u_tintTexture, exoTintTexel(row), 0);

    mat3 viewTransform = u_projection * u_group;
    // gl_VertexID 0..3: TL, TR, BL, BR (TRIANGLE_STRIP order)
    int vid = gl_VertexID;
    int cornerX = vid & 1;
    int cornerY = (vid >> 1) & 1;

    // Local-space corner: pick from the bounds rectangle.
    float localX = (cornerX == 0) ? a_localBounds.x : a_localBounds.z;
    float localY = (cornerY == 0) ? a_localBounds.y : a_localBounds.w;

    // Geometry boundary snap: round each local corner to the device grid so the
    // quad edges land on whole device pixels (m1.z == 2.0, axis-aligned only).
    // Derive the per-axis device scale from the composed pipeline: device
    // positions of the local origin and the two local unit axes give scaleX/
    // scaleY (device-per-local) and the cross-terms.
    if (m1.z == 2.0) {
        vec2 vp = u_viewport.zw;
        vec3 dO = viewTransform * vec3(m1.x, m1.y, 1.0);          // NOTE: origin uses row translation
        vec2 devO = u_viewport.xy + (dO.xy * 0.5 + 0.5) * vp;
        // The linear part maps local (1,0)->(m0.x,m0.z), (0,1)->(m0.y,m0.w).
        vec3 dX = viewTransform * vec3(m1.x + m0.x, m1.y + m0.z, 1.0);
        vec3 dY = viewTransform * vec3(m1.x + m0.y, m1.y + m0.w, 1.0);
        vec2 devX = u_viewport.xy + (dX.xy * 0.5 + 0.5) * vp;
        vec2 devY = u_viewport.xy + (dY.xy * 0.5 + 0.5) * vp;
        float scaleX = devX.x - devO.x;
        float scaleY = devY.y - devO.y;
        float crossXy = devX.y - devO.y;
        float crossYx = devY.x - devO.x;
        if (abs(crossXy) < 1e-3 && abs(crossYx) < 1e-3) { // axis-aligned
            localX = ejs_snapBoundary(localX, scaleX);
            localY = ejs_snapBoundary(localY, scaleY);
        }
    }

    // world = M * (localX, localY, 1)
    float worldX = (m0.x * localX) + (m0.y * localY) + m1.x;
    float worldY = (m0.z * localX) + (m0.w * localY) + m1.y;

    vec2 clip = (viewTransform * vec3(worldX, worldY, 1.0)).xy;

    // Render-only pixel snapping (m1.z: 0 = none, 1 = position, 2 = geometry —
    // both non-zero modes snap the origin). Snap the node ORIGIN's device-pixel
    // position and rigid-shift the whole primitive by the same delta. floor(x+0.5)
    // matches the CPU Math.round policy; GLSL round() is undefined at .5.
    // Grid alignment is independent of the y-axis convention because the staged
    // viewport rect is whole device pixels.
    if (m1.z != 0.0) {
        vec2 originClip = (viewTransform * vec3(m1.x, m1.y, 1.0)).xy;
        vec2 originDevice = u_viewport.xy + (originClip * 0.5 + 0.5) * u_viewport.zw;
        clip += (floor(originDevice + 0.5) - originDevice) * 2.0 / max(u_viewport.zw, vec2(1.0));
    }

    gl_Position = vec4(clip, 0.0, 1.0);

    // UV: pick from the bounds rectangle. The CPU pre-swaps Y bounds when
    // the texture is flipY, so the shader doesn't have to know.
    float u = (cornerX == 0) ? a_uvBounds.x : a_uvBounds.z;
    float v = (cornerY == 0) ? a_uvBounds.y : a_uvBounds.w;
    v_texcoord = vec2(u, v);

    // m2.rgb is the authored sRGB tint byte-for-byte (hardware-normalized, not
    // yet decoded); decode it to linear before it is premultiplied and
    // interpolated, so a non-white tint is a linear multiplicative colour
    // rather than an extra gamma step.
    highp vec3 linearTint = srgbToLinear(m2.rgb);
    v_color = vec4(linearTint * m2.a, m2.a);
#ifdef EXO_INDEXED
    uint slot = uint(m1.w);
    uint premultiplySample = (uint(u_samplePremultiplyMask) >> slot) & 1u;
    v_textureSlot = slot | (premultiplySample << 8u);
#else
    v_textureSlot = a_textureSlot;
#endif
#ifdef EXO_MATERIAL
    v_worldPosition = vec2(worldX, worldY);
    v_basis = m0;
#endif
}

import type { Mesh } from '#rendering/mesh/Mesh';
import { type DrawCommand, RenderEntryKind } from '#rendering/plan/renderCommand';
import { BufferUsage } from '#rendering/types';

import { uploadBufferRange, uploadBufferStore, type WebGl2RenderBuffer, type WebGl2RenderBufferRuntime } from './WebGl2RenderBuffer';
import type { WebGl2VertexArrayObject, WebGl2VertexArrayObjectRuntime } from './WebGl2VertexArrayObject';

/** Native buffer uploads, including stream orphaning before reuse. @internal */
export const createMeshBufferRuntime = (
  gl: WebGL2RenderingContext,
  buffers: Map<WebGl2RenderBuffer, { handle: WebGLBuffer; dataByteLength: number }>,
): WebGl2RenderBufferRuntime => {
  const handle = gl.createBuffer();

  if (handle === null) {
    throw new Error('Could not create render buffer.');
  }

  return {
    bind: (buffer: WebGl2RenderBuffer): void => {
      gl.bindBuffer(buffer.type, handle);
    },
    upload: (buffer: WebGl2RenderBuffer, offset: number): void => {
      const state = buffers.get(buffer);
      gl.bindBuffer(buffer.type, handle);

      // A stream buffer is fully rewritten before every draw. Re-specifying the
      // store (orphaning) instead of overwriting it in place lets the draw that
      // still reads the previous contents keep them: an in-place bufferSubData
      // needs an implicit sync with pending draws, which Firefox's native-GL
      // WebGL path does not honor, so earlier draws of the same flush render
      // the later draw's geometry.
      if (buffer.usage !== BufferUsage.StreamDraw && state && state.dataByteLength >= buffer.uploadByteLength) {
        uploadBufferRange(gl, buffer, offset);
      } else {
        uploadBufferStore(gl, buffer);

        // Stream buffers take this branch on every draw, so reuse the entry
        // rather than allocating one per upload.
        if (state) {
          state.dataByteLength = buffer.uploadByteLength;
        } else {
          buffers.set(buffer, { handle, dataByteLength: buffer.uploadByteLength });
        }
      }
    },
    destroy: (buffer: WebGl2RenderBuffer): void => {
      gl.deleteBuffer(handle);
      buffers.delete(buffer);
      buffer.disconnect();
    },
  };
};

/** One native VAO runtime, preserving integer attributes and divisors. @internal */
export const createMeshVaoRuntime = (gl: WebGL2RenderingContext, vaoHandle: WebGLVertexArrayObject): WebGl2VertexArrayObjectRuntime => {
  let appliedVersion = -1;

  return {
    bind: (vao: WebGl2VertexArrayObject): void => {
      gl.bindVertexArray(vaoHandle);

      if (appliedVersion !== vao.version) {
        let lastBuffer: WebGl2RenderBuffer | null = null;

        for (const attribute of vao.attributes) {
          if (lastBuffer !== attribute.buffer) {
            attribute.buffer.bind();
            lastBuffer = attribute.buffer;
          }

          if (attribute.integer) {
            gl.vertexAttribIPointer(attribute.location, attribute.size, attribute.type, attribute.stride, attribute.start);
          } else {
            gl.vertexAttribPointer(
              attribute.location,
              attribute.size,
              attribute.type,
              attribute.normalized,
              attribute.stride,
              attribute.start,
            );
          }

          gl.enableVertexAttribArray(attribute.location);
          gl.vertexAttribDivisor(attribute.location, attribute.divisor);
        }

        if (vao.indexBuffer) {
          vao.indexBuffer.bind();
        }

        appliedVersion = vao.version;
      }
    },
    unbind: (): void => {
      gl.bindVertexArray(null);
    },
    draw: (vao: WebGl2VertexArrayObject, size: number, start: number, type: number): void => {
      if (vao.indexBuffer) {
        gl.drawElements(type, size, vao.indexType, start);
      } else {
        gl.drawArrays(type, start, size);
      }
    },
    drawInstanced: (vao: WebGl2VertexArrayObject, count: number, start: number, instanceCount: number, type: number): void => {
      if (vao.indexBuffer) {
        gl.drawElementsInstanced(type, count, vao.indexType, start, instanceCount);
      } else {
        gl.drawArraysInstanced(type, start, count, instanceCount);
      }
    },
    destroy: (vao: WebGl2VertexArrayObject): void => {
      gl.deleteVertexArray(vaoHandle);
      vao.disconnect();
    },
  };
};

/** Transform-slot input for direct, non-plan mesh draws. @internal */
export const createMeshDrawCommand = (mesh: Mesh, nodeIndex: number): DrawCommand => ({
  kind: RenderEntryKind.Draw,
  drawable: mesh,
  nodeIndex,
  seq: 0,
  zIndex: mesh.zIndex,
  material: {
    rendererId: 0,
    blendMode: mesh.blendMode,
    textureId: -1,
    shaderId: -1,
    pipelineKey: 0,
    bindKey: 0,
    ownMaterial: false,
  },
  minX: 0,
  minY: 0,
  maxX: 0,
  maxY: 0,
  groupIndex: 0,
  boundsStale: false,
});

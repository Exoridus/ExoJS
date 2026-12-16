export type RequestedRendering = 'auto' | 'webgl2' | 'webgpu';

/** Host configuration narrows application policy; Application still validates actual API/adapter support. */
export const resolveRenderingRequirement = (requested: RequestedRendering, configured: RequestedRendering): RequestedRendering => {
  if (configured !== 'auto' && requested !== 'auto' && configured !== requested) {
    throw new Error(`The application requires ${configured}; the requested ${requested} backend is incompatible.`);
  }

  return configured === 'auto' ? requested : configured;
};

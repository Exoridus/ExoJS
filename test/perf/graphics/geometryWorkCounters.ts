import { Geometry } from '#rendering/geometry/Geometry';
import type { Graphics } from '#rendering/primitives/Graphics';

export interface GraphicsGeometryWorkCounts {
  readonly graphicsVariantAllocations: number | null;
  readonly adaptiveVariantAllocations: number | null;
  readonly geometryInvalidations: number;
  readonly analyticEncodedGeometryUpdates: number | null;
}

interface VariantPrototype {
  _createVariant?: (this: unknown, scale: number, data: unknown) => unknown;
}

interface AnalyticLease {
  readonly geometry: Geometry;
  readonly constructor: { readonly prototype: AnalyticPrototype };
}

interface AnalyticPrototype {
  update?: (this: AnalyticLease, a: number, b: number, c: number, d: number) => boolean;
}

interface SourceMesh {
  readonly constructor: { readonly prototype: VariantPrototype };
  readonly _analytic?: AnalyticLease | null;
}

/** Probe native hooks without importing a class absent from older comparison checkouts. */
export const observeGraphicsGeometryWork = (source: Graphics) => {
  const first = source.children[0] as unknown as SourceMesh | undefined;
  const variantPrototype = first?.constructor.prototype;
  const createVariant = variantPrototype?._createVariant;
  const analyticPrototype = first?._analytic?.constructor.prototype;
  const updateAnalytic = analyticPrototype?.update;
  const invalidate = Geometry.prototype.invalidate;
  let graphicsVariantAllocations = 0;
  let adaptiveVariantAllocations = 0;
  let geometryInvalidations = 0;
  let analyticEncodedGeometryUpdates = 0;

  if (variantPrototype !== undefined && typeof createVariant === 'function') {
    variantPrototype._createVariant = function (scale, data) {
      graphicsVariantAllocations++;

      if (scale > 0) {
        adaptiveVariantAllocations++;
      }

      return createVariant.call(this, scale, data);
    };
  }

  if (analyticPrototype !== undefined && typeof updateAnalytic === 'function') {
    analyticPrototype.update = function (a, b, c, d) {
      const version = this.geometry.version;
      const eligible = updateAnalytic.call(this, a, b, c, d);

      if (this.geometry.version !== version) {
        analyticEncodedGeometryUpdates++;
      }

      return eligible;
    };
  }

  Geometry.prototype.invalidate = function (this: Geometry) {
    geometryInvalidations++;

    return invalidate.call(this);
  } as Geometry['invalidate'];

  return {
    read: (): GraphicsGeometryWorkCounts => ({
      graphicsVariantAllocations: typeof createVariant === 'function' ? graphicsVariantAllocations : null,
      adaptiveVariantAllocations: typeof createVariant === 'function' ? adaptiveVariantAllocations : null,
      geometryInvalidations,
      analyticEncodedGeometryUpdates: typeof updateAnalytic === 'function' ? analyticEncodedGeometryUpdates : null,
    }),
    restore: () => {
      if (variantPrototype !== undefined && typeof createVariant === 'function') {
        variantPrototype._createVariant = createVariant;
      }

      if (analyticPrototype !== undefined && typeof updateAnalytic === 'function') {
        analyticPrototype.update = updateAnalytic;
      }

      Geometry.prototype.invalidate = invalidate;
    },
  };
};

export const graphicsGeometryWorkDelta = (
  current: GraphicsGeometryWorkCounts,
  previous: GraphicsGeometryWorkCounts,
): GraphicsGeometryWorkCounts => ({
  graphicsVariantAllocations:
    current.graphicsVariantAllocations === null || previous.graphicsVariantAllocations === null
      ? null
      : current.graphicsVariantAllocations - previous.graphicsVariantAllocations,
  adaptiveVariantAllocations:
    current.adaptiveVariantAllocations === null || previous.adaptiveVariantAllocations === null
      ? null
      : current.adaptiveVariantAllocations - previous.adaptiveVariantAllocations,
  geometryInvalidations: current.geometryInvalidations - previous.geometryInvalidations,
  analyticEncodedGeometryUpdates:
    current.analyticEncodedGeometryUpdates === null || previous.analyticEncodedGeometryUpdates === null
      ? null
      : current.analyticEncodedGeometryUpdates - previous.analyticEncodedGeometryUpdates,
});

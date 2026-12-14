import type { EffectLayerDefinition, EffectTimelineEntry } from './EffectDefinition';

/** Canonical composition authoring; VisualEffect copies and validates these entries. */
export class EffectTimeline<K extends string = string, L = EffectLayerDefinition, P = { readonly x: number; readonly y: number }> {
  private readonly _entries: Array<Omit<EffectTimelineEntry<K>, 'layer' | 'position'> & { readonly layer: L; readonly position?: P }> = [];

  public constructor(
    entries: ReadonlyArray<Omit<EffectTimelineEntry<K>, 'layer' | 'position'> & { readonly layer: L; readonly position?: P }> = [],
  ) {
    this._entries.push(...entries);
  }

  public at(at: number, layer: L, options: Omit<EffectTimelineEntry<K>, 'at' | 'layer' | 'position'> & { readonly position?: P }): this {
    this._entries.push({ ...options, at, layer });

    return this;
  }

  /** A snapshot; mutating it cannot register another layer in this timeline. */
  public get entries(): ReadonlyArray<Omit<EffectTimelineEntry<K>, 'layer' | 'position'> & { readonly layer: L; readonly position?: P }> {
    return [...this._entries];
  }
}

import type { EffectLayerDefinition, EffectTimelineEntry } from './EffectDefinition';

/** Canonical composition authoring; VisualEffect copies and validates these entries. */
export class EffectTimeline<K extends string = string> {
  private readonly _entries: Array<EffectTimelineEntry<K>> = [];

  public constructor(entries: ReadonlyArray<EffectTimelineEntry<K>> = []) {
    this._entries.push(...entries);
  }

  public at(at: number, layer: EffectLayerDefinition, options: Omit<EffectTimelineEntry<K>, 'at' | 'layer'>): this {
    this._entries.push({ ...options, at, layer });

    return this;
  }

  /** A snapshot; mutating it cannot register another layer in this timeline. */
  public get entries(): ReadonlyArray<EffectTimelineEntry<K>> {
    return [...this._entries];
  }
}

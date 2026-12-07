import { syncProperty } from '#core/bindProperty';
import { synchronizeNode } from '#core/nodeDemand';
import { jsxConstruct } from '#jsx/jsxConstruct';
import type { JsxAdapterProps } from '#jsx/types';
import { Text } from '#rendering/text/Text';
import type { TextStyleOptions } from '#rendering/text/TextStyle';

import { sameTextStyleInputs, snapshotTextStyleInputs } from './textStyleInputs';
import { assertSkinSetTextEffects, themeSkinSet, type UITheme } from './theme';
import { Widget } from './Widget';

/**
 * Text label widget. Wraps a {@link Text} node and keeps the widget's layout
 * size in sync with the measured text, so it anchors and stacks correctly.
 *
 * The label takes its text style from the `label` role of its inherited theme;
 * the constructor style and {@link Label.setTextStyle} override parts of it for
 * this label only.
 */
export class Label extends Widget {
  private readonly _text: Text;
  private _textStyle: Readonly<TextStyleOptions> | null;
  private _appliedText: TextStyleOptions;

  /** Constructs a label from JSX: `<Label text="Paused" style={{ fontSize: 32 }} />`. */
  public static [jsxConstruct](
    this: new (text?: string, style?: TextStyleOptions) => Label,
    props: JsxAdapterProps<{ readonly text?: string; readonly style?: TextStyleOptions }>,
  ): Label {
    return new this(props.text, props.style);
  }

  public constructor(text = '', style: TextStyleOptions = {}) {
    super();

    this._textStyle = Object.keys(style).length > 0 ? Object.freeze({ ...style }) : null;
    this._appliedText = snapshotTextStyleInputs(this._skin('label').text, this._textStyle);
    this._text = new Text(text, this._appliedText);
    this._text._onLayout = this._syncSize;
    this.addChild(this._text);
    this._text.syncDirty();
  }

  public get text(): string {
    syncProperty(this, 'text');

    return this._text.text;
  }

  public set text(value: string) {
    if (this._text.text !== value) {
      this._text.text = value;
      this._invalidateLayout();
    }
  }

  /** The underlying {@link Text} node, for advanced styling. */
  public get textNode(): Text {
    synchronizeNode(this, true);

    return this._text;
  }

  /** The text-style overrides this label carries, or `null` when it takes the skin's. */
  public get textStyleOverrides(): Readonly<TextStyleOptions> | null {
    return this._textStyle;
  }

  /**
   * Override text style on top of the skin's; `null` returns to it. The label
   * is re-measured, so its layout size follows the new style. An outline or
   * shadow the text node cannot draw throws a text effect error and keeps
   * the previous overrides.
   */
  public setTextStyle(style: TextStyleOptions | null): this {
    const next = style === null ? null : Object.freeze({ ...this._textStyle, ...style });
    assertSkinSetTextEffects(themeSkinSet(this.theme, 'label'), next, this._text);

    this._textStyle = next;
    this._invalidateLayout();

    return this;
  }

  protected override _validateTheme(theme: UITheme): void {
    assertSkinSetTextEffects(themeSkinSet(theme, 'label'), this._textStyle, this._text);
  }

  protected override _relayout(): void {
    this._applyTextStyle();
    this._text.syncDirty();
    super._relayout();
  }

  /**
   * Push the skin's text style into the text node and resize to the new
   * measurement. An equal effective style needs neither a new TextStyle nor
   * another measurement, even when a skin descriptor was replaced.
   */
  private _applyTextStyle(): void {
    const skinText = this._skin('label').text;

    if (sameTextStyleInputs(this._appliedText, skinText, this._textStyle)) {
      return;
    }

    this._appliedText = snapshotTextStyleInputs(skinText, this._textStyle);
    this._text.style = this._appliedText;
  }

  private readonly _syncSize = (): void => {
    const bounds = this._text.textBounds;

    this.setSize(bounds.width, bounds.height);
  };
}

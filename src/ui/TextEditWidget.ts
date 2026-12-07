import type { Application } from '#core/Application';
import { assertPropertyWritable, bindingGeneration, isBindingCommit, syncProperty } from '#core/bindProperty';
import { synchronizeNode } from '#core/nodeDemand';
import { Signal } from '#core/Signal';
import type { Stage } from '#core/Stage';
import type { Seconds } from '#core/units';
import type { TextEditKeyCapture } from '#input/InputSystem';
import type { InteractionEvent } from '#input/InteractionEvent';
import type { KeyEvent } from '#input/KeyEvent';
import type { Pointer } from '#input/Pointer';
import { registerPointerDragTermination } from '#input/pointerDragTermination';
import { Keyboard } from '#input/types';
import { Rectangle } from '#math/Rectangle';
import { Vector } from '#math/Vector';
import type { CompositionState, PlatformTextInput, PlatformTextInputHints, TextEditIntent } from '#platform/PlatformTextInput';
import { Graphics } from '#rendering/primitives/Graphics';
import { caretRectOnLine, glyphAtPointOnLine, lineAtPoint } from '#rendering/text/caret';
import { Text } from '#rendering/text/Text';
import type { TextStyleOptions } from '#rendering/text/TextStyle';
import type { TextLayoutResult } from '#rendering/text/types';

import { recordControlAssignment, requestControlInput } from './controlInput';
import { glyphCount, glyphOffsetAtIndex, graphemeOffsets, TextEditingModel } from './TextEditingModel';
import { canAcceptTextInput, synchronizeTextInput } from './textInputDemand';
import { sameTextStyleInputs, snapshotTextStyleInputs } from './textStyleInputs';
import type { UIWidgetState } from './theme';
import { assertSkinSetTextEffects, resolveUISkin, themeSkinSet, type UITheme } from './theme';
import { Widget } from './Widget';
import { WidgetBackground } from './WidgetBackground';

/** Options for the shared text-editing widget base. */
export interface TextEditWidgetOptions {
  /** Visible width in pixels. Default `200`. */
  width?: number;
  /** Visible height in pixels. Default `36`. */
  height?: number;
  /** Initial value. Default `''`. */
  value?: string;
  /** Whether newlines are accepted. Default `false`. */
  multiline?: boolean;
  /** When set, the field renders and takes focus but rejects every edit. Default `false`. */
  readOnly?: boolean;
  /** Text style overrides on top of the surface skin's. */
  textStyle?: TextStyleOptions;
}

/** Seconds one caret blink phase lasts. */
const BLINK_PHASE_SECONDS = 0.5;

/** Maximum milliseconds between two presses that still count as a double-click. */
const DOUBLE_CLICK_MS = 350;

/**
 * Modifier keys a field tracks while it holds focus. Both sides of each pair
 * are tracked separately, so releasing one while the other is still held does
 * not report the modifier as released.
 */
const modifierChannels = new Set<number>([
  Keyboard.ShiftLeft,
  Keyboard.ShiftRight,
  Keyboard.ControlLeft,
  Keyboard.ControlRight,
  Keyboard.MetaLeft,
  Keyboard.MetaRight,
]);

const editingChannels = new Set<number>([
  Keyboard.Left,
  Keyboard.Right,
  Keyboard.Up,
  Keyboard.Down,
  Keyboard.PageUp,
  Keyboard.PageDown,
  Keyboard.Home,
  Keyboard.End,
  Keyboard.Backspace,
  Keyboard.Delete,
]);

/**
 * Base class of the text-editing widgets ({@link TextInput},
 * {@link TextArea}): the editing model, the platform text-input transport,
 * caret blink, selection and caret painting, placeholder rendering,
 * scroll-to-caret, and the keyboard/pointer editing gestures.
 *
 * The platform transport is created lazily on first focus and may be `null`
 * - the field then renders and takes focus but rejects edits. Key handling
 * consumes every editing key with `preventDefault`, so focus navigation
 * never also reacts while editing; `Escape` and `Tab` are deliberately not
 * consumed. The caret blink rides the app's frame signal like a
 * {@link Tooltip}'s show delay - it pauses with the scene and runs no timer
 * while the field is unfocused.
 */
export abstract class TextEditWidget extends Widget {
  /** Synchronous committed-text proposal. Composition previews remain local to the editing session. */
  public readonly onInput = new Signal<[value: string, widget: TextEditWidget]>();

  /** Fires for imperative assignments and accepted user edits. Binding synchronization is silent. */
  public readonly onChange = new Signal<[value: string]>();

  /** Fires when the user confirms the field with `Enter`. */
  protected readonly _onSubmit = new Signal<[value: string]>();

  /** The editing core. */
  protected readonly model: TextEditingModel;

  private readonly _surface = new WidgetBackground(this, 0);
  private readonly _overlays = new Graphics();
  private readonly _textNode: Text;
  private readonly _placeholderNode: Text;
  private readonly _textStyle: TextStyleOptions | null;
  private _appliedText: TextStyleOptions | null = null;
  private _appliedPlaceholder: TextStyleOptions | null = null;
  private _readOnly: boolean;
  private _placeholder = '';
  private _hints: PlatformTextInputHints = {};
  private _seam: PlatformTextInput | null = null;
  private _scrollX = 0;
  private _scrollY = 0;
  private _goalX: number | null = null;
  private _caretShown = true;
  private _blinkSeconds = 0;
  private _blinkApp: Application | null = null;
  private _pointerInside = false;
  private _dragging = false;
  private _dragTermination: (() => void) | null = null;
  /** The application the drag subscribed to; the field may have left the stage by the time it ends. */
  private _dragApp: Application | null = null;
  /**
   * The contact that started the current selection drag. The drag follows the
   * application's pointer signals, which carry every contact, so a second
   * finger elsewhere must not move this selection or end its drag.
   */
  private _dragPointerId = -1;
  private _dragAnchor = 0;
  private _lastPressTime = 0;
  private _lastPressX = 0;
  private _lastPressY = 0;
  private readonly _modifiersDown = new Set<number>();
  /**
   * Mutations the transport already reported for a keystroke whose engine key
   * event has not been dispatched yet. A host turns one physical key into a
   * semantic edit synchronously, while the engine dispatches its key event at
   * the next frame boundary, so the widget sees the same Backspace or Enter
   * twice and must apply it once. Counters rather than flags: several
   * keystrokes can land inside a single frame.
   */
  private _hostDeletes = 0;
  private _hostLineBreaks = 0;
  private _textKeyCapture: TextEditKeyCapture | null = null;
  private _wrap = false;
  /** The wrap width already pushed into the text node; `-1` for "not wrapping". */
  private _appliedWrapWidth = -1;
  private _silentModelWrites = 0;
  private _deferredBindingValue: { readonly value: string; readonly generation: number } | null = null;
  private _pendingEdit: { readonly generation: number; readonly commit: (value: string) => void; active: boolean } | null = null;

  private readonly _onFrame = (delta: Seconds): void => {
    if (this._blinkApp?.scenes.currentScene?.paused === true) {
      return;
    }

    this._blinkSeconds += delta;

    if (this._blinkSeconds >= BLINK_PHASE_SECONDS) {
      this._blinkSeconds -= BLINK_PHASE_SECONDS;
      this._caretShown = !this._caretShown;
      this._invalidatePaint();
    }
  };

  private readonly _onPointerOver = (): void => {
    this._pointerInside = true;
    this._refreshState();
  };

  private readonly _onPointerOut = (): void => {
    this._pointerInside = false;
    this._refreshState();
  };

  private readonly _onPointerDown = (event: InteractionEvent): void => {
    if (!this.effectiveEnabled) {
      return;
    }

    if (this.focused) {
      // The platform press focuses the canvas even when logical focus stayed
      // on this field. Restore its existing transport without restarting edits.
      this._seam?.focus();
    } else {
      this.focus();
    }

    this._goalX = null;

    const x = event.x;
    const y = event.y;
    const local = this._toLocalPoint(x, y);

    if (local === null) {
      return;
    }

    const offset = this._offsetAtLocal(local.x, local.y);
    const now = performance.now();
    const isDoublePress =
      now - this._lastPressTime < DOUBLE_CLICK_MS && Math.abs(x - this._lastPressX) < 4 && Math.abs(y - this._lastPressY) < 4;

    this._lastPressTime = now;
    this._lastPressX = x;
    this._lastPressY = y;

    if (isDoublePress) {
      const range = this.model.wordRangeAt(offset);

      this.model.setSelection(range.start, range.end);
      this._stopPointerDrag();
    } else {
      this.model.setSelection(offset, offset);
      this._dragAnchor = offset;
      this._startPointerDrag(event.pointer);
    }

    this._afterModelChange();
  };

  private readonly _onPointerDragMove = (pointer: Pointer, x: number, y: number): void => {
    if (!this._dragging || pointer.id !== this._dragPointerId) {
      return;
    }

    const local = this._toLocalPoint(x, y);

    if (local === null) {
      return;
    }

    this.model.setSelection(this._dragAnchor, this._offsetAtLocal(local.x, local.y));
    this._afterModelChange();
  };

  private readonly _onPointerDragEnd = (pointer: Pointer): void => {
    if (pointer.id !== this._dragPointerId) {
      return;
    }

    this._stopPointerDrag();
  };

  private readonly _keyDownHandler = (event: KeyEvent): void => {
    this._handleKeyDown(event);
  };

  private readonly _keyUpHandler = (event: KeyEvent): void => {
    this._modifiersDown.delete(event.channel);
  };

  protected _handleKeyDown(event: KeyEvent): void {
    synchronizeTextInput(this);

    if (this.destroyed) {
      return;
    }

    const channel = event.channel;

    if (modifierChannels.has(channel)) {
      this._modifiersDown.add(channel);
    }

    if (!this.effectiveEnabled) {
      return;
    }

    // `channel` is a generic numeric input channel (KeyEvent.channel is
    // `number`), intentionally compared against the Keyboard enum constants
    // - see KeyEvent docs.
    /* eslint-disable @typescript-eslint/no-unsafe-enum-comparison -- widening casts are redundant here, so the suppression is the only honest option */
    if (this._stage?.app?.input._keyEventTextEditTarget != null) {
      // This exact command already ran for its capture-time field (or the
      // native IME). A later focus transfer must not apply it to another one.
      event.preventDefault();

      return;
    }

    if (channel === Keyboard.Enter) {
      event.preventDefault();

      if (this.model.multiline) {
        if (this._hostLineBreaks > 0) {
          this._hostLineBreaks--;
        } else if (!this._readOnly && this.model.insert('\n')) {
          this._afterModelChange();
        }

        return;
      }

      this._onSubmit.dispatch(this.model.value);

      return;
    }

    if (channel === Keyboard.Escape) {
      // Releases focus without consuming the key: whatever sits above the
      // field still sees it.
      this.blur();

      return;
    }

    const extend = this._shiftDown;
    const word = this._controlDown;
    const consumed = this._handleEditKeys(channel, extend, word);
    /* eslint-enable @typescript-eslint/no-unsafe-enum-comparison */

    if (consumed) {
      event.preventDefault();
      this._afterModelChange();
    }
  }

  private _handleEditKeys(channel: number, extend: boolean, word: boolean, shortcut = this._shortcutDown): boolean {
    // `channel` is a generic numeric input channel (KeyEvent.channel is
    // `number`), intentionally compared against the Keyboard enum constants
    // - see KeyEvent docs.
    /* eslint-disable @typescript-eslint/no-unsafe-enum-comparison -- widening casts are redundant here, so the suppression is the only honest option */
    if (channel !== Keyboard.Up && channel !== Keyboard.Down && channel !== Keyboard.PageUp && channel !== Keyboard.PageDown) {
      this._goalX = null;
    }

    switch (channel) {
      case Keyboard.Left:
        this.model.moveCaret('backward', word ? 'word' : 'character', extend);

        return true;
      case Keyboard.Right:
        this.model.moveCaret('forward', word ? 'word' : 'character', extend);

        return true;
      case Keyboard.Up:
        this._moveByLines(-1, extend);

        return true;
      case Keyboard.Down:
        this._moveByLines(1, extend);

        return true;
      case Keyboard.PageUp:
        this._moveByLines(-this._visibleLineCount(), extend);

        return true;
      case Keyboard.PageDown:
        this._moveByLines(this._visibleLineCount(), extend);

        return true;
      case Keyboard.Home:
        this._moveToRowEdge('backward', extend);

        return true;
      case Keyboard.End:
        this._moveToRowEdge('forward', extend);

        return true;
      case Keyboard.Backspace:
        this._deleteContent('backward', word);

        return true;
      case Keyboard.Delete:
        this._deleteContent('forward', word);

        return true;
      default:
        return this._applyShortcut(channel, shortcut, extend);
    }
    /* eslint-enable @typescript-eslint/no-unsafe-enum-comparison */
  }

  private readonly _fieldRect = new Rectangle();
  private readonly _scratchTopLeft = new Vector();
  private readonly _scratchBottomRight = new Vector();

  protected constructor(options: TextEditWidgetOptions) {
    super();

    this._readOnly = options.readOnly ?? false;
    this._textStyle = options.textStyle !== undefined && Object.keys(options.textStyle).length > 0 ? { ...options.textStyle } : null;
    this.model = new TextEditingModel({ multiline: options.multiline ?? false });

    this._overlays.interactive = false;
    // 'pre' is load-bearing: the default 'pre-line' collapses runs of spaces
    // and tabs, so a field's layout would hold fewer glyphs than the model
    // holds offsets and every caret, selection rect and hit test past the
    // first double space would be off by the collapsed characters.
    // `shaping: 'simple'` is load-bearing too: a browser-shaped line is one
    // placement, and a caret, a selection rectangle and a hit test all need
    // one placement per cluster. Editable contextual text needs a logical-to-
    // visual cluster map the engine does not own yet.
    this._textNode = new Text('', { whiteSpace: 'pre', shaping: 'simple' });
    this._placeholderNode = new Text('', { whiteSpace: 'pre', shaping: 'simple' });
    this._placeholderNode.interactive = false;

    this.addChild(this._overlays);
    this.addChild(this._textNode);
    this.addChild(this._placeholderNode);

    this.clip = true;
    this.interactive = true;
    this.focusable = true;
    this.cursor = 'text';
    this._trackFocus();

    this.model.onChange.add(value => {
      if (this._silentModelWrites === 0) {
        this.onChange.dispatch(value);
      }
    });
    this.model._onInput = (candidate, commit) => this._requestTextInput(candidate, commit);

    this.onPointerOver.add(this._onPointerOver);
    this.onPointerOut.add(this._onPointerOut);
    this.onPointerDown.add(this._onPointerDown);
    this.onKeyDown.add(this._keyDownHandler);
    this.onKeyUp.add(this._keyUpHandler);

    if (options.value !== undefined) {
      this.model.setValue(options.value);
    }

    this.setSize(options.width ?? 200, options.height ?? 36);
  }

  /**
   * The text held, never masked. Assigning replaces the whole value and
   * bypasses `maxLength` and `filter`, which gate edits rather than authored
   * values.
   */
  public get value(): string {
    return this._readModel().value;
  }

  public set value(text: string) {
    assertPropertyWritable(this, 'value');
    recordControlAssignment(this, 'value');

    if (isBindingCommit(this, 'value')) {
      this._applyBoundValue(text);

      return;
    }

    if (this.model.setValue(text)) {
      this._afterModelChange();
    }
  }

  private _applyBoundValue(text: string): void {
    if (this.model.composing) {
      this._deferredBindingValue = { value: text, generation: bindingGeneration(this, 'value') };

      return;
    }

    const edit = this._pendingEdit;

    if (edit?.active === true && edit.generation === bindingGeneration(this, 'value')) {
      this._commitTextEdit(edit.commit, text);
    } else if (this.model._syncValue(text)) {
      this._invalidateLayout();
    }
  }

  private _commitTextEdit(commit: (value: string) => void, value: string): void {
    this._silentModelWrites++;

    try {
      commit(value);
    } finally {
      this._silentModelWrites--;
    }
  }

  private _requestTextInput(candidate: string, commit: (value: string) => void): void {
    this._readModel();
    const outer = this._pendingEdit;
    const edit = { generation: bindingGeneration(this, 'value'), commit, active: false };
    this._pendingEdit = edit;

    try {
      requestControlInput(
        this,
        'value',
        candidate,
        () => this.model.value,
        value => this._commitTextEdit(commit, value),
        value => {
          edit.active = true;
          this.onInput.dispatch(value, this);
        },
        value => this.onChange.dispatch(value),
      );
    } finally {
      this._pendingEdit = outer;
    }
  }

  private _flushDeferredBinding(): void {
    if (!this.model.composing && this._deferredBindingValue !== null) {
      const deferred = this._deferredBindingValue;
      this._deferredBindingValue = null;

      if (deferred.generation === bindingGeneration(this, 'value') && this.model._syncValue(deferred.value)) {
        this._invalidateLayout();
      }
    }
  }

  private _readModel(): TextEditingModel {
    syncProperty(this, 'value');
    this._flushDeferredBinding();

    return this.model;
  }

  /** The text the field displays - the value with the mask applied, if any. */
  public get renderedText(): string {
    return this._readModel().renderedText;
  }

  /** When set, the field renders and takes focus but rejects every edit. */
  public get readOnly(): boolean {
    return this._readOnly;
  }

  public set readOnly(value: boolean) {
    this._readOnly = value;
  }

  /** The hint shown while the field holds no text. */
  public get placeholder(): string {
    return this._placeholder;
  }

  public set placeholder(value: string) {
    if (this._placeholder !== value) {
      this._placeholder = value;
      this._placeholderNode.text = value;
      this._invalidateLayout();
    }
  }

  /** Whether the field currently holds host-side focus. */
  public get editing(): boolean {
    return this.focused;
  }

  /** Where the selection starts, independent of the direction it was drawn in. */
  public get selectionStart(): number {
    return this._readModel().selectionStart;
  }

  /** Where the selection ends, independent of the direction it was drawn in. */
  public get selectionEnd(): number {
    return this._readModel().selectionEnd;
  }

  /** Select everything. */
  public selectAll(): this {
    this.model.selectAll();
    this._afterModelChange();

    return this;
  }

  /** @internal */
  public get textNode(): Text {
    synchronizeNode(this, true);

    return this._textNode;
  }

  /** @internal */
  public get placeholderNode(): Text {
    synchronizeNode(this, true);

    return this._placeholderNode;
  }

  /** @internal */
  public get overlayNode(): Graphics {
    synchronizeNode(this, true);

    return this._overlays;
  }

  /**
   * The field's own box, not the text behind it. A value wider or taller than
   * the field scrolls inside it, so the child extent is not what should be
   * clipped to, hit-tested against, or laid out around.
   */
  public override updateBounds(): this {
    synchronizeNode(this);

    this._fieldRect.set(0, 0, this._uiWidth, this._uiHeight);
    this._bounds.reset().addRect(this._fieldRect, this.getGlobalTransform());

    return this;
  }

  /** @internal - a selection drag cannot outlive its input owner. */
  public override _setStage(stage: Stage | null): void {
    if (this._dragging && this._stage?.app !== stage?.app) {
      this._stopPointerDrag();
    }

    super._setStage(stage);
  }

  public override destroy(): void {
    this._releaseTextKeyCapture();
    this._stopBlink();
    this._stopPointerDrag();
    this._seam?.destroy();
    this._seam = null;
    this.model._onInput = null;
    this._pendingEdit = null;
    this._deferredBindingValue = null;
    this.model.onChange.destroy();
    this.onInput.destroy();
    this.onChange.destroy();
    this._onSubmit.destroy();
    this._fieldRect.destroy();
    this._scratchTopLeft.destroy();
    this._scratchBottomRight.destroy();
    super.destroy();
  }

  protected override _repaint(): void {
    this._surface.apply(this._skin('textFieldSurface').background, this._uiWidth, this._uiHeight);
    this._paintOverlays();
  }

  protected override _validateTheme(theme: UITheme): void {
    assertSkinSetTextEffects(themeSkinSet(theme, 'textFieldSurface'), this._textStyle, this._textNode);
    assertSkinSetTextEffects(themeSkinSet(theme, 'placeholder'), null, this._placeholderNode);
  }

  protected override _relayout(): void {
    this._applyTextStyle();
    this._syncTextNode();
    this._updatePlaceholderVisibility();
    this._applyWrapWidth();
    this._textNode.syncDirty();
    this._placeholderNode.syncDirty();
    this._refreshScroll();
    super._relayout();
  }

  /**
   * Whether the value soft-wraps at the field's content width instead of
   * scrolling horizontally. Only a multiline field can wrap.
   */
  protected get _softWrap(): boolean {
    return this._wrap;
  }

  protected set _softWrap(value: boolean) {
    if (this._wrap === value) {
      return;
    }

    this._wrap = value;
    this._invalidateLayout();
  }

  /**
   * Give the text node the wrap width the field currently offers, or take it
   * away again. Reassigning `layout` re-flows the node, so the width is only
   * pushed when it actually changed.
   */
  private _applyWrapWidth(): void {
    const insets = this.contentInsets;
    const width = this._wrap && this.model.multiline ? Math.max(1, this._uiWidth - insets.left - insets.right) : -1;

    if (width === this._appliedWrapWidth) {
      return;
    }

    this._appliedWrapWidth = width;
    this._textNode.layout =
      width < 0 ? { whiteSpace: 'pre', shaping: 'simple' } : { whiteSpace: 'pre', shaping: 'simple', maxWidth: width };
  }

  protected override _onThemeChanged(): void {
    this._appliedText = null;
    this._appliedPlaceholder = null;
    super._onThemeChanged();
  }

  protected override _onEnabledChanged(effectiveEnabled: boolean): void {
    if (!effectiveEnabled) {
      this._stopPointerDrag();
    }

    this.interactive = effectiveEnabled;
    this._refreshState();

    if (!effectiveEnabled && this.focused) {
      this.blur();
    }
  }

  protected override _onFocusChanged(focused: boolean): void {
    this._refreshState();

    if (focused) {
      this._gainEditFocus();
    } else {
      this._loseEditFocus();
    }
  }

  /** The content box the text sits in, from the surface skin's insets. */
  protected get contentInsets(): { left: number; top: number; right: number; bottom: number } {
    return this._skin('textFieldSurface').insets;
  }

  /** Assign input-method hints; forwarded to the transport on the next sync. */
  protected _setHints(hints: PlatformTextInputHints): void {
    // Replace the snapshot rather than patching it: the widget omits unset
    // members, so a removed hint must clear the transport's previous value.
    this._hints = { ...hints };
    this._seam?.setHints(this._hints);
  }

  /** Whether either Shift key is held while this field has focus. */
  private get _shiftDown(): boolean {
    return this._modifiersDown.has(Keyboard.ShiftLeft) || this._modifiersDown.has(Keyboard.ShiftRight);
  }

  /** Whether either Control key is held while this field has focus. */
  private get _controlDown(): boolean {
    return this._modifiersDown.has(Keyboard.ControlLeft) || this._modifiersDown.has(Keyboard.ControlRight);
  }

  /**
   * Whether the modifier the editing shortcuts answer to is held. Control and
   * Meta both count: the same shortcuts are typed with Cmd on macOS.
   */
  private get _shortcutDown(): boolean {
    return this._controlDown || this._modifiersDown.has(Keyboard.MetaLeft) || this._modifiersDown.has(Keyboard.MetaRight);
  }

  private _refreshState(): void {
    let state: UIWidgetState = 'normal';

    if (!this.effectiveEnabled) {
      state = 'disabled';
    } else if (this._pointerInside) {
      state = 'hover';
    } else if (this.focused) {
      state = 'focused';
    }

    this._setSkinState(state);
  }

  private _gainEditFocus(): void {
    this._caretShown = true;
    this._blinkSeconds = 0;

    const app = this._stage?.app ?? null;

    if (app !== null) {
      this._blinkApp = app;
      app.onFrame.add(this._onFrame);
    }

    this._bindSeam();

    if (app !== null && this._seam?._synchronousKeyboard === true) {
      const capture: TextEditKeyCapture = {
        owner: this,
        mode: channel => this._capturedKeyMode(app, channel),
        handle: (channel, shift, control, shortcut) => this._applyCapturedKey(channel, shift, control, shortcut),
      };

      this._textKeyCapture = capture;
      app.input._textEditKeyCapture = capture;
    }

    this._invalidatePaint();
    this._syncSeam();
    this._seam?.focus();
  }

  private _loseEditFocus(): void {
    this._releaseTextKeyCapture();
    this._stopBlink();
    // A modifier released while another node holds focus is never seen here,
    // so anything still held has to be forgotten rather than left latched.
    this._modifiersDown.clear();
    this._hostDeletes = 0;
    this._hostLineBreaks = 0;
    this._seam?.blur();
    this.model.setComposition(null);
    this._flushDeferredBinding();
    this._invalidatePaint();
    this._syncSeam();
    this._seam?.destroy();
    this._seam = null;
  }

  private _releaseTextKeyCapture(): void {
    const input = this._blinkApp?.input;

    if (input?._textEditKeyCapture === this._textKeyCapture) {
      input._textEditKeyCapture = null;
    }

    this._textKeyCapture = null;
  }

  private _capturedKeyMode(app: Application, channel: number): 'edit' | 'native' | null {
    synchronizeTextInput(this);

    if (!canAcceptTextInput(this, app)) {
      return null;
    }

    const values = app.input._actionSample().values;
    const control = values[Keyboard.Control] !== 0;
    const alt = values[Keyboard.Alt] !== 0;
    const meta = values[Keyboard.Meta] !== 0;

    /* eslint-disable @typescript-eslint/no-unsafe-enum-comparison -- channels are generic numeric input channels */
    const shortcut = (control || meta) && (channel === Keyboard.A || channel === Keyboard.Z || channel === Keyboard.Y);
    const editing =
      editingChannels.has(channel) || (channel === Keyboard.Enter && (this.model.multiline || this.model.composing)) || shortcut;

    if (!editing) {
      return null;
    }

    if (
      this.model.composing ||
      (alt && shortcut) ||
      ((control || alt || meta || values[Keyboard.Shift] !== 0) && (channel === Keyboard.Backspace || channel === Keyboard.Delete))
    ) {
      return 'native';
    }

    return 'edit';
    /* eslint-enable @typescript-eslint/no-unsafe-enum-comparison */
  }

  private _applyCapturedKey(channel: number, shift: boolean, control: boolean, shortcut: boolean): void {
    const app = synchronizeTextInput(this);

    if (app === null || !canAcceptTextInput(this, app)) {
      this._syncSeam();

      return;
    }

    this._hostDeletes = 0;
    this._hostLineBreaks = 0;

    try {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-enum-comparison -- channels are generic numeric input channels
      if (channel === Keyboard.Enter) {
        if (!this._readOnly) {
          this.model.insert('\n');
        }
      } else {
        this._handleEditKeys(channel, shift, control, shortcut);
      }
    } finally {
      if (!this.destroyed) {
        this._afterModelChange();
      }
    }
  }

  private _stopBlink(): void {
    if (this._blinkApp !== null) {
      this._blinkApp.onFrame.remove(this._onFrame);
      this._blinkApp = null;
    }
  }

  private _bindSeam(): void {
    if (this._seam !== null) {
      return;
    }

    const platform = this._stage?.app?.platform ?? null;

    if (platform === null) {
      return;
    }

    const seam = platform.createTextInput();

    if (seam === null) {
      return;
    }

    this._seam = seam;
    this._seam.onEdit.add(intent => this._applyIntent(intent));
    this._seam.onComposition.add(state => this._applyComposition(state));
  }

  private _applyComposition(state: CompositionState): void {
    const app = synchronizeTextInput(this);

    if (app === null || !canAcceptTextInput(this, app)) {
      this._syncSeam();

      return;
    }

    this.model.setComposition(this._readOnly ? null : state);

    if (!this.destroyed) {
      this._flushDeferredBinding();
      this._afterModelChange();
    }
  }

  /**
   * Apply the delete a keystroke asks for, unless the transport already
   * reported the same one - see {@link TextEditWidget._hostDeletes}.
   */
  private _deleteContent(direction: 'backward' | 'forward', word: boolean): void {
    if (this._readOnly) {
      return;
    }

    if (this._hostDeletes > 0) {
      this._hostDeletes--;

      return;
    }

    this.model.deleteContent(direction, word ? 'word' : 'character');
  }

  private _applyIntent(intent: TextEditIntent): void {
    this._goalX = null;
    const app = synchronizeTextInput(this);

    if (app === null || !canAcceptTextInput(this, app)) {
      this._syncSeam();

      return;
    }

    const range = intent.kind === 'insert' || intent.kind === 'deleteContent' ? intent.range : undefined;

    if (range !== undefined && (range.start !== this.model.selectionStart || range.end !== this.model.selectionEnd)) {
      this.model.setSelection(range.start, range.end);
    }

    if (this._readOnly) {
      this._afterModelChange();

      return;
    }

    switch (intent.kind) {
      case 'insert':
        this.model.insert(intent.text, intent.source ?? 'input');

        if (intent.text === '\n') {
          this._hostLineBreaks++;
        }

        break;
      case 'deleteContent':
        this.model.deleteContent(intent.direction, intent.granularity);

        this._hostDeletes++;
        break;
      case 'historyUndo':
        this.model.undo();
        break;
      case 'historyRedo':
        this.model.redo();
        break;
    }

    if (!this.destroyed) {
      this._afterModelChange();
    }
  }

  private _applyShortcut(channel: number, shortcut: boolean, shift: boolean): boolean {
    // `channel` is a generic numeric input channel (KeyEvent.channel is
    // `number`), intentionally compared against the Keyboard enum constants
    // - see KeyEvent docs.
    /* eslint-disable @typescript-eslint/no-unsafe-enum-comparison -- widening casts are redundant here, so the suppression is the only honest option */
    if (!shortcut) {
      return false;
    }

    // Clipboard shortcuts (X/C/V) are deliberately not consumed: the
    // browser performs the clipboard work on the focused transport, and the
    // resulting edits arrive as intents.
    if (channel === Keyboard.A) {
      // Selecting is not editing: a read-only field is still copied from.
      this.model.selectAll();

      return true;
    }

    if (this._readOnly) {
      return false;
    }

    if (channel === Keyboard.Z) {
      if (shift) {
        this.model.redo();
      } else {
        this.model.undo();
      }

      return true;
    }

    if (channel === Keyboard.Y) {
      this.model.redo();

      return true;
    }
    /* eslint-enable @typescript-eslint/no-unsafe-enum-comparison */

    return false;
  }

  private _startPointerDrag(pointer: Pointer): void {
    if (this._dragging || !this.effectiveEnabled || this.destroyed) {
      return;
    }

    const app = this._stage?.app;

    if (app === undefined) {
      return;
    }

    this._dragging = true;
    this._dragPointerId = pointer.id;
    this._dragApp = app;
    this._dragTermination = registerPointerDragTermination(pointer, this._onPointerDragEnd);
    app.input.onPointerMove.add(this._onPointerDragMove);
    app.input.onPointerUp.add(this._onPointerDragEnd);
    app.input.onPointerCancel.add(this._onPointerDragEnd);
  }

  private _stopPointerDrag(): void {
    if (!this._dragging) {
      return;
    }

    this._dragging = false;
    this._dragPointerId = -1;
    this._dragTermination?.();
    this._dragTermination = null;

    const app = this._dragApp;

    this._dragApp = null;

    if (app === null) {
      return;
    }

    app.input.onPointerMove.remove(this._onPointerDragMove);
    app.input.onPointerUp.remove(this._onPointerDragEnd);
    app.input.onPointerCancel.remove(this._onPointerDragEnd);
  }

  /**
   * Move the caret `delta` lines, keeping the column the caret last chose
   * horizontally. Without a remembered goal, walking down past a short line
   * and back up would pull the caret to that short line's end and leave it
   * there. A single-line field has nowhere to go, so the caret jumps to the
   * value's start or end instead - which is what Up and Down do in one.
   */
  private _moveByLines(delta: number, extend: boolean): void {
    if (!this.model.multiline) {
      this.model.moveCaret(delta < 0 ? 'backward' : 'forward', 'line', extend);

      return;
    }

    const layout = this._layout();
    const lineBox = this._lineBox(layout);
    const at = this._locate(this.model.focus);
    const goalX = this._goalX ?? caretRectOnLine(layout, at.line, at.glyph, lineBox).x;
    const target = Math.max(0, Math.min(layout.lines.length - 1, at.line + delta));
    const offset = this._offsetAt(target, glyphAtPointOnLine(layout, target, goalX));

    this.model.setSelection(extend ? this.model.anchor : offset, offset);
    this._goalX = goalX;
  }

  /**
   * Move the caret to the start or end of the laid-out row it is on, so a soft
   * wrap is a line end like a hard break. A caret exactly on a wrap boundary
   * belongs to the earlier row, as it does for vertical motion.
   */
  private _moveToRowEdge(direction: 'backward' | 'forward', extend: boolean): void {
    if (!this.model.multiline || this.model.maskChar !== null) {
      this.model.moveCaret(direction, 'line', extend);

      return;
    }

    const at = this._locate(this.model.focus);
    const offset = this._offsetAt(at.line, direction === 'backward' ? 0 : Number.MAX_SAFE_INTEGER);

    this.model.setSelection(extend ? this.model.anchor : offset, offset);
  }

  /** How many whole line boxes the content area shows - one page of vertical motion. */
  private _visibleLineCount(): number {
    const insets = this.contentInsets;
    const lineBox = this._lineBox(this._layout());
    const viewport = this._uiHeight - insets.top - insets.bottom;

    return lineBox > 0 ? Math.max(1, Math.floor(viewport / lineBox)) : 1;
  }

  /**
   * The model offset a point in widget-local space selects: the glyph the
   * point lands on, snapped to its nearer edge, on the line the point falls
   * on.
   */
  private _offsetAtLocal(localX: number, localY: number): number {
    const layout = this._layout();
    const line = lineAtPoint(layout, localY - this._textNode.y, this._lineBox(layout));
    const glyph = glyphAtPointOnLine(layout, line, localX - this._textNode.x);

    return this._offsetAt(line, glyph);
  }

  /**
   * Where a model offset sits in the layout: which line, and how many glyphs
   * into it.
   *
   * The mapping runs over the composed text, not `value` - an in-flight
   * composition is displayed and the model's focus points behind the
   * candidate, so a mapping taken over `value` would pin the caret at the
   * composition start while the candidate grows.
   *
   * The lines it reports are the LAID-OUT lines, which under soft wrapping are
   * not the value's own: nothing in the string marks a wrap, so the answer
   * comes from the source range each laid-out line carries rather than from
   * counting line breaks. A masked field lays its mask out as one glyph per
   * grapheme and holds no line breaks, so it is always line 0.
   */
  private _locate(offset: number): { line: number; glyph: number } {
    const text = this.model.composedText;
    const clamped = Math.max(0, Math.min(offset, text.length));

    if (this.model.maskChar !== null) {
      return { line: 0, glyph: glyphCount(text.slice(0, clamped)) };
    }

    const layout = this._layout();
    const lines = layout.lines;

    for (let line = 0; line < lines.length; line++) {
      const metrics = lines[line];

      if (metrics === undefined || clamped > metrics.sourceEnd) {
        continue;
      }

      let glyph = 0;

      while (glyph < metrics.count && (layout.placements[metrics.start + glyph]?.sourceStart ?? clamped) < clamped) {
        glyph++;
      }

      return { line, glyph };
    }

    const last = lines.length - 1;
    const lastMetrics = lines[last];

    return lastMetrics === undefined ? { line: 0, glyph: 0 } : { line: last, glyph: lastMetrics.count };
  }

  /** The inverse of {@link TextEditWidget._locate}. */
  private _offsetAt(line: number, glyph: number): number {
    const text = this.model.composedText;

    if (this.model.maskChar !== null) {
      const offsets = graphemeOffsets(text);

      return glyphOffsetAtIndex(offsets, glyph, text.length);
    }

    const layout = this._layout();
    const metrics = layout.lines[Math.max(0, Math.min(line, layout.lines.length - 1))];

    if (metrics === undefined) {
      return text.length;
    }

    if (glyph >= metrics.count) {
      return metrics.sourceEnd;
    }

    return layout.placements[metrics.start + Math.max(0, glyph)]?.sourceStart ?? metrics.sourceEnd;
  }

  /**
   * Height of one line box. A single-line field spreads its caret over the
   * whole content box, which is what makes the caret look like a field caret
   * rather than a text-sized tick; a multi-line field has to use the real line
   * advance, or lines would overlap.
   */
  private _lineBox(layout: TextLayoutResult): number {
    if (this.model.multiline) {
      const lines = layout.lines.length;

      if (lines > 0) {
        return layout.advance.height / lines;
      }

      const style = this._textNode.style;

      return style.fontSize * style.lineHeight + style.leading;
    }

    return this._overlayLineHeight(layout);
  }

  /** The layout the text node settled, shared by caret painting and hit testing. */
  private _layout(): TextLayoutResult {
    return this._textNode.currentLayout;
  }

  private _applyTextStyle(): void {
    const skinText = this._skin('textFieldSurface').text;

    if (!sameTextStyleInputs(this._appliedText, skinText, this._textStyle)) {
      this._appliedText = snapshotTextStyleInputs(skinText, this._textStyle);
      this._textNode.style = this._appliedText;
    }

    const placeholderText = this._skin('placeholder').text;

    if (!sameTextStyleInputs(this._appliedPlaceholder, placeholderText)) {
      this._appliedPlaceholder = snapshotTextStyleInputs(placeholderText);
      this._placeholderNode.style = this._appliedPlaceholder;
    }
  }

  private _updatePlaceholderVisibility(): void {
    this._placeholderNode.visible = this.model.renderedText === '' && this._placeholder !== '';
    this._placeholderNode.setPosition(this.contentInsets.left, this.contentInsets.top);
  }

  /** Clamp the scroll offsets so the caret stays inside the viewport, on both axes. */
  private _refreshScroll(): void {
    const insets = this.contentInsets;
    const viewportWidth = this._uiWidth - insets.left - insets.right;
    const viewportHeight = this._uiHeight - insets.top - insets.bottom;
    const layout = this._layout();
    const lineBox = this._lineBox(layout);
    const caret = this._caretRectLocal(layout, lineBox);

    if (viewportWidth <= 0) {
      this._scrollX = 0;
    } else if (caret.x - this._scrollX > viewportWidth) {
      this._scrollX = caret.x - viewportWidth;
    } else if (caret.x < this._scrollX) {
      this._scrollX = caret.x;
    }

    this._scrollX = Math.max(0, Math.min(this._scrollX, Math.max(0, layout.advance.width - viewportWidth)));

    if (!this.model.multiline || viewportHeight <= 0) {
      this._scrollY = 0;
    } else {
      if (caret.y + lineBox - this._scrollY > viewportHeight) {
        this._scrollY = caret.y + lineBox - viewportHeight;
      } else if (caret.y < this._scrollY) {
        this._scrollY = caret.y;
      }

      this._scrollY = Math.max(0, Math.min(this._scrollY, Math.max(0, layout.advance.height - viewportHeight)));
    }

    this._applyScrollPosition();
    this._onScrollUpdated();
  }

  private _applyScrollPosition(): void {
    const insets = this.contentInsets;

    this._textNode.setPosition(insets.left - this._scrollX, insets.top - this._scrollY);
    // Overlays are painted in the layout's own coordinates, so they have to
    // ride the same offset as the text they annotate - otherwise caret and
    // selection sit at the widget origin and drift further with every scroll.
    this._overlays.setPosition(insets.left - this._scrollX, insets.top - this._scrollY);
  }

  /**
   * How far the content is scrolled down, in layout pixels. Assigning scrolls
   * the field without moving the caret, which is what a scrollbar drag does;
   * the next caret move clamps it back into view.
   */
  protected get scrollOffsetY(): number {
    return this._scrollY;
  }

  protected set scrollOffsetY(value: number) {
    const insets = this.contentInsets;
    const viewport = this._uiHeight - insets.top - insets.bottom;
    const limit = Math.max(0, this._layout().advance.height - Math.max(0, viewport));
    const next = Math.max(0, Math.min(value, limit));

    if (this._scrollY === next) {
      return;
    }

    this._scrollY = next;
    this._applyScrollPosition();
    this._onScrollUpdated();
  }

  /**
   * Called after the field re-clamped its scroll offsets. A subclass that
   * shows the scroll position - a scrollbar, say - syncs it here.
   */
  protected _onScrollUpdated(): void {
    // Nothing to do for a field that shows no scroll position.
  }

  /** Selection rectangles and the caret, painted under the text. */
  private _paintOverlays(): void {
    const graphics = this._overlays;

    graphics.clear();

    if (!this.focused) {
      return;
    }

    const layout = this._layout();
    const lineBox = this._lineBox(layout);

    if (this.model.selectionStart !== this.model.selectionEnd) {
      const selection = resolveUISkin(this.theme.selection, 'normal').background;

      if (selection.kind === 'fill') {
        graphics.fillColor = selection.color;
        this._paintSelection(layout, lineBox);
      }
    }

    this._paintCaret(layout, lineBox);
  }

  /**
   * One rectangle per line the selection touches. A line fully inside the
   * selection is painted to its own advance edge rather than to the widest
   * line's, so a selection follows the text instead of a bounding box.
   */
  private _paintSelection(layout: TextLayoutResult, lineBox: number): void {
    const from = this._locate(this.model.selectionStart);
    const to = this._locate(this.model.selectionEnd);

    for (let line = from.line; line <= to.line; line++) {
      const metrics = layout.lines[line];

      if (metrics === undefined) {
        continue;
      }

      const left = line === from.line ? caretRectOnLine(layout, line, from.glyph, lineBox).x : metrics.x;
      const right = line === to.line ? caretRectOnLine(layout, line, to.glyph, lineBox).x : metrics.x + metrics.width;

      if (right > left) {
        this._overlays.drawRectangle(left, metrics.y, right - left, lineBox);
      }
    }
  }

  private _paintCaret(layout: TextLayoutResult, lineBox: number): void {
    if (!this._caretShown || this.model.composing) {
      return;
    }

    const caret = this._caretRectLocal(layout, lineBox);
    const skin = resolveUISkin(this.theme.caret, 'normal').background;

    if (skin.kind === 'fill') {
      this._overlays.fillColor = skin.color;
      this._overlays.drawRectangle(caret.x, caret.y, 1, lineBox);
    }
  }

  /** The caret rectangle in the layout's own space. */
  private _caretRectLocal(layout: TextLayoutResult, lineBox: number): Rectangle {
    const at = this._locate(this.model.focus);

    return caretRectOnLine(layout, at.line, at.glyph, lineBox);
  }

  private _overlayLineHeight(layout: TextLayoutResult): number {
    const insets = this.contentInsets;
    const contentHeight = this._uiHeight - insets.top - insets.bottom;

    return contentHeight > 0 ? contentHeight : layout.advance.height;
  }

  /** Mirror value, selection, geometry and hints into the transport. */
  private _syncSeam(): void {
    const seam = this._seam;

    if (seam === null) {
      return;
    }

    seam.setHints(this._hints);
    seam.setValue(this.model.value, this.model.selectionStart, this.model.selectionEnd);
    seam.setBounds(this._rectToWorld(new Rectangle(0, 0, this._uiWidth, this._uiHeight)));
    seam.setCaretRect(this._caretRectWorld());
  }

  private _afterModelChange(): void {
    if (this.destroyed) {
      return;
    }

    this._syncTextNode();
    this._updatePlaceholderVisibility();
    this._refreshScroll();
    this._invalidatePaint();
    this._syncSeam();
  }

  /** Push the displayed text (value, mask and in-flight composition) into the text node. */
  private _syncTextNode(): void {
    this._textNode.text = this.model.renderedText;
  }

  private _caretRectWorld(): Rectangle {
    const layout = this._layout();
    const lineBox = this._lineBox(layout);
    const caret = this._caretRectLocal(layout, lineBox);

    return this._rectToWorld(new Rectangle(caret.x + this._textNode.x, caret.y + this._textNode.y, 1, lineBox));
  }

  /** Map a rect in widget-local space to world space through the global transform. */
  private _rectToWorld(rect: Rectangle): Rectangle {
    const transform = this.getGlobalTransform();

    this._scratchTopLeft.set(rect.x, rect.y).transform(transform);
    this._scratchBottomRight.set(rect.x + rect.width, rect.y + rect.height).transform(transform);

    const minX = Math.min(this._scratchTopLeft.x, this._scratchBottomRight.x);
    const minY = Math.min(this._scratchTopLeft.y, this._scratchBottomRight.y);
    const maxX = Math.max(this._scratchTopLeft.x, this._scratchBottomRight.x);
    const maxY = Math.max(this._scratchTopLeft.y, this._scratchBottomRight.y);

    return new Rectangle(minX, minY, maxX - minX, maxY - minY);
  }
}

/** One accepted channel change in an {@link InputCapture}. */
export interface CapturedChannelChange {
  readonly channel: number;
  readonly value: number;
}

/**
 * Owned snapshot of one accepted atomic channel batch, emitted by
 * {@link InputSystem.onCapture}. Safe to retain across later input and frames;
 * neither the record nor its channel entries alias the engine's journal.
 *
 * This reports raw channel changes, not gameplay press edges. A gamepad
 * button changing from 0.4 to 0.7 remains held; use its `onButtonDown` signal
 * or an action's `tick` view for native press semantics.
 */
export class InputCapture {
  /** Increasing native batch order within one InputSystem, never reset per frame. */
  public readonly sequence: number;
  /** All changed channels from this source event or gamepad poll, applied together. */
  public readonly channels: readonly CapturedChannelChange[];
  /** Mouse, touch and pen all use the native pointer channel pipeline. */
  public readonly device: 'keyboard' | 'pointer' | 'gamepad';
  /** Capture time in milliseconds on the owning platform's `now()` timeline. */
  public readonly capturedAt: number;
  /** Time JavaScript received the event or polled the device, on the same timeline. */
  public readonly receivedAt: number;
  /** `observed` means capture time was unavailable and equals receipt time. */
  public readonly timestampSource: 'platform' | 'observed';
  /** Engine-generated keyboard releases on focus loss, rather than a platform keyup. */
  public readonly synthetic: boolean;

  private constructor(
    sequence: number,
    channels: readonly CapturedChannelChange[],
    device: InputCapture['device'],
    capturedAt: number,
    receivedAt: number,
    timestampSource: InputCapture['timestampSource'],
    synthetic = false,
  ) {
    this.sequence = sequence;
    this.channels = channels.map(change => ({ channel: change.channel, value: change.value }));
    this.device = device;
    this.capturedAt = capturedAt;
    this.receivedAt = receivedAt;
    this.timestampSource = timestampSource;
    this.synthetic = synthetic;
  }

  /** @internal */
  public static _create(
    sequence: number,
    channels: readonly CapturedChannelChange[],
    device: InputCapture['device'],
    capturedAt: number,
    receivedAt: number,
    timestampSource: InputCapture['timestampSource'],
    synthetic = false,
  ): InputCapture {
    return new InputCapture(sequence, channels, device, capturedAt, receivedAt, timestampSource, synthetic);
  }
}

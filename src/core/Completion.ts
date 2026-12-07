/** The terminal result of a single execution. */
export type CompletionOutcome<T = void> =
  | { readonly status: 'completed'; readonly value: T }
  | { readonly status: 'cancelled' }
  | { readonly status: 'failed'; readonly error: unknown };

/** Observes a single execution. Once set, the outcome stays the same. */
export interface Completion<T = void> {
  readonly outcome: CompletionOutcome<T> | undefined;
}

/** Stops work owned by the caller. Cancelling settled work has no effect. */
export interface Cancelable {
  cancel(): void;
}

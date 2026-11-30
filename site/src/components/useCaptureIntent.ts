import { type AnchorHTMLAttributes, useEffect, useId, useRef, useSyncExternalStore } from 'react';

interface CaptureTarget {
  path: string;
  element: HTMLAnchorElement;
  owner: string;
}

let active: CaptureTarget | null = null;
const listeners = new Set<() => void>();

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);

  return () => listeners.delete(listener);
};

const read = (): CaptureTarget | null => active;
const serverSnapshot = (): null => null;

const publish = (target: CaptureTarget | null): void => {
  active = target;

  for (const listener of listeners) {
    listener();
  }
};

type IntentBindings = Pick<
  AnchorHTMLAttributes<HTMLAnchorElement>,
  'onPointerEnter' | 'onPointerLeave' | 'onFocus' | 'onBlur' | 'onKeyDown'
>;

/** Gallery and navigation share one delayed capture, so crossing rows cannot start a bank of movie downloads. */
export const useCaptureIntent = (
  delay = 180,
): {
  preview: CaptureTarget | null;
  bindPreview(path: string): IntentBindings;
  dismissPreview(): void;
} => {
  const ownerId = useId();
  const current = useSyncExternalStore(subscribe, read, serverSnapshot);
  const hoveredRef = useRef<CaptureTarget | null>(null);
  const focusedRef = useRef<CaptureTarget | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const preview = current?.owner === ownerId ? current : null;

  const cancelTimer = (): void => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const request = (target: CaptureTarget | null): void => {
    cancelTimer();

    if (active?.owner === ownerId && active.element === target?.element) {
      return;
    }

    if (active?.owner === ownerId) {
      publish(null);
    }

    if (target) {
      timerRef.current = setTimeout(() => {
        timerRef.current = null;

        if (target.element.isConnected && !document.hidden) {
          publish(target);
        }
      }, delay);
    }
  };

  const dismissPreview = (): void => {
    hoveredRef.current = null;
    focusedRef.current = null;
    cancelTimer();

    if (active?.owner === ownerId) {
      publish(null);
    }
  };

  useEffect(
    () => () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
      }

      if (active?.owner === ownerId) {
        publish(null);
      }
    },
    [ownerId],
  );

  useEffect(() => {
    if (!preview || typeof IntersectionObserver === 'undefined') {
      return;
    }

    const observer = new IntersectionObserver(entries => {
      if (!entries[0]?.isIntersecting && active === preview) {
        publish(null);
      }
    });
    observer.observe(preview.element);

    return () => observer.disconnect();
  }, [preview]);

  return {
    preview,
    dismissPreview,
    bindPreview: path => ({
      onPointerEnter: event => {
        if (event.pointerType === 'touch' || !window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
          return;
        }

        hoveredRef.current = { owner: ownerId, path, element: event.currentTarget };
        request(hoveredRef.current);
      },
      onPointerLeave: event => {
        if (hoveredRef.current?.element === event.currentTarget) {
          hoveredRef.current = null;
        }

        request(focusedRef.current);
      },
      onFocus: event => {
        if (event.currentTarget.matches(':focus-visible')) {
          focusedRef.current = { owner: ownerId, path, element: event.currentTarget };
          request(focusedRef.current);
        }
      },
      onBlur: event => {
        if (focusedRef.current?.element === event.currentTarget) {
          focusedRef.current = null;
        }

        request(hoveredRef.current);
      },
      onKeyDown: event => {
        if (event.key === 'Escape') {
          dismissPreview();
        }
      },
    }),
  };
};

import { type KeyboardEvent, type RefObject, useEffect } from 'react';

/** Closes an open `details` panel when the reader clicks or moves the focus elsewhere. Returns the Escape handler for it. */
export const usePopover = (panel: RefObject<HTMLDetailsElement | null>): ((event: KeyboardEvent<HTMLDetailsElement>) => void) => {
  useEffect(() => {
    const away = (event: Event): void => {
      const details = panel.current;

      if (details?.open && event.target instanceof Node && !details.contains(event.target)) {
        details.open = false;
      }
    };

    document.addEventListener('pointerdown', away);
    document.addEventListener('focusin', away);

    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('focusin', away);
    };
  }, [panel]);

  return event => {
    const details = event.currentTarget;

    if (event.key === 'Escape' && details.open) {
      event.stopPropagation();
      details.open = false;
      details.querySelector('summary')?.focus();
    }
  };
};

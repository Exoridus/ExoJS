/** Native EditContext transports may use an ordinary focusable div. */
export const isPreviewEditingTarget = (target: HTMLElement | null): boolean => {
  if (!target) {
    return false;
  }

  return (
    Boolean(target.closest('input, textarea, select, [role="textbox"], [contenteditable]:not([contenteditable="false"])')) ||
    ('editContext' in target && Boolean(target.editContext))
  );
};

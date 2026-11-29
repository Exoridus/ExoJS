/** Closed mobile sheets remain mounted; only a visible modal owns keyboard shortcuts. */
export const hasVisibleModal = (): boolean =>
  [...document.querySelectorAll<HTMLElement>('dialog[open], [aria-modal="true"]')].some(
    modal =>
      !modal.closest('[hidden], [inert], [aria-hidden="true"]') &&
      modal.getClientRects().length > 0 &&
      getComputedStyle(modal).visibility !== 'hidden',
  );

export const isGlobalSearchShortcut = (event: KeyboardEvent): boolean => {
  if (event.defaultPrevented || event.isComposing || event.altKey) {
    return false;
  }

  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    return true;
  }

  const target = event.target instanceof Element ? event.target : null;

  return (
    event.key === '/' &&
    !event.ctrlKey &&
    !event.metaKey &&
    !target?.closest('input, textarea, select, [contenteditable], [role="textbox"], .monaco-editor')
  );
};

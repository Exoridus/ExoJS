/** Centers a row in its scrolling sidebar. The list then starts with a whole row below the pinned section heading. */
export const revealSidebarRow = (sidebar: HTMLElement, row: HTMLElement): void => {
  const top = sidebar.getBoundingClientRect().top - sidebar.scrollTop;
  const offset = (element: HTMLElement): number => element.getBoundingClientRect().top - top;
  const section = row.closest<HTMLElement>('.side-section');
  const heading = section?.querySelector<HTMLElement>('h2');
  const pinned = heading ? heading.offsetHeight + (parseFloat(getComputedStyle(heading).top) || 0) : 0;
  const start = offset(row) - (sidebar.clientHeight + pinned - row.offsetHeight) / 2;

  if (start <= 0) {
    return;
  }

  const first = Array.from(section?.querySelectorAll<HTMLElement>('a') ?? []).find(link => offset(link) - pinned >= start);
  sidebar.scrollTop = first ? offset(first) - pinned : start;
};

export interface ApiNavigationItem {
  id: string;
  title: string;
  exports?: { name: string; anchor: string }[];
}

/** Only safe, version-local symbol IDs are accepted; never inject fetched HTML. */
export const parseApiNavigation = (value: unknown): ApiNavigationItem[] | null => {
  if (!Array.isArray(value)) {
    return null;
  }

  const seen = new Set<string>();

  for (const item of value) {
    if (
      !item ||
      typeof item !== 'object' ||
      typeof item.id !== 'string' ||
      !/^[a-z0-9][a-z0-9-]*$/.test(item.id) ||
      typeof item.title !== 'string' ||
      (item.exports !== undefined &&
        (!Array.isArray(item.exports) ||
          item.exports.some(
            (entry: unknown) =>
              !entry ||
              typeof entry !== 'object' ||
              !('name' in entry) ||
              typeof entry.name !== 'string' ||
              !('anchor' in entry) ||
              typeof entry.anchor !== 'string' ||
              !/^[a-z0-9_-]+$/.test(entry.anchor),
          ))) ||
      seen.has(item.id)
    ) {
      return null;
    }

    seen.add(item.id);
  }

  return value as ApiNavigationItem[];
};

export const appendApiNavigation = (list: HTMLUListElement, items: readonly ApiNavigationItem[], base: string, active: string): void => {
  const fragment = document.createDocumentFragment();

  for (const [index, item] of items.entries()) {
    const li = document.createElement('li');
    const link = document.createElement('a');
    link.href = `${base + item.id}/`;
    link.className = 'side-link indexed';
    link.dataset.active = String(item.id === active);

    if (item.id === active) {
      link.setAttribute('aria-current', 'page');
    }

    const number = document.createElement('span');
    number.className = 'num';
    number.textContent = String(index + 1).padStart(2, '0');
    const title = document.createElement('span');
    title.textContent = item.title;
    link.append(number, title);
    li.append(link);
    fragment.append(li);
  }

  list.replaceChildren(fragment);
};

/** First overload keeps a stable name anchor; subsequent overloads get a numeric suffix. */
export const apiMemberAnchor = (section: string, names: readonly string[], index: number): string => {
  const clean = (name: string): string =>
    name
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-|-$/g, '') || 'member';
  const name = clean(names[index] ?? 'member');
  const occurrence = names.slice(0, index).filter(previous => clean(previous) === name).length + 1;

  return `${section}-${name}${occurrence > 1 ? `-${occurrence}` : ''}`;
};

/** A grouped export has its own anchor but does not need a duplicate sidebar entry. */
export const findApiTarget = (items: readonly ApiNavigationItem[], query: string): { path: string; title: string } | null => {
  const lower = query.toLowerCase();

  for (const exact of [true, false]) {
    const matches = (name: string): boolean => (exact ? name === query : name.toLowerCase() === lower);
    const page = items.find(item => matches(item.title));

    if (page) {
      return { path: `${page.id}/`, title: page.title };
    }

    for (const item of items) {
      const match = item.exports?.find(entry => matches(entry.name));

      if (match) {
        return { path: `${item.id}/#${match.anchor}`, title: match.name };
      }
    }
  }

  return null;
};

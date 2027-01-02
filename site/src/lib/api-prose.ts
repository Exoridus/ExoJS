export type InlineRun =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'code'; readonly text: string }
  | { readonly kind: 'strong'; readonly text: string }
  | { readonly kind: 'link'; readonly text: string; readonly href: string };

export interface ProseParagraph {
  readonly runs: readonly InlineRun[];
}

const SAFE_HREF = /^(?:https?:\/\/|\/|#)/i;

const INLINE_PATTERN = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|\[([^\]\n]+)\]\(([^)\s]+)\)/g;

/** Parse inline Markdown (`code`, **strong**, safe [text](href)) into typed runs without HTML injection. */
export const parseInlineProse = (text: string): InlineRun[] => {
  const runs: InlineRun[] = [];
  let cursor = 0;

  const pushText = (chunk: string): void => {
    const previous = runs.at(-1);

    if (previous?.kind === 'text') {
      runs[runs.length - 1] = { kind: 'text', text: previous.text + chunk };
    } else if (chunk) {
      runs.push({ kind: 'text', text: chunk });
    }
  };

  for (const match of text.matchAll(INLINE_PATTERN)) {
    const start = match.index ?? 0;

    if (start > cursor) {
      pushText(text.slice(cursor, start));
    }

    const [, codeText, strongText, linkLabel, linkHref] = match;

    if (codeText !== undefined) {
      runs.push({ kind: 'code', text: codeText });
    } else if (strongText !== undefined) {
      runs.push({ kind: 'strong', text: strongText });
    } else if (linkLabel !== undefined && linkHref !== undefined && SAFE_HREF.test(linkHref)) {
      runs.push({ kind: 'link', text: linkLabel, href: linkHref });
    } else {
      pushText(match[0]);
    }

    cursor = start + match[0].length;
  }

  if (cursor < text.length) {
    pushText(text.slice(cursor));
  }

  return runs;
};

/**
 * Split TSDoc summary text into readable paragraphs and parse inline Markdown runs.
 * Splits on blank lines and also breaks before sentence-leading **Lead-in** headings
 * inside flattened single-line TypeDoc summaries.
 */
export const parseApiProse = (source: string): ProseParagraph[] => {
  const trimmed = source.trim();

  if (!trimmed) {
    return [];
  }

  const rawBlocks = trimmed
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .flatMap(block => block.split(/(?<=[.!?])\s+(?=\*\*[^*\n]+\*\*)/))
    .map(block => block.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  return rawBlocks.map(block => ({ runs: parseInlineProse(block) }));
};

/** Strip inline Markdown punctuation for plain-text excerpts, tooltips, and meta descriptions. */
export const stripInlineMarkdown = (value: string): string =>
  value
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/\[([^\]\n]+)\]\([^)\s]+\)/g, '$1');

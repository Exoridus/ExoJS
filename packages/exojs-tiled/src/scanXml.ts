// XML 1.0 Fifth Edition, without DTDs or namespace processing.
// https://www.w3.org/TR/xml/ (Char, Name, XMLDecl, CharRef and AttValue)
interface XmlSink {
  open(name: string, attributes: Record<string, string>): void;
  close(): void;
  text(value: string): void;
}

const START =
  ':A-Z_a-z\\u00c0-\\u00d6\\u00d8-\\u00f6\\u00f8-\\u02ff\\u0370-\\u037d\\u037f-\\u1fff\\u200c\\u200d\\u2070-\\u218f\\u2c00-\\u2fef\\u3001-\\ud7ff\\uf900-\\ufdcf\\ufdf0-\\ufffd\\u{10000}-\\u{effff}';
// Match at most one code point past the limit. An unbounded Unicode repetition
// can exhaust the engine's regexp stack on a long run of astral characters.
// eslint-disable-next-line no-misleading-character-class -- XML NameChar explicitly lists combining marks and joiners as independent characters.
const NAME = new RegExp(`[${START}][${START}\\-.0-9\\u00b7\\u0300-\\u036f\\u203f\\u2040]{0,4096}`, 'uy');
const SPACE = /[ \t\n]+/y;
const DECLARATION =
  // eslint-disable-next-line security/detect-unsafe-regex -- sticky, ordered fields separated by mandatory literal keywords, no repeated groups.
  /<\?xml[ \t\n]+version[ \t\n]*=[ \t\n]*(?:"1\.0"|'1\.0')(?:[ \t\n]+encoding[ \t\n]*=[ \t\n]*(?:"[A-Za-z][A-Za-z0-9._-]*"|'[A-Za-z][A-Za-z0-9._-]*'))?(?:[ \t\n]+standalone[ \t\n]*=[ \t\n]*(?:"(?:yes|no)"|'(?:yes|no)'))?[ \t\n]*\?>/y;
// eslint-disable-next-line security/detect-unsafe-regex -- a single negated XML Char class including unpaired surrogates, no repetition.
const ILLEGAL = /[^\t\n\r\u{20}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/u;
const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const REFERENCE = /&(?:#([0-9]+)|#x([0-9A-Fa-f]+)|(amp|lt|gt|quot|apos));/y;

// Bound temporary storage even for a document made entirely of line breaks.
// Keep CRLF together. Attribute literals normalize before references are expanded.
const normalize = (text: string, attribute = false): string => {
  if (attribute ? !/[\t\n]/.test(text) : !text.includes('\r')) {
    return text;
  }

  let out = '';
  let start = 0;

  while (start < text.length) {
    let end = start + 32768;

    if (text[end - 1] === '\r' && text[end] === '\n') {
      end++;
    }

    const part = text.slice(start, end);
    // Join each batch into a flat string. A global replace may retain one node per match.
    const pieces = part.split(attribute ? /[\t\n]/ : /\r\n?/);
    out += pieces.join(attribute ? ' ' : '\n');
    start = end;
  }

  return out;
};

export const scanXml = (input: string, sink: XmlSink): void => {
  if (input.length > 32 * 1024 * 1024) {
    throw new Error('XML document exceeds 32 Mi characters');
  }

  const source = normalize(input.charCodeAt(0) === 0xfeff ? input.slice(1) : input);
  let at = 0;
  const names: string[] = [];
  let totalAttributes = 0;
  let elements = 0;
  let references = 0;
  let fragments = 0;

  const fail = (message: string, offset = at): never => {
    let line = 1;
    let start = 0;

    for (let i = 0; i < offset; i++) {
      if (source[i] === '\n') {
        line++;
        start = i + 1;
      }
    }

    throw new Error(`${message.slice(0, 160)} at line ${line}, column ${offset - start + 1}`);
  };

  const illegal = ILLEGAL.exec(source);

  if (illegal) {
    fail('illegal XML character', illegal.index);
  }

  const match = (pattern: RegExp): string => {
    pattern.lastIndex = at;
    const found = pattern.exec(source)?.[0] ?? '';

    if (pattern === NAME && found.length > 4096) {
      fail('XML name exceeds 4096 characters');
    }

    at += found.length;

    return found;
  };

  const until = (end: string, what: string): string => {
    const stop = source.indexOf(end, at);

    if (stop === -1) {
      fail(`unterminated ${what}`);
    }

    const value = source.slice(at, stop);
    at = stop + end.length;

    return value;
  };

  const decode = (raw: string, start: number): string => {
    let from = 0;
    let out = '';

    for (let next = raw.indexOf('&'); next !== -1; next = raw.indexOf('&', from)) {
      if (++references > 1_000_000) {
        fail('too many XML references', start + next);
      }

      REFERENCE.lastIndex = next;
      const found = REFERENCE.exec(raw);

      if (!found) {
        return fail('unknown or malformed entity', start + next);
      }

      const [whole, decimal, hex, name] = found;
      let value: string | undefined;

      if (name === undefined) {
        const code = Number.parseInt(decimal ?? hex ?? '0', decimal === undefined ? 16 : 10);
        value = code <= 0x10ffff ? String.fromCodePoint(code) : undefined;
      } else {
        value = ENTITIES[name];
      }

      if (value === undefined || ILLEGAL.test(value)) {
        fail('illegal character reference', start + next);
      }

      out += raw.slice(from, next) + value;
      from = next + whole.length;
    }

    return out + raw.slice(from);
  };

  const text = (value: string): void => {
    if (++fragments > 1_000_000) {
      fail('too many XML text fragments');
    }

    sink.text(value);
  };

  const readAttributes = (name: string): Record<string, string> => {
    let count = 0;
    const attributes = Object.create(null) as Record<string, string>;

    for (;;) {
      const spaced = match(SPACE) !== '';

      if (source[at] === '>' || source.startsWith('/>', at)) {
        break;
      }

      if (++count > 1024 || ++totalAttributes > 1_000_000) {
        fail('too many XML attributes');
      }

      const key = spaced ? match(NAME) : '';
      match(SPACE);

      if (key === '' || source[at] !== '=') {
        fail(`malformed attribute in <${name}>`);
      }

      at++;
      match(SPACE);
      const quote = source[at];

      if (quote !== '"' && quote !== "'") {
        return fail(`unquoted attribute "${key}"`);
      }

      at++;
      const start = at;
      const raw = until(quote, 'attribute');

      if (raw.includes('<') || key in attributes) {
        fail(`"<" in, or duplicate, attribute "${key}"`);
      }

      // Literal white space becomes a space; character references to it survive.
      attributes[key] = decode(normalize(raw, true), start);
    }

    return attributes;
  };

  const open = (): void => {
    at++;
    const name = match(NAME);

    if (name === '') {
      fail('expected an element name');
    }

    if (names.length === 0 && elements > 0) {
      fail('more than one root element');
    }

    if (++elements > 500_000 || names.length >= 128) {
      fail('XML element count or nesting limit exceeded');
    }

    const attributes = readAttributes(name);
    sink.open(name, attributes);

    if (source[at] === '/') {
      at += 2;
      sink.close();
    } else {
      at++;
      names.push(name);
    }
  };

  const close = (): void => {
    at += 2;
    const name = match(NAME);
    match(SPACE);

    if (name === '' || names.pop() !== name || source[at] !== '>') {
      fail(`mismatched end tag "${name}"`);
    }

    at++;
    sink.close();
  };

  const instruction = (): void => {
    at += 2;
    const target = match(NAME);

    if (target === '' || target.toLowerCase() === 'xml') {
      fail('invalid processing instruction or misplaced XML declaration');
    }

    if (!source.startsWith('?>', at) && match(SPACE) === '') {
      fail('invalid processing instruction');
    }

    until('?>', 'processing instruction');
  };

  const readText = (): void => {
    const next = source.indexOf('<', at);
    const raw = source.slice(at, next === -1 ? source.length : next);

    if (names.length === 0) {
      if (/[^ \t\n]/.test(raw)) {
        fail('text outside the root element');
      }
    } else {
      if (raw.includes(']]>')) {
        fail('"]]>" in text');
      }

      text(decode(raw, at));
    }

    at += raw.length;
  };

  match(DECLARATION);

  while (at < source.length) {
    if (source[at] !== '<') {
      readText();
    } else if (source.startsWith('<!--', at)) {
      at += 4;
      const body = until('--', 'comment');

      if (source[at] !== '>') {
        fail(`"--" inside a comment after ${body.length} characters`);
      }

      at++;
    } else if (source.startsWith('<![CDATA[', at)) {
      if (names.length === 0) {
        fail('CDATA outside the root element');
      }

      at += 9;
      text(until(']]>', 'CDATA section'));
    } else if (source.startsWith('<!', at)) {
      fail('XML document types and entity declarations are not supported');
    } else if (source.startsWith('<?', at)) {
      instruction();
    } else if (source[at + 1] === '/') {
      close();
    } else {
      open();
    }
  }

  if (names.length > 0) {
    fail(`<${names.at(-1) ?? ''}> is not closed`);
  }

  if (elements === 0) {
    fail('missing root element');
  }
};

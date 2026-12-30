/** Mask comments without moving offsets in the original text. Only WGSL nests block comments. */
export const maskShaderComments = (source: string, nested = true): string => {
  if (!source.includes('/*')) {
    return source.replaceAll(/\/\/[^\r\n]*/g, match => ' '.repeat(match.length));
  }

  let depth = 0;
  let line = false;
  let result = '';

  for (let i = 0; i < source.length; i++) {
    const c = source[i],
      next = source[i + 1];

    if (c === '\n' || c === '\r') {
      line = false;
      result += c;
      continue;
    }

    if (!line) {
      if (!depth && c === '/' && next === '/') {
        line = true;
      } else if ((!depth || nested) && c === '/' && next === '*') {
        depth++;
        i++;
        result += '  ';
        continue;
      } else if (depth && c === '*' && next === '/') {
        depth--;
        i++;
        result += '  ';
        continue;
      }
    }

    result += line || depth ? ' ' : c;
  }

  return result;
};

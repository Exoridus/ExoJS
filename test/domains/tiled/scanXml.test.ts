import { describe, expect, it } from 'vitest';

import { readTiledXml } from '../../../src/importers/tiled/tiledXml';
import { TiledFormatError } from '../../../src/importers/tiled/validate';

const read = (xml: string) => readTiledXml(xml, 'level.tmx', 'map');

describe('Tiled XML 1.0 reader', () => {
  it('normalizes literals before decoding references and preserves mixed property text', () => {
    const xml =
      `\uFEFF<?xml version = "1.0" encoding="UTF-8" standalone='yes'?>\r\n` +
      `<?xml-stylesheet href="ignored"?> <!-- before -->` +
      `<map xmlns="urn:tiled" xmlns:x="urn:extra" x:width="7" __proto__="ignored" constructor="ignored">` +
      `<x:layer/><𐀀·é/><properties><property name="A\r\nB\t&#9;&#10;&#13;">` +
      `日本\r\n<!-- omit -->&amp;lt;<?p?>&lt;&gt;&quot;&apos;<![CDATA[<&\r]]>` +
      `&#x1F600;&#${'0'.repeat(100)}65;&#x10ffff;</property></properties></map ><?after?>`;

    expect(read(xml)).toMatchObject({
      layers: [],
      properties: [{ name: 'A B \t\n\r', value: '日本\n&lt;<>"\'<&\n😀A\u{10FFFF}' }],
    });
    expect(read(xml)).not.toHaveProperty('width');
    expect(() => read('<x:map/>')).toThrow('expected <map>');
  });

  it('does not split CRLF at a normalization boundary', () => {
    const prefix = '<map><properties><property name="p">';
    const spaces = ' '.repeat(32767 - prefix.length);
    expect(read(`${prefix + spaces}\r\nX</property></properties></map>`)).toMatchObject({ properties: [{ value: `${spaces}\nX` }] });
  });

  it.each([
    '',
    '\uFEFF\uFEFF<map/>',
    '<map/>x',
    'x<map/>',
    '<map/><map/>',
    '<map>',
    '<map></Map>',
    '<map><a></map>',
    '<map><1a/></map>',
    '<map><\u{F0000}/></map>',
    '<map a=b/>',
    '<map a="1"b="2"/>',
    '<map a="1" a="2"/>',
    '<map __proto__="1" __proto__="2"/>',
    '<map a="<"/>',
    '<map a="bad/>',
    '<map>]]></map>',
    '<map><![CDATA[x</map>',
    '<![CDATA[]]><map/>',
    '<map><!--x--y--></map>',
    '<map><!--x---></map>',
    '<map><!--\u0000--></map>',
    '<map>\uD800a</map>',
    '<map a="\uDC00"/>',
    '<map><?p \uFFFE?></map>',
    '<map><?p!?></map>',
    '<??> <map/>',
    '<?XmL?><map/>',
    '<?xml version="1.1"?><map/>',
    ' <?xml version="1.0"?><map/>',
    '<?xml encoding="UTF-8" version="1.0"?><map/>',
    '<?xml version="1.0" standalone="true"?><map/>',
    '<map><?xml version="1.0"?></map>',
    '<map>&#X41;</map>',
    '<map>&#x;</map>',
    '<map>&amp</map>',
    '<map>&constructor;</map>',
    '<map>&#0;</map>',
    '<map>&#xDFFF;</map>',
    '<map>&#xFFFF;</map>',
    '<map>&#x110000;</map>',
    '<map>&#999999999999999999999;</map>',
    '<!ENTITY x SYSTEM "file:///x"><map/>',
  ])('rejects malformed or unsupported XML with its source and path (%#)', xml => {
    expect(() => read(xml)).toThrow(expect.objectContaining({ name: TiledFormatError.name, source: 'level.tmx', path: 'map' }));
  });

  it('locates invalid references in external documents without echoing their contents', () => {
    for (const kind of ['template', 'tileset'] as const) {
      expect(() => readTiledXml(`<${kind}\r\n a="&oops;"/>`, 'other', kind)).toThrow(
        `Invalid Tiled data in "other" at ${kind}: unknown or malformed entity at line 2, column 5`,
      );
    }
  });

  it('bounds astral names during matching and counts UTF-16 units', () => {
    expect(() => read(`<map><${'𐀀'.repeat(2048)}/></map>`)).not.toThrow();
    expect(() => read(`<map><${'𐀀'.repeat(2049)}/></map>`)).toThrow('XML name exceeds 4096');
    expect(() => read(`<${'𐀀'.repeat(16_777_214)}/>`)).toThrow('XML name exceeds 4096 characters at line 1, column 2');
  });

  it('bounds names, attribute fan-out, element depth and point expansion', () => {
    const attrs = Array.from({ length: 1024 }, (_, i) => ` a${i}=""`).join('');
    expect(() => read(`<map${attrs}/>`)).not.toThrow();
    expect(() => read(`<map${attrs} extra=""/>`)).toThrow('too many XML attributes');
    expect(() => read(`<map ${'a'.repeat(4097)}=""/>`)).toThrow('XML name');
    expect(() => read(`<map>${'<x>'.repeat(126)}<x/>${'</x>'.repeat(126)}</map>`)).not.toThrow();
    expect(() => read(`<map>${'<x>'.repeat(127)}<x/>`)).toThrow('nesting limit');
    expect(() => read(`<map><polygon points="${'1,1 '.repeat(500001)}"/></map>`)).toThrow('points');
  });
});

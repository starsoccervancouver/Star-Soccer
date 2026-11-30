import fontkit from '@pdf-lib/fontkit';
import {createHash} from 'node:crypto';

// The browser can use its operating system fonts. A Worker has no system fonts.
// These two immutable GNU Unifont files cover the basic and supplementary ranges.
// Only fixed public font URLs are requested; no player text goes to the font host.
const typefaces = [
  {name: 'unifont', size: 12452236, sha: '9282b6eff54eeca2e7f58c9a40a91049bd219f3e6a45fbee8eba013379b9af3a'},
  {name: 'unifont_upper', size: 13341192, sha: '2c7035286fe16270c0c75b9de708c680fac3732dba5f85f9cce5c33f095c871c'}
];
const loaded = new Map();

async function fontBytes(index) {
  if (loaded.has(index)) return loaded.get(index);
  const font = typefaces[index];
  const url = 'https://unifoundry.com/pub/unifont/unifont-15.0.06/font-builds/' + font.name + '-15.0.06.ttf';
  let bytes;
  try {
    const res = await fetch(url, {redirect: 'manual', signal: AbortSignal.timeout(10000), cf: {cacheEverything: true, cacheTtl: 2592000}});
    if (!res.ok) throw Error();
    bytes = new Uint8Array(await res.arrayBuffer());
  } catch {throw Error('REPORT_FONT_UNAVAILABLE');}
  if (bytes.byteLength !== font.size || createHash('sha256').update(bytes).digest('hex') !== font.sha)
    throw Error('REPORT_FONT_UNAVAILABLE');
  loaded.set(index, bytes);
  return bytes;
}

const plane = c => c.codePointAt(0) > 0xffff ? 1 : 0;

export async function prepareReportFonts(doc, text) {
  doc.registerFontkit(fontkit);
  const fonts = new Map();
  for (const index of new Set(Array.from(text, plane))) {
    const font = await doc.embedFont(await fontBytes(index), {subset: true});
    const available = new Set(font.getCharacterSet());
    if (Array.from(text).some(c => plane(c) === index && !available.has(c.codePointAt(0))))
      throw Error('REPORT_FONT_UNSUPPORTED');
    fonts.set(index, font);
  }
  function runs(line) {
    const chunks = [];
    for (const c of line) {
      const font = fonts.get(plane(c));
      const last = chunks[chunks.length - 1];
      if (last?.font === font) last.text += c;
      else chunks.push({font, text: c});
    }
    return chunks;
  }
  return {
    width(line, style) {
      return runs(line).reduce((width, run) => width + run.font.widthOfTextAtSize(run.text, style.size), 0);
    },
    draw(page, line, style, x, y) {
      for (const run of runs(line)) {
        page.drawText(run.text, {font: run.font, size: style.size, color: style.color, x, y});
        x += run.font.widthOfTextAtSize(run.text, style.size);
      }
    }
  };
}

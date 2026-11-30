import {
  PDFHexString, beginText, endText, popGraphicsState, pushGraphicsState,
  setFontAndSize, setTextMatrix, showText
} from 'pdf-lib';

// The PDF's standard fonts have no glyphs for many names. Use the device's shaping
// and fallback fonts for those lines, keeping a Unicode map for selection and search.
let measuringCanvas;
function fontString(style) {
  return (style.bold ? 'bold ' : '') + style.size + 'px system-ui, sans-serif';
}

export function systemTextWidth(text, style) {
  measuringCanvas ||= document.createElement('canvas').getContext('2d');
  measuringCanvas.font = fontString(style);
  return measuringCanvas.measureText(text).width;
}

function utf16Hex(text) {
  let hex = '';
  for (let i = 0; i < text.length; ++i) hex += text.charCodeAt(i).toString(16).padStart(4, '0');
  return hex;
}

function codeHex(code) {
  return code.toString(16).padStart(2, '0');
}

function unicodeMap(spans) {
  const rows = spans.map((span, i) => '<' + codeHex(i + 1) + '> <' + utf16Hex(span) + '>');
  const blocks = [];
  for (let i = 0; i < rows.length; i += 100) {
    const block = rows.slice(i, i + 100);
    blocks.push(block.length + ' beginbfchar', ...block, 'endbfchar');
  }
  return [
    '/CIDInit /ProcSet findresource begin', '12 dict begin', 'begincmap',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
    '/CMapName /ReportUnicode def', '/CMapType 2 def',
    '1 begincodespacerange', '<00> <FF>', 'endcodespacerange',
    ...blocks, 'endcmap', 'CMapName currentdict /CMap defineresource pop', 'end', 'end'
  ].join('\n');
}

const compact = number => Number(number.toFixed(4));

export async function drawSystemText(doc, page, text, style, x, y) {
  const width = systemTextWidth(text, style);
  const metrics = measuringCanvas.measureText(text);
  const left = Math.min(-2, -metrics.actualBoundingBoxLeft - 2);
  const ascent = Math.max(style.size, metrics.actualBoundingBoxAscent) + 2;
  const descent = Math.max(style.size / 3, metrics.actualBoundingBoxDescent) + 2;
  const right = Math.max(width, metrics.actualBoundingBoxRight) + 2;
  const canvas = document.createElement('canvas');
  const scale = 3;
  canvas.width = Math.ceil((right - left) * scale);
  canvas.height = Math.ceil((ascent + descent) * scale);
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  ctx.font = fontString(style);
  ctx.textAlign = 'left';
  ctx.fillStyle = 'rgb(' + [style.color.red, style.color.green, style.color.blue]
    .map(value => Math.round(value * 255)).join(',') + ')';
  ctx.fillText(text, -left, ascent);
  const png = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
  if (!png) throw new Error('Unable to render the report text.');
  const image = await doc.embedPng(await png.arrayBuffer());

  const em = 1000 / style.size;
  const imageWidth = compact(canvas.width / scale * em);
  const imageHeight = compact(canvas.height / scale * em);
  const imageLeft = compact(left * em);
  const imageBottom = compact(ascent * em - imageHeight);
  // One shared, already-shaped image is split into adjacent glyph regions. The
  // PDF contains just one rendering of the text, including joins, accents and emoji.
  const points = Array.from(text);
  const groupSize = Math.max(1, Math.ceil(points.length / 240));
  const spans = [];
  for (let i = 0; i < points.length; i += groupSize) spans.push(points.slice(i, i + groupSize).join(''));
  const procs = {}, names = [], widths = [];
  let prefix = '', pos = 0;
  const stream = value => doc.context.register(doc.context.flateStream(value));
  for (const [i, span] of spans.entries()) {
    prefix += span;
    const end = compact(Math.max(pos, ctx.measureText(prefix).width * em));
    const advance = compact(end - pos);
    const start = i === 0 ? imageLeft : 0;
    const clipEnd = i === spans.length - 1 ? imageLeft + imageWidth - pos : advance;
    const glyph = 'g' + (i + 1);
    names.push(glyph);
    widths.push(advance);
    procs[glyph] = stream([
      advance + ' 0 d0', 'q',
      [start, imageBottom, compact(clipEnd - start), imageHeight, 're W n'].join(' '),
      [imageWidth, 0, 0, imageHeight, compact(imageLeft - pos), imageBottom, 'cm /Ink Do'].join(' '),
      'Q'
    ].join('\n'));
    pos = end;
  }
  const typeface = doc.context.register(doc.context.obj({
    Type: 'Font', Subtype: 'Type3', FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
    FontBBox: [imageLeft, imageBottom, imageLeft + imageWidth, imageBottom + imageHeight],
    Encoding: {Type: 'Encoding', Differences: [1, ...names]},
    FirstChar: 1, LastChar: spans.length, Widths: widths, CharProcs: procs,
    Resources: {XObject: {Ink: image.ref}}, ToUnicode: stream(unicodeMap(spans))
  }));
  const resource = page.node.newFontDictionary('SystemText', typeface);
  const encoded = spans.map((_, i) => codeHex(i + 1)).join('');
  page.pushOperators(pushGraphicsState(), beginText(), setFontAndSize(resource, style.size),
    setTextMatrix(1, 0, 0, 1, x, y), showText(PDFHexString.of(encoded)), endText(), popGraphicsState());
}

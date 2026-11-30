import {PDFDocument, StandardFonts, rgb} from 'pdf-lib';
import {systemTextPainter, systemTextWidth} from './parent-report-system-text.mjs';

const letter = [612, 792];
const margin = 48;
const measure = letter[0] - 2 * margin;
const ink = rgb(0.09, 0.15, 0.23);
const blue = rgb(0.06, 0.24, 0.51);
const regular = {size: 12, leading: 18, color: ink};
const label = {size: 14, leading: 20, bold: true, color: blue};
const name = {size: 27, leading: 34, bold: true, color: ink};
const brand = {size: 13, leading: 18, bold: true, color: rgb(1, 1, 1)};
const sectionHeadings = ['Match observations', 'Strengths', 'Training priority', 'Next-game progress'];

export function parentReportFilename(playerName) {
  const name = Array.from(playerName.normalize('NFC')
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu, ' ').replace(/\s+/gu, ' ').trim())
    .slice(0, 80).join('').replace(/[. ]+$/u, '') || 'Player';
  return name + ' - Parent match report.pdf';
}

function wrapLines(text, widthOf) {
  const lines = [];
  for (const paragraph of text.replace(/\r\n?/g, '\n').split('\n')) {
    let line = '';
    for (const word of paragraph.trim().split(/\s+/u)) {
      const joined = line ? line + ' ' + word : word;
      if (widthOf(joined) <= measure) {
        line = joined;
        continue;
      }
      if (line) lines.push(line);
      line = '';
      if (widthOf(word) <= measure) {
        line = word;
        continue;
      }
      const parts = globalThis.Intl?.Segmenter
        ? Array.from(new Intl.Segmenter(undefined, {granularity: 'grapheme'}).segment(word), part => part.segment)
        : Array.from(word);
      for (const part of parts) {
        if (line && widthOf(line + part) > measure) {
          lines.push(line);
          line = '';
        }
        line += part;
      }
    }
    lines.push(line);
  }
  return lines;
}

// Accept only the contents of the reviewed report. The generator never receives the player card.
export async function createParentReportPdf({playerName, sections}, prepareFallback) {
  if (typeof playerName !== 'string' || !playerName.trim() || !Array.isArray(sections) ||
      sections.length !== sectionHeadings.length || sectionHeadings.some((heading, index) =>
        sections[index]?.heading !== heading || typeof sections[index].text !== 'string')) {
    throw new Error('The parent report is incomplete.');
  }

  const doc = await PDFDocument.create({updateMetadata: false});
  const fonts = {
    regular: await doc.embedFont(StandardFonts.Helvetica),
    bold: await doc.embedFont(StandardFonts.HelveticaBold)
  };
  const westernCharacters = new Set(fonts.regular.getCharacterSet());
  const native = text => Array.from(text).every(char => westernCharacters.has(char.codePointAt(0)));
  const text = [playerName, ...sections.map(section => section.text)].join(' ').replace(/\s/gu, ' ');
  const fallback = prepareFallback && !native(text)
    ? await prepareFallback(doc, text)
    : {width: systemTextWidth, draw: systemTextPainter(doc)};
  const fontFor = style => style.bold ? fonts.bold : fonts.regular;
  const linesFor = (text, style) => wrapLines(text, value => native(value)
    ? fontFor(style).widthOfTextAtSize(value, style.size)
    : fallback.width(value, style));

  let page = doc.addPage(letter);
  let y = letter[1] - margin;
  function makeRoom(height) {
    if (y - height >= margin) return;
    page = doc.addPage(letter);
    y = letter[1] - margin;
  }
  function draw(line, style) {
    makeRoom(style.leading);
    if (line) {
      if (native(line)) {
        page.drawText(line, {x: margin, y: y - style.size, size: style.size, color: style.color, font: fontFor(style)});
      } else {
        fallback.draw(page, line, style, margin, y - style.size);
      }
    }
    y -= style.leading;
  }

  page.drawRectangle({x: 0, y: letter[1] - 64, width: letter[0], height: 64, color: rgb(0.05, 0.12, 0.23)});
  y = letter[1] - 23;
  draw('Star Soccer · Player development', brand);
  y = letter[1] - 92;
  for (const line of linesFor(playerName, name)) draw(line, name);
  y -= 13;
  for (const section of sections) {
    const body = linesFor(section.text, regular);
    makeRoom(label.leading + 5 + regular.leading * Math.min(2, body.length));
    draw(section.heading, label);
    y -= 5;
    for (const line of body) draw(line, regular);
    y -= 22;
  }
  return new Blob([await doc.save()], {type: 'application/pdf'});
}

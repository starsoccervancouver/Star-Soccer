export const parentNoteField = 'Parent email notes';
export const isMailId = value => typeof value === 'string' && /^[a-f0-9]{10,32}$/i.test(value);
const stamp = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
const privateText = /(?:https?:\/\/|www\.|[^\s@]+@[^\s@]+|\d[\d(). +\-]{5,}\d|\b(?:password|passcode|security (?:answer|question)|bank|routing|interac|e[- ]?transfer|deposit|refund|receipt|invoice|payment|paid|credit card|medical|diagnos\w*|medicat\w*|allerg\w*|inhaler|injur\w*|asthma|diabet\w*|adhd|autis\w*|prescription|birthdate|date of birth|health (?:card|condition))\b|[$£€])/i;
const routine = /^(?:(?:hi|hey|hello|ok(?:ay)?|yes|no|sure|great|perfect|sounds good|received|thanks(?: so much| a lot)?|thank you(?: so much)?|see you(?: then| there)?|cheers|regards|best|n\/a|none|no (?:notes|questions)|nothing to add)[\s!,.]*)+$/i;
export function safePassage(value) {
  if (typeof value !== 'string') return '';
  const current = value.split(/(?:^|\n)\s*(?:--\s*$|sent from my\b|(?:best|kind regards|cheers|sincerely),?\s*$|On [^\n]{1,320} wrote:|[- ]*(?:forwarded message|original message)[- ]*|>)/im)[0];
  const sentences = current.split(/\r?\n|(?<=[.!?])\s+/)
    .map(s=>s.replace(/,\s*(?:and\s+)?how (?:to pay|(?:do|can|should) (?:I|we) pay)\b.*$/i,'').trim())
    .filter(s=>s && !privateText.test(s.replace(/\b\d{4}-\d{2}-\d{2}\b/g,'date')) && !routine.test(s) && !/^(?:from|to|cc|subject|reply-to):/i.test(s));
  const passage = sentences.join(' ').replace(/[\u0000-\u001f\u007f|]+/g,' ').replace(/\s+/g,' ').trim().slice(0,900);
  return /\p{L}/u.test(passage) ? passage : '';
}
export function notesFromRow(value) {
  if (typeof value !== 'string') return [];
  return value.split(/\r?\n/).flatMap(line=>{
    const [date,message,...words]=line.split(' | '), text=words.join(' | ').trim();
    return stamp.test(date) && isMailId(message) && text ? [{date,message,text}] : [];
  });
}
export function noteLine(received,id,text) {
  if (!stamp.test(received) || !isMailId(id) || !text) return '';
  return [received,id.toLowerCase(),text.replace(/[\r\n|]+/g,' ').slice(0,400)].join(' | ');
}
export function formInquiryNote(event) {
  if (!event.websiteInquiry && event.type!=='private-inquiry') return {};
  const line=noteLine(event.received,event.id,safePassage(event.excerpt));
  return line ? {[parentNoteField]:line} : {};
}

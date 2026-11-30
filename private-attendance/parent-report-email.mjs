import {Buffer} from 'node:buffer';
import {createHash} from 'node:crypto';
import {createParentReportAttachment} from './parent-report-attachment.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const review = () => { throw Error('REPORT_DRAFT_REVIEW'); };
const asLine = value => value.replace(/[\r\n\t]+/g, ' ').trim();

function reportDraftRecord(payload,owner) {
  const {playerId,reportId,version,familyId,recipient,playerName,report} = payload;
  // The key stays the same when a family changes email. A stale draft then requires
  // review instead of silently producing a second copy for a different person.
  const reference = 'ss-parent-report-' + digest(JSON.stringify([playerId,reportId,version])).slice(0,32);
  const key = 'parent-report-email:' + reference;
  const signature = digest(JSON.stringify([owner,familyId,recipient,playerName,report.observationSummary,
    report.strengths,report.trainingFocus,report.progress,report.checkId]));
  return {key,signature,reference,recipient};
}

async function verifyRecordedDraft(state,record,getMail) {
  if (state.signature !== record.signature) review();
  const mail = await getMail();
  const current = await mail.findReportDraft({draftId:state.draftId,reference:record.reference,
    recipient:record.recipient,filename:state.filename,digest:state.attachmentDigest});
  if (!current) review();
  return {draftId:current.id,...(current.draftUrl?{draftUrl:current.draftUrl}:{})};
}

export async function findParentReportEmail({storage,getMail,payload,owner}) {
  const record = reportDraftRecord(payload,owner);
  const prior = await storage.get(record.key);
  return prior ? verifyRecordedDraft(prior,record,getMail) : null;
}

export async function draftParentReportEmail({storage,mail,payload,owner=''}) {
  const {report,playerName,recipient,guardianName} = payload;
  const record = reportDraftRecord(payload,owner);
  const {key,reference,signature} = record;
  async function recover(state) {
    const current = await verifyRecordedDraft(state,record,()=>mail);
    if (!state.draftId) await storage.put(key,{...state,draftId:current.draftId});
    return current;
  }
  const prior = await storage.get(key);
  if (prior) return recover(prior);
  const {bytes,filename} = await createParentReportAttachment({playerName,report});
  const initial = {signature,filename,attachmentDigest:digest(bytes)};
  const existing = await storage.transaction(async tx => {
    const state = await tx.get(key);
    if (!state) await tx.put(key,initial);
    return state;
  });
  if (existing) return recover(existing);

  const parent = asLine(guardianName || '');
  const child = asLine(playerName);
  const content = (parent ? 'Hi ' + parent + ',' : 'Hello,') + '\n\n' +
    'I’ve attached the match report for ' + child +
    '. It covers what we saw, what we’re working on in training, and how we’re checking progress in games.' +
    '\n\nIf you have any questions about the report, just reply to this email.\n\nStar Soccer';
  let draft;
  try {
    draft = await mail.createReportDraft({reference,recipient,subject:child + ' – Star Soccer match report',content,filename,bytes});
  } catch (error) {
    // Definitive Gmail rejections can safely retry after the issue is corrected.
    // A network interruption or ambiguous response keeps the claim for recovery.
    if (/^GMAIL_(400|401|403|404|413|429)$/.test(error.message)) await storage.delete(key);
    throw error;
  }
  if (typeof draft?.id !== 'string' || !draft.id) review();
  const created = {...initial,draftId:draft.id};
  await storage.put(key,created);
  // Verify Gmail's stored addressee and attachment before displaying success.
  return recover(created);
}

export function parentReportMime({reference,recipient,subject,content,filename,bytes}) {
  const field = value => Buffer.from(value).toString('base64');
  const lines = value => field(value).match(/.{1,76}/g).join('\r\n');
  const boundary = 'mixed-' + reference;
  const utf8 = encodeURIComponent(filename).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase());
  const disposition = /^[a-zA-Z0-9._ -]+$/.test(filename) ? 'filename="' + filename + '"' : "filename*=UTF-8''" + utf8;
  // Each encoded word fits a mail header line without splitting a UTF-8 character.
  const words = [];
  let word = '';
  for (const character of subject) {
    if (Buffer.byteLength(word + character) > 42) { words.push(word); word = ''; }
    word += character;
  }
  words.push(word);
  const subjectHeader = words.map(part => '=?UTF-8?B?' + field(part) + '?=').join('\r\n ');
  const headers = [
    'To: ' + recipient, 'Subject: ' + subjectHeader,
    'Message-ID: <' + reference + '@starsoccer.ca>', 'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="' + boundary + '"', '', '--' + boundary,
    'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', lines(content),
    '--' + boundary, 'Content-Type: application/pdf',
    'Content-Disposition: attachment; ' + disposition,
    'Content-Transfer-Encoding: base64', '', lines(bytes), '--' + boundary + '--', ''
  ];
  return Buffer.from(headers.join('\r\n')).toString('base64url');
}

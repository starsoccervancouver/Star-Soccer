import {addressedToCoach} from './coach-mailboxes.mjs';
import {matchAnalysisType} from './match-analysis-type.mjs';
import {Buffer} from 'node:buffer';
import campaign from '../campaign-source.js';
import {privateReference,confirmationTitle} from './private-booking.mjs';

export const normalize = text => String(text || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const emailOf = text => String(text || '').match(/[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0]?.toLowerCase();
const limit = value => String(value ?? '').trim().slice(0, 1200);
function contents(part, plain, html) {
  if (part.filename) return;
  if (part.body?.data && ['text/plain','text/html'].includes(part.mimeType)) {
    const value = Buffer.from(part.body.data, 'base64url').toString('utf8').slice(0, 200000);
    (part.mimeType === 'text/plain' ? plain : html).push(value);
  }
  for (const child of part.parts || []) contents(child, plain, html);
}
function htmlText(html) {
  return html.replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ').replace(/<\/(td|tr|p|div)>|<br\s*\/?>/gi,'\n')
    .replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&zwnj;|[\u200c\xa0]/gi, ' ').replace(/&amp;/g,'&').replace(/&#39;|&apos;/g,"'").replace(/&quot;/g,'"');
}
export function messageText(payload) {
  const plain=[], html=[];
  contents(payload,plain,html);
  return plain.join('\n') || htmlText(html.join('\n'));
}
export function authoredPrivateReply(payload){
  const plain=[],html=[];
  contents(payload,plain,html);
  const current=(plain.join('\n')||html.join('\n')).split(/<blockquote\b|<div\b[^>]*class=["'][^"']*gmail_quote/i)[0];
  return htmlText(current).split(/(?:^|\n)\s*(?:>|On [\s\S]{1,450}?wrote:|[- ]*(?:Original Message|Forwarded message)[- ]*)/i)[0].trim();
}
function formFields(body) {
  const fields = {};
  const lines = body.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  for (let i=0; i<lines.length; i++) {
    const pair = /^([A-Za-z][A-Za-z0-9 ()_/-]{0,50}):\s*(.*)$/.exec(lines[i]);
    if (pair) fields[pair[1].toLowerCase()] ??= limit(pair[2] || (/^[^:]+:$/.test(lines[i+1] || '') ? '' : lines[i+1]));
  }
  return fields;
}
function registrationNarrative(body) {
  const parts=[];
  let keep=false;
  for(const line of body.split(/\r?\n/)){
    const field=/^\s*([a-z][a-z0-9 ()_/-]{0,50}):\s*(.*)$/i.exec(line);
    if(field){
      keep=/^(?:notes|note for (?:the )?coach|training goals|availability|additional (?:notes|details)|message|your message)$/i.test(field[1]);
      if(keep&&field[2])parts.push(field[2]);
    }else if(keep){
      if(/^\s*(?:-{2,}|view (?:the |this )?submission|you(?:'|’)re receiving|powered by formspree|this (?:email|form) was sent|submitted (?:via|at))\b/i.test(line))keep=false;
      else parts.push(line);
    }
  }
  return parts.join('\n').trim().slice(0,1600);
}
export function transferNotice(message) {
  const headers=message.payload?.headers||[];
  const get=name=>headers.find(h=>h.name.toLowerCase()===name)?.value||'';
  const auth=headers.find(h=>h.name.toLowerCase()==='authentication-results' && /^mx\.google\.com\s*;/i.test(h.value))?.value||'';
  if(emailOf(get('from'))!=='notify@payments.interac.ca'||!/\bdmarc=pass\b[^;]*\bheader\.from=payments\.interac\.ca\b/i.test(auth))return null;
  const plain=[], html=[];contents(message.payload,plain,html);
  const body=(plain.join(' ')||htmlText(html.join(' '))).replace(/\s+/g,' ');
  const subject=limit(get('subject'));
  return {subject,ref:body.match(/Reference Number:\s*([A-Za-z0-9]{6,24})\b/i)?.[1]?.toUpperCase(),
    incoming:/sent you|sent money to you|waiting for you|reminder.*(?:accept|deposit|transfer)/i.test(subject),
    closed:/automatically deposited|has been deposited|was deposited|has (?:been )?(?:cancelled|canceled|expired)|(?:transfer|payment) (?:cancelled|canceled|expired)/i.test(subject)};
}
export const depositLabel='Payments - Incoming/Deposited';
export function classifyMessage(message, labels, ownerEmail, confirmationMailbox, trackConfirmation=false) {
  const ids = new Set(message.labelIds);
  if (['DRAFT','SPAM','TRASH','CHAT'].some(id => ids.has(id))) return null;
  const headers = message.payload.headers || [];
  const header = name => headers.find(h => h.name.toLowerCase() === name)?.value || '';
  const auth = headers.find(h => h.name.toLowerCase()==='authentication-results' && /^mx\.google\.com\s*;/i.test(h.value))?.value || '';
  const sender = emailOf(header('from')), subject = limit(header('subject'));
  const meta = {id:message.id,thread:message.threadId,received:new Date(Number(message.internalDate)).toISOString(),sender,subject};
  if(ids.has('SENT')){
    const suffix=subject.split(' | ').at(-1);
    if(privateReference.test(suffix) && subject.toLowerCase()===confirmationTitle(suffix).toLowerCase()){
      const trusted=[ownerEmail,confirmationMailbox,'romeo@starsoccer.ca','valentinos@starsoccer.ca','evan@starsoccer.ca'].filter(Boolean).map(s=>s.toLowerCase());
      const to=header('to'), contact=emailOf(to);
      if(trusted.includes(sender) && contact && !/[;,]/.test(to) && to.split('@').length===2 && !header('cc') && !header('bcc'))
        return {...meta,type:'private-confirmation',reference:suffix.toUpperCase(),contact};
      return null;
    }
    if(!confirmationMailbox || ![confirmationMailbox,ownerEmail].includes(sender)) return null;
    if(/^Re:\s*Star Soccer\s*\|\s*Private Coaching Availability$/i.test(subject)&&header('in-reply-to')){
      const to=header('to'),contact=emailOf(to);
      const authored=authoredPrivateReply(message.payload);
      if(contact&&to.split('@').length===2&&!/[;,]/.test(to)&&!header('cc')&&!header('bcc')&&/private (?:session|lesson).*?is confirmed/i.test(authored.replace(/\s+/g,' ')))
        return {...meta,type:'private-session-reply',contact,authored};
    }
    const campReference=/^Star Soccer camp registration confirmed\s*\|\s*(?:[^|]+\|\s*)?(SS-(?:CAMP|DAY)-[A-Z0-9-]{4,90})$/i.exec(subject)?.[1]?.toUpperCase();
    const reference=campReference||(trackConfirmation&&/^Star Soccer (?:registration|4-week pass|Pro-D camp registration) confirmed\s*\|.*?\b(SS-[A-Z0-9-]{4,100})$/i.exec(subject)?.[1]?.toUpperCase());
    const to=header('to'), contact=emailOf(to);
    if(reference && contact && to.split('@').length===2 && !header('cc') && !header('bcc')){
      return {...meta,type:campReference?'camp-confirmation':'registration-confirmation',reference,contact};
    }
    return null;
  }
  const body = messageText(message.payload);
  const flat = body.replace(/\s+/g, ' ');
  const fields = formFields(body);
  const has = name => !!labels[name] && ids.has(labels[name]);
  if(sender==='notifications@stripe.com'&&/\bpayout\b/i.test(subject))return null;
  if (sender === 'notify@payments.interac.ca' || has('Payments - Incoming') || has(depositLabel)) {
    if (!has(depositLabel) || (!has('Payments - Incoming') && sender!=='notify@payments.interac.ca')) return null;
    const verified = sender==='notify@payments.interac.ca' && /\bdmarc=pass\b[^;]*\bheader\.from=payments\.interac\.ca\b/i.test(auth);
    const ref = flat.match(/Reference Number:\s*([A-Za-z0-9]{6,24})\b/i)?.[1];
    const match = subject.match(/^(?:Interac e-Transfer:\s*)(.+?) sent you \$([\d,]+\.\d{2})[. !]/i);
    const bodyAmount = flat.match(/Amount:\s*\$([\d,]+\.\d{2})\s*\(CAD\)/i);
    const amount = match && Number(match[2].replaceAll(',',''));
    const memo = flat.match(/Message:\s*(.*?)\s*Transfer Details/i)?.[1] || '';
    return {...meta,type:'payment',payer:match?.[1],memo,ref,amount,verified:!!(verified&&ref&&amount>0&&Number.isFinite(amount)&&bodyAmount&&Number(bodyAmount[1].replaceAll(',',''))===amount)};
  }
  const authDomain = auth.match(/\bdmarc=pass\b[^;]*\bheader\.from=([\w.-]+)/i)?.[1]?.toLowerCase();
  const provider = ['noreply@formspree.io','submissions@formsubmit.co','noreply@formsubmit.co'].includes(sender) && authDomain===sender.split('@')[1];
  const version = fields['registration version'] || fields['intake version'] || '';
  const child = fields['player name'] || fields['child name'];
  const reference = fields['player reference'] || fields['registration reference'] || fields['client reference'];
  // These two website mailto links prefill only the subject. A parent may leave the body empty.
  const analysisType = matchAnalysisType(subject);
  if (analysisType) {
    if (!sender || sender === ownerEmail || header('list-unsubscribe') || /no-?reply|notifications?@/i.test(sender)
      || /^(?:auto-generated|auto-replied)/i.test(header('auto-submitted'))) return null;
    return {...meta, type:'inquiry', form:false, contact:sender, child, guardian:fields['parent name'],
      option:analysisType === 'video' ? 'Video Analysis' : 'Match Observation', excerpt:flat.trim().slice(0,360)};
  }
  const isForm = provider && /star\s?soccer|starsoccer\.ca/i.test(subject+' '+flat.slice(0,500));
  const known = /^SS-(?:WEEKLY-V2|PASS-V1|CAMP-V2|CAMP-DROPIN-V[12]|DAY-CAMP-V1)$/.test(version);
  const registration = has('Registrations') || (isForm && (/registration|camp request/i.test(subject) || known));
  // Parents writing directly to the club often ask about a trial without
  // repeating "soccer". Require both family and participation context.
  const context=subject+' '+flat.slice(0,300);
  const trialQuestion=['romeo@starsoccer.ca','starsoccervancouver@gmail.com'].some(to=>addressedToCoach(header('to'),to))&&
    /\b(?:my|our)\s+(?:son|daughter|child|kids?|children|player)\b/i.test(context)&&
    /\b(?:join|try|trial|training|sessions?|classes|lessons?|drop[ -]?in|sign up)\b/i.test(context);
  if (sender===ownerEmail || ((!registration&&!has('Leads')&&!isForm) && (header('list-unsubscribe') || /^(?:auto-generated|auto-replied)/i.test(header('auto-submitted')) || !addressedToCoach(header('to'))&&!trialQuestion&&!/\b(soccer|private (?:coaching|lesson|training)|camp|register|registration|soccer lessons?)\b/i.test(context) || /no-?reply|notifications?@/i.test(sender||'')))) return null;
  if (!sender) return null;
  const contact = isForm ? emailOf(fields['parent email'] || fields['guardian email'] || fields.email || header('reply-to')) : sender;
  const websiteInquiry=isForm&&!registration&&sender==='noreply@formspree.io'&&subject.toLowerCase()==='star soccer inquiry'&&
    contact&&/^SS-INQUIRY-[A-Z0-9-]{12,80}$/i.test(reference||'');
  const legacyPrivate=!version&&fields['landing page path']==='/program-private-small-group.html'&&fields['training format']==='private'&&sender==='noreply@formspree.io';
  const privateForm=isForm && (version==='SS-PRIVATE-V1'||legacyPrivate) && privateReference.test(reference||'') &&
    subject.toLowerCase()==='star soccer private coaching inquiry' && contact;
  const originalSource=campaign.channels.includes(fields['original traffic source'])?fields['original traffic source']:'Unknown';
  const attribution = {};
  if(isForm&&known || privateForm){
    if(campaign.visitPattern.test(fields['visit id']||''))attribution['Visit ID']=fields['visit id'];
    if(campaign.isLandingPath(fields['landing page path']))attribution['Landing page path']=fields['landing page path'];
    for(const [key,label] of Object.entries(campaign.fields)){
      const value=campaign.slug(fields[label.toLowerCase()]);
      if(value)attribution[key]=value;
    }
  }
  if(privateForm)return {...meta,type:'private-inquiry',form:true,reference:reference.toUpperCase(),contact,
    guardian:fields['parent name'],option:fields.format,referral:fields['referral source'],excerpt:limit(fields.goals||'').slice(0,360),attribution,
    playerCount:fields.players,playerAge:fields['player ages'],child,
    originalSource};
  return {...meta,type:registration?'registration':'inquiry',form:isForm&&known,websiteInquiry:!!websiteInquiry,contact,
    guardian:fields['parent name']||fields['guardian name']||(websiteInquiry?fields.name?.slice(0,100):undefined),child,reference,
    version,playerHistory:isForm&&known?(fields['previously attended star soccer']==='No'?'First-time verified':fields['previously attended star soccer']==='Yes'?'Returning':undefined):undefined,age:fields['player age'],experience:fields.experience,
    option:fields['requested option']||fields['booking type']||fields.camp||fields.training||(websiteInquiry?fields.topic?.slice(0,100):undefined),
    ...(isForm && /^SS-(?:CAMP-V2|CAMP-DROPIN-V[12]|DAY-CAMP-V1)$/.test(version)?{originalSource,campVenue:fields.location}:{}),
    sessionId:fields['session id'],quotedPrice:fields['price cad'],campId:fields['camp id'],campWeek:fields['camp week id'],campSlot:fields['camp slot'],campKeys:fields['camp session keys'],attribution,
    training:fields.training||fields.camp,dates:fields['covered dates']||fields['session date']||fields['expected start date'],referral:fields['referral source'],
    ...(isForm&&known&&registration?{registrationNotes:registrationNarrative(body)}:{}),
    excerpt:limit(fields.message || fields['your message'] || (isForm?'':flat)).slice(0,360)};
}

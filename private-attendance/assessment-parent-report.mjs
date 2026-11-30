import {fixtureCounts} from './assessment-packet.mjs';

const displayDate = new Intl.DateTimeFormat('en-CA',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'});
const singleDate = date => /^\d{4}-\d\d-\d\d$/.test(date) && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0,10)===date;
function dated(label, date) {
  return singleDate(date) ? label+' ('+displayDate.format(new Date(date+'T00:00:00Z'))+')' : label;
}

// Only these approved family-facing fields are candidates for the PDF. Source
// notes, footage links, hypotheses, delivery notes and permission records stay private.
function familyField(value) {
  if (/(?:\b(?:[a-z]+:\/\/|www\.|mailto:)|\b[\w.+-]+@[\w.-]+|\b[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\b|(?:\+?\d[\s().-]*){10,}|\brec[A-Za-z0-9]{14}\b|\b[a-f\d]{16,32}\b|\bSS-[A-Z\d-]{4,}\b|\b[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}\b|\b(?:confidential|staff.only|private (?:coach )?note|do not share)\b)/iu.test(value)) return '';
  return value;
}

function matchResult(fixture, priorityId, number) {
  const label = dated(fixture.sample+' match'+(number ? ' '+number : ''),fixture.date);
  if (fixture.date && !singleDate(fixture.date)) return label+' · fixture dates need checking.';
  if (!fixture.reviewed) return label+' · awaiting review.';
  const result = fixture.priorities.find(row=>row.id===priorityId);
  if (fixture.unassigned || result.uncoded) return label+' · some observations still need scoring.';
  if (!result.total) return label+' · no eligible opportunities observed.';
  return label+' · '+result.success+'/'+result.total+' successful.';
}

function practiceResults(packet, priorityId) {
  return packet.training.filter(t=>t.priorityId===priorityId && Number.isInteger(t.practiceSuccess) && Number.isInteger(t.practiceTotal))
    .map(t=>dated('Practice', t.date)+' · '+(t.practiceTotal ? t.practiceSuccess+'/'+t.practiceTotal+' successful.' : 'no opportunities recorded.'));
}

// Recipients is free text. Only explicit addresses, optionally "Name <email>",
// authorize a Gmail draft. A coach can still preview a report privately.
export function reportRecipientAddresses(permissions) {
  if (permissions.sharing!=='Confirmed' || !permissions.reference) return [];
  return permissions.recipients.split(/[,;\n]/).map(entry=>{
    const token=entry.trim();
    const address=token.match(/^[^<>]+<([^<>]+)>$/)?.[1] ?? token;
    return /^[\w.!#$%&'*+/=?^`{|}~-]+@[\w.-]+\.[a-z]{2,63}$/i.test(address) ? address.toLowerCase() : '';
  }).filter(Boolean);
}

export function assessmentParentSources(row) {
  const packet = JSON.parse(row.packet), fixtures = fixtureCounts(packet).filter(f=>f.sample);
  if (!fixtures.some(f=>f.reviewed)) return [];
  const date = fixtures.filter(f=>f.reviewed && f.sample==='Baseline' && singleDate(f.date)).map(f=>f.date).sort()[0] || '';
  const canDraftEmail = reportRecipientAddresses(packet.permissions).length>0;
  return packet.priorities.map(p=>{
    const opportunity=familyField(p.opportunity), success=familyField(p.success);
    const criteria = [opportunity && 'Opportunity · '+opportunity, success && 'Success · '+success].filter(Boolean);
    const progress = ['Baseline','Follow-up'].flatMap(sample=>{
      const matches=fixtures.filter(f=>f.sample===sample).sort((a,b)=>a.date.localeCompare(b.date));
      return matches.length ? matches.map((f,i)=>matchResult(f,p.id,matches.length>1 ? i+1 : 0)) : [sample+' match · awaiting fixture.'];
    });
    const cue = familyField(p.cue);
    return {assessmentId:row.id,version:row.version,priorityId:p.id,title:p.title,date,canDraftEmail,
      observationSummary:criteria.join('\n') || 'The assessment tracks the same skill across games.',
      strengths:familyField(packet.report.strength) || 'A family-facing strength has not been recorded.',
      trainingFocus:[cue,...practiceResults(packet,p.id)].filter(Boolean).join('\n') || 'Training results have not been recorded.',
      progress:progress.join('\n')};
  });
}

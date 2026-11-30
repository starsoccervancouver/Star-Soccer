import {coachMailbox} from './coach-mailboxes.mjs';
import {createParentReports,parentReportFields,parentReportMessages} from './coach-parent-report.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const stamp = /^(?:\d{1,3}:[0-5]\d|\d{1,2}:[0-5]\d:[0-5]\d)$/;
export const matchLogFields = {
  observation:['playerId','requestId','messageId','kind','matchDate','matchLabel','moment','clipReference','observed'],
  priority:['playerId','requestId','observationIds','title','practice','measure'],
  check:['playerId','requestId','priorityId','matchDate','matchLabel','moment','result','nextStep'],
  report:parentReportFields
};
export const matchLogMessages = {
  ...parentReportMessages,
  INVALID_MATCH_LOG:'Check the observation, supporting evidence and coaching details.',
  INVALID_MATCH_DATE:'Choose a valid match date.',
  INVALID_CLIP_TIMESTAMP:'Enter a clip timestamp such as 08:40 or 1:08:40.',
  MATCH_CHECK_DATE:'Choose a later game. For two games on the same date, identify the second match.',
  MATCH_EVIDENCE_UNAVAILABLE:'That evidence is unavailable on this player card. Reopen the log to check the current records.',
  MATCH_LOG_REUSED:'These details changed after the entry was saved. Reopen the log to see the saved entry.'
};

export function createMatchLog({store,coaches,deny,audit,clock}){
  // Entries are immutable. The player owns the coaching record even when the
  // owner later corrects a parent inquiry's link to a different child.
  store.run(`CREATE TABLE IF NOT EXISTS coach_match_log (
    id TEXT PRIMARY KEY, player_id TEXT NOT NULL, entry_type TEXT NOT NULL CHECK(entry_type IN ('observation','priority','check')),
    author TEXT NOT NULL REFERENCES coach_users(email), details TEXT NOT NULL, created_at TEXT NOT NULL
  ); CREATE INDEX IF NOT EXISTS coach_match_log_player ON coach_match_log(player_id);`);

  function playerLog(actor,playerId,roster){
    if(typeof playerId!=='string'||!/^rec[A-Za-z0-9]{14}$/.test(playerId))deny('INVALID_PLAYER',400);
    const current=coaches.actor(actor.email);
    const hasInbox=current.familyAccess||coachMailbox(current);
    let intakes=[];
    if(hasInbox){
      intakes=coaches.playerMatchAnalysis(current,playerId,roster);
    }else if(!roster||!coaches.matchAnalysisPlayers(current,roster).some(p=>p.id===playerId)){
      deny();
    }
    const sources=new Set(intakes.map(i=>i.messageId));
    const observationIds=new Set(),priorityIds=new Set();
    const observations=[],priorities=[],checks=[];
    const full=coaches.full(current);
    const rows=store.all('SELECT * FROM coach_match_log WHERE player_id=? ORDER BY rowid',playerId);
    // Every dependency was saved before its child. Filter the whole chain in
    // order so a mixed-mailbox priority never implies hidden evidence.
    for(const row of rows){
      const entry={...JSON.parse(row.details),id:row.id,playerId,createdAt:row.created_at};
      if(row.entry_type==='observation'){
        if(entry.messageId ? !sources.has(entry.messageId) : !full && row.author!==current.email)continue;
        observations.push(entry);observationIds.add(row.id);
      }else if(row.entry_type==='priority'){
        if(!entry.observationIds.every(id=>observationIds.has(id)))continue;
        priorities.push(entry);priorityIds.add(row.id);
      }else if(priorityIds.has(entry.priorityId)){
        checks.push(entry);
      }
    }
    return {intakes,observations:observations.reverse(),priorities:priorities.reverse(),checks:checks.reverse()};
  }

  function field(value,limit,optional=false){
    if(typeof value!=='string'||value.length>limit||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)||(!optional&&!value.trim()))deny('INVALID_MATCH_LOG',400);
    return value.trim();
  }
  function matchContext(input){
    const day=input.matchDate;
    if(typeof day!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(day)||!Number.isFinite(Date.parse(day))||new Date(day).toISOString().slice(0,10)!==day)deny('INVALID_MATCH_DATE',400);
    return {matchDate:day,matchLabel:field(input.matchLabel,160),moment:field(input.moment,160)};
  }
  function observation(input,log){
    let kind=input.kind;
    const messageId=input.messageId??'';
    if(typeof messageId!=='string')deny('INVALID_MATCH_LOG',400);
    if(messageId){
      const intake=log.intakes.find(item=>item.messageId===messageId);
      if(!intake)deny('MATCH_EVIDENCE_UNAVAILABLE',404);
      if(kind!==undefined&&kind!==intake.kind)deny('INVALID_MATCH_LOG',400);
      kind=intake.kind;
    }
    if(!['video','observation'].includes(kind))deny('INVALID_MATCH_LOG',400);
    const context=matchContext(input);
    const clipReference=field(input.clipReference??'',500,true);
    if(clipReference && kind!=='video')deny('INVALID_MATCH_LOG',400);
    if(kind==='video'&&!stamp.test(context.moment))deny('INVALID_CLIP_TIMESTAMP',400);
    return {kind,...(messageId?{messageId}:{}),...context,...(clipReference?{clipReference}:{}),observed:field(input.observed,1200)};
  }
  function priority(input,log){
    const ids=input.observationIds;
    if(!Array.isArray(ids)||!ids.length||ids.length>100||ids.some(id=>typeof id!=='string'||!uuid.test(id))||new Set(ids).size!==ids.length)deny('INVALID_MATCH_LOG',400);
    const available=new Set(log.observations.map(item=>item.id));
    if(!ids.every(id=>available.has(id)))deny('MATCH_EVIDENCE_UNAVAILABLE',404);
    return {observationIds:[...ids].sort(),title:field(input.title,180),practice:field(input.practice,1200),measure:field(input.measure,1200)};
  }
  function check(input,log){
    const priority=log.priorities.find(item=>item.id===input.priorityId);
    if(!priority)deny('MATCH_EVIDENCE_UNAVAILABLE',404);
    const context=matchContext(input);
    const sameLabel=value=>value.trim().replace(/\s+/g,' ').toLowerCase();
    const evidence=log.observations.filter(item=>priority.observationIds.includes(item.id));
    if(evidence.some(item=>item.matchDate>context.matchDate ||
      item.matchDate===context.matchDate&&sameLabel(item.matchLabel)===sameLabel(context.matchLabel)))deny('MATCH_CHECK_DATE',400);
    return {priorityId:priority.id,...context,result:field(input.result,1200),nextStep:field(input.nextStep??'',1200,true)};
  }
  const detailsFor={observation,priority,check};
  function add(actor,action,input,roster){
    const {playerId,requestId}=input;
    if(typeof requestId!=='string'||!uuid.test(requestId))deny('INVALID_MATCH_LOG',400);
    return store.transaction(()=>{
      const log=playerLog(actor,playerId,roster);
      const details=detailsFor[action](input,log);
      const encoded=JSON.stringify(details);
      // The browser keeps the command ID across retries. Reject changes to an
      // already applied command rather than creating a second coaching record.
      const previous=store.get('SELECT * FROM coach_match_log WHERE id=?',requestId);
      if(previous){
        if(previous.author!==actor.email||previous.player_id!==playerId||previous.entry_type!==action||previous.details!==encoded)deny('MATCH_LOG_REUSED',409);
        return {...details,id:requestId,playerId,createdAt:previous.created_at};
      }
      const createdAt=clock().toISOString();
      store.run('INSERT INTO coach_match_log (id,player_id,entry_type,author,details,created_at) VALUES(?,?,?,?,?,?)',
        requestId,playerId,action,actor.email,encoded,createdAt);
      audit(actor,'match-'+action+'-recorded',playerId,{entryId:requestId});
      return {...details,id:requestId,playerId,createdAt};
    });
  }
  function reportLog(actor,playerId,roster) {
    const log=playerLog(actor,playerId,roster);
    const sources=coaches.playerAssessmentReportSources(actor,playerId);
    return sources.length ? {...log,assessmentReportSources:sources} : log;
  }
  const reports=createParentReports({store,coaches,deny,audit,clock,playerLog:reportLog});
  return {
    playerMatchLog(actor,playerId,roster){
      const log=reportLog(actor,playerId,roster);
      return {...log,reports:reports.list(actor,playerId,log)};
    },
    saveParentReport:reports.save,addMatchLogEntry:add
  };
}

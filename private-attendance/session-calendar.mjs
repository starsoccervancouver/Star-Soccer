import {createHash} from 'node:crypto';
import {sessionTimes,vancouverInstant} from './airtable-roster.mjs';

const base='https://www.googleapis.com/calendar/v3/calendars/primary/events';
const fields=['Session','Date','Time','Venue','Session status','Calendar series ID'];
const key=id=>'club-calendar:session:'+id;
const stableId=id=>'55'+createHash('sha256').update('star-soccer/session/'+id).digest('hex');
const owner=e=>e.extendedProperties?.private?.starSoccerSession;
const shape=(e,s)=>Date.parse(e.start?.dateTime)===Date.parse(s.start)&&Date.parse(e.end?.dateTime)===Date.parse(s.end)&&String(e.location||'').toLowerCase().includes(s.venue.toLowerCase());
function schedule(f){
 const [a,b]=sessionTimes(f.Time),start=vancouverInstant(f.Date,a),end=vancouverInstant(f.Date,b);
 if(!f.Venue?.trim()||end<=start)throw Error('Check the session venue and times.');
 const weekday=new Intl.DateTimeFormat('en-CA',{weekday:'long',timeZone:'America/Vancouver'}).format(new Date(start));
 // Never copy private player or coach names from a session label into Calendar.
 const type=/camp/i.test(f.Session)?'camp':/private/i.test(f.Session)?'private training':'training';
 return {start,end,venue:f.Venue.trim(),summary:'Star Soccer | '+weekday+' '+type,series:f['Calendar series ID']||'',cancelled:f['Session status']==='Cancelled'};
}
// The owner report only reads the mappings and the Calendar page already fetched for the report.
export async function readSessionCalendarLinks({sessions,storage,calendar,from,until}){
 const saved=await storage.list({prefix:'club-calendar:session:'});
 const rows=[];
 for(const {id,fields} of sessions){
  const eventId=saved.get(key(id))?.eventId||null;
  let expected;
  try{expected=schedule(fields);}catch{/* A saved ID is still useful for an incomplete session. */}
  const inWindow=expected&&Date.parse(expected.end)>from&&Date.parse(expected.start)<until;
  if(!eventId&&!inWindow)continue;
  let status;
  if(!eventId)status='No event ID saved';
  else if(!expected)status='Session details incomplete';
  else if(!inWindow)status='Outside the live comparison period';
  else if(!calendar)status='Calendar unavailable';
  else{
   const linked=calendar.find(e=>e.id===eventId);
   if(!linked)status='Saved ID missing from the Calendar window';
   else if(linked.status==='cancelled')status='Calendar event cancelled';
   else if(!shape(linked,expected))status='Saved event has different session details';
   else if(calendar.some(e=>e.id!==eventId&&e.status!=='cancelled'&&/star soccer/i.test(e.summary||'')&&shape(e,expected)))status='Another club event also matches';
   else status='Exact event ID, time and venue match';
  }
  rows.push({sessionId:id,date:fields.Date||'',time:fields.Time||'',venue:fields.Venue||'',eventId,status});
 }
 return rows.sort((a,b)=>a.date.localeCompare(b.date)||a.time.localeCompare(b.time));
}
export async function syncSessionCalendar({ledger,storage,access,fetchFn,now}){
 const request=async(method,path,body,etag)=>{
  const res=await fetchFn(base+path,{method,headers:{Authorization:'Bearer '+access,...(body?{'Content-Type':'application/json'}:{}),...(etag?{'If-Match':etag}:{})},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(12000)});
  if(!res.ok)throw Error('Calendar HTTP '+res.status);
  return res.json();
 };
 const today=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Vancouver',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
 const rows=await ledger.list('sessions',fields);
 let initial=await storage.get('club-calendar:initial');
 if(!initial){initial={};for(const r of rows.filter(r=>r.fields.Date>=today)){try{initial[r.id]=schedule(r.fields);}catch{initial[r.id]=null;}}await storage.put('club-calendar:initial',initial);}
 const states=await storage.list({prefix:'club-calendar:session:'}),issues=[],slots=new Map();
 const pending=[];
 for(const r of rows){
  const old=states.get(key(r.id));
  if(!r.fields.Date||r.fields.Date<today&&!old?.eventId)continue;
  let s;try{s=schedule(r.fields);}catch{if(r.fields.Date>=today)issues.push({id:r.id,reason:'Check the session venue and times.'});continue;}
  if(s.end<=new Date(now).toISOString()&&(!old?.eventId||old.schedule.end<=new Date(now).toISOString()))continue;
  const slot=s.start+'|'+s.venue;slots.set(slot,(slots.get(slot)||0)+(!s.cancelled?1:0));
  if(JSON.stringify(s)!==JSON.stringify(old?.schedule)||old?.error)pending.push({r,s,old,slot});
 }
 pending.sort((a,b)=>(a.old?.attempt||0)-(b.old?.attempt||0)||a.s.start.localeCompare(b.s.start));
 for(const {r,s,old,slot} of pending.slice(0,4)){
  try{
   let id=old?.eventId,existing=null;
   if(!s.cancelled&&slots.get(slot)>1)throw Error('Multiple sessions share this time and venue. Review the event link.');
   if(!id&&(!s.cancelled||old?.schedule&&!old.schedule.cancelled||initial[r.id]&&!initial[r.id].cancelled)){
    const matches=new Map();
    for(const target of [old?.schedule||initial[r.id],s].filter((v,i,a)=>v&&a.findIndex(w=>w?.start===v.start&&w?.venue===v.venue)===i)){
     let cursor;do{const q=new URLSearchParams({timeMin:target.start,timeMax:target.end,singleEvents:'true',...(cursor?{pageToken:cursor}:{})});
      const page=await request('GET','?'+q);
      for(const e of page.items||[]){
       if(e.status==='cancelled')continue;
       const series=[e.id,e.recurringEventId,e.iCalUID].includes(target.series)&&!!target.series;
       if(owner(e)===r.id||series||shape(e,target)&&/star soccer/i.test(e.summary||''))matches.set(e.id,e);
       else if(!owner(e)&&/star soccer/i.test(e.summary||'')&&(Date.parse(e.start?.dateTime)===Date.parse(target.start)||String(e.location||'').toLowerCase().includes(target.venue.toLowerCase())))throw Error('A club event overlaps. Confirm its time and venue before linking.');
      }cursor=page.nextPageToken;
     }while(cursor);
    }
    if(matches.size>1)throw Error('Multiple calendar events match. Review the event link.');
    existing=[...matches.values()][0];id=existing?.id;
    if(!id&&s.series)throw Error('The saved Calendar series did not match an occurrence.');
   }
   if(id&&!existing)existing=await request('GET','/'+encodeURIComponent(id));
   if(existing&&(owner(existing)&&owner(existing)!==r.id||[...states].some(([k,v])=>k!==key(r.id)&&v.eventId===id)))throw Error('Another session already links to this event.');
   if(existing?.status==='cancelled'&&!s.cancelled)throw Error('The linked event is cancelled. Review before restoring.');
   if(existing&&(!shape(existing,s)||s.cancelled||(owner(existing)===r.id||old?.schedule&&old.schedule.summary!==s.summary)&&existing.summary!==s.summary)){
    if(existing.attendees?.length||existing.organizer?.self===false)throw Error('Review the linked event with guests or an external organizer.');
    await request('PATCH','/'+encodeURIComponent(id)+'?sendUpdates=none',s.cancelled?{status:'cancelled'}:{summary:s.summary,location:s.venue,start:{dateTime:s.start},end:{dateTime:s.end}},existing.etag);
   }else if(!id&&!s.cancelled&&(old?.schedule||JSON.stringify(initial[r.id])!==JSON.stringify(s))){
    id=stableId(r.id);
    try{await request('POST','?sendUpdates=none',{id,summary:s.summary,location:s.venue,start:{dateTime:s.start},end:{dateTime:s.end},extendedProperties:{private:{starSoccerSession:r.id}}});}
    catch(e){if(e.message!=='Calendar HTTP 409')throw e;const found=await request('GET','/'+id);if(owner(found)!==r.id||found.status==='cancelled'||!shape(found,s))throw Error('Conflicting event ID. Review the linked session.');}
   }
   const next={schedule:s,eventId:id||null};await storage.put(key(r.id),next);states.set(key(r.id),next);
  }catch(e){const next={...old,error:e.message,attempt:now};await storage.put(key(r.id),next);states.set(key(r.id),next);}
 }
 for(const {r} of pending){const error=states.get(key(r.id))?.error;if(error)issues.push({id:r.id,reason:error});}
 await storage.put('club-calendar:issues',issues);
}

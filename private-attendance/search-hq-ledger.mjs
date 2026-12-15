import {timingSafeEqual} from 'node:crypto';

export const searchHqLedgerPath = '/workspace/api/search-hq-ledger';

const registrations = 'tblxyNOfuxDnUoTtP';
const bookings = 'tblVsKHnBZMlxYavr';
const signupFields = ['Reference','Received at','Visit ID','Landing page path','utm_source','utm_medium','utm_campaign'];
const views = {
 signup: [registrations,signupFields],
 registrations: [registrations,[...signupFields,'Player','Registration kind','Attendance','Family','Booking','Status','Player history at registration','Journey outcome']],
 attribution: ['tblHRK3N8uDEXGPB2',['Registration reference','Visit ID','utm_source','utm_medium','utm_campaign']],
 players: ['tblvGmg4TgTzKzxx9',['Attendance']],
 attendance: ['tbliDdm4ZHEtbZM31',['Attendance status','Session date','Session']],
 sessions: ['tblcJQZMT2JKEUS2B',['Weekly program']],
 bookings: [bookings,['Family','Player','Booking status','Start date','Charge review','Charge CAD','Verified applied CAD','Original landing page','Original traffic source','Original visit ID']],
 payments: ['tblF3FEKz8Bza5CEJ',['Family','Method','Direction','Verification']],
 allocations: ['tblJZ6DOvJMLf7AB6',['Payment','Booking','Review status','Applied CAD']],
 privateBookings: [bookings,['Booking reference','Booking type','Booking status','Accepted date','Original traffic source','Original landing page','Original visit ID','Original private inquiry']],
 privateInquiries: ['tblwfy7ElygRhSwPx',['Subject','Review','Web client reference','Private event time','Original landing page','Original traffic source','Original visit ID','Message ID','Original message link']]
};
const linkedViews = new Set(['players','attendance','sessions','privateInquiries']);
const datedViews = new Set(['registrations','privateBookings']);
const recordId = /^rec[A-Za-z0-9]{14}$/;
const validDate = value => typeof value==='string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
 Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10)===value;
const reply = (body,status=200) => Response.json(body,{status,headers:{
 'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex'
}});
export function authorizedSearchHq(request, key) {
 if(typeof key!=='string'||!/^[-_A-Za-z0-9]{43,128}$/.test(key))return false;
 const received=Buffer.from(request.headers.get('Authorization')||'');
 const expected=Buffer.from('Bearer '+key);
 return received.length===expected.length&&timingSafeEqual(received,expected);
}

export async function readSearchHqLedger(request, key, getLedger) {
 if(!authorizedSearchHq(request,key))return reply({error:'Unauthorized'},401);
 if(request.method!=='POST'||new URL(request.url).search)return reply({error:'Invalid request'},400);
 const raw=await request.text();
 if(raw.length>8192)return reply({error:'Invalid request'},400);
 const input=await Promise.resolve().then(()=>JSON.parse(raw)).catch(()=>null);
 const view=input?.view;
 if(!Object.hasOwn(views,view)&&view!=='status')return reply({error:'Invalid view'},400);
 const dates=datedViews.has(view);
 const {startDate,endDate}=input;
 if(dates&&(!validDate(startDate)||!validDate(endDate)||startDate>endDate||
  (view==='privateBookings'&&Date.parse(endDate)-Date.parse(startDate)>92*86400000)))return reply({error:'Invalid dates'},400);
 const linked=linkedViews.has(view);
 const ids=input.ids;
 if(linked&&(!Array.isArray(ids)||ids.length>50||ids.some(id=>typeof id!=='string'||!recordId.test(id))))return reply({error:'Invalid IDs'},400);
 const refs=input.refs;
 if(view==='attribution'&&(!Array.isArray(refs)||refs.length>40||refs.some(ref=>typeof ref!=='string'||!/^SS-[A-Z0-9-]{4,100}$/.test(ref))))return reply({error:'Invalid references'},400);

 const native=getLedger();
 if(!native)return reply({error:'Native ledger unavailable'},503);
 if(view==='status'){
  await native.ledger.list('bookings',['Booking status']);
  return reply({connected:true});
 }
 const [table,fields]=views[view];
 const extra=view==='registrations'?['Child','Processing notes']:[];
 const ledgerTable={signup:'registrations',privateBookings:'bookings',privateInquiries:'intake'}[view]||view;
 const idFilter=linked && ids.length?'OR('+ids.map(id=>"RECORD_ID()='"+id+"'").join(',')+')':undefined;
 const rows=linked && !ids.length?[]:await native.ledger.list(ledgerTable,[...fields,...extra],idFilter);
 const idSet=new Set(linked?ids:[]);
 const refSet=new Set(view==='attribution'?refs:[]);
 const after=view==='registrations'?Date.parse(endDate)+2*86400000:null;
 const records=[];
 for(const {id,fields:row} of rows){
  if(linked&&!idSet.has(id))continue;
  if(view==='attribution'&&!refSet.has(String(row['Registration reference']||'').toUpperCase()))continue;
  if(view==='registrations'){
   const received=Date.parse(row['Received at']);
   if(!Number.isFinite(received)||received<Date.parse(startDate)||received>=after||
    /^(OWNER TEST VOID|DUPLICATE AUDIT ONLY|SUPERSEDED:)/i.test(String(row['Processing notes']||'').trim())||
    /^(TEST ONLY|TEST PLAYER|TEST REGISTRATION|SYNTHETIC PLAYER)([^A-Z]|$)/i.test(String(row.Child||'').trim()))continue;
  }
  if(view==='privateBookings'){
   const date=row['Accepted date']?.slice(0,10);
   if(!validDate(date)||date<startDate||date>endDate||row['Booking type']!=='Private inquiry'||
    !['Accepted','Completed'].includes(row['Booking status']))continue;
  }
  const output=Object.fromEntries(fields.filter(field=>Object.hasOwn(row,field)).map(field=>[field,row[field]]));
  if(view==='privateInquiries'){
   delete output.Subject;
   if(row.Subject?.trim().toLowerCase()==='star soccer private coaching inquiry')output.Subject='Star Soccer Private Coaching Inquiry';
  }
  if(view==='privateBookings'||view==='privateInquiries'){
   output.recordUrl=native.link('https://airtable.com/appnaG94HQpEaRios/'+table+'/'+id);
  }
  records.push({id,fields:output});
  if(records.length>5000)return reply({error:'Report exceeds the current read limit'},503);
 }
 return reply({records});
}

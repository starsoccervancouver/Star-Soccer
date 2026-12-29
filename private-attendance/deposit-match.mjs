import {normalize} from './gmail-message.mjs';

const one=ids=>ids?.length===1?ids[0]:null;
const words=(s,n)=>!!n&&(' '+normalize(s)+' ').includes(' '+normalize(n)+' ');
const cents=n=>Number.isFinite(n)?Math.round(n*100):null;
export const paymentDay=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&
 Number.isFinite(Date.parse(value))&&new Date(value).toISOString().startsWith(value);
export function noticeMatches(p,event){
 const keys=[event.ref,'INTERAC-'+event.ref,event.id,'Gmail:'+event.id].map(k=>k.toUpperCase());
 const evidence=String(p['Evidence reference']||'').toUpperCase().match(/[A-Z0-9]+/g)||[];
 return [p['Source payment ID'],p['Payment reference']].some(k=>keys.includes(String(k||'').trim().toUpperCase()))||
  evidence.includes(keys[0])||evidence.includes(keys[2]);
}

// A memo can identify a different payer's child. Require one authoritative
// registration/reference or a full player name plus exact camp context.
// Never pick the first outstanding bill or use the dollar amount as identity.
export async function memoTarget(db,event,players,guardians){
 const memo=event.memo||'';
 if(!memo)return null;
 const bookings=await db.list('bookings',['Player','Family','Booking reference','Source booking ID','Booking status','Booking type','Charge review','Accepted date',
  'Charge CAD','Verified applied CAD','Covered dates','First session','Start date','Payment Allocations','Balance CAD']);
 const regs=await db.list('registrations',['Reference','Booking','Family','Player','Status','Received at','Child','Source Gmail ID','Camp session keys','Registration kind']);
 const explicit=bookings.filter(({id,fields:b})=>[b['Booking reference'],b['Source booking ID']].some(v=>v?.length>=6&&words(memo,v))||
   regs.some(({fields:r})=>r.Reference?.length>=6&&words(memo,r.Reference)&&one(r.Booking)===id&&one(r.Player)===one(b.Player)&&one(r.Family)===one(b.Family)));
 // "Pymt for Alex Sample" also contains "Alex". A first-name-only
 // profile elsewhere in the club must not veto the exact full name.
 const rawNames=players.filter(p=>words(memo,p.fields.Player));
 const exactNames=rawNames.filter(p=>{
  const name=normalize(p.fields.Player);
  return name.includes(' ')&&['','for ','payment for ','pymt for ','payment ','pymt '].some(prefix=>normalize(memo)===prefix+name);
 });
 const names=exactNames.length?exactNames:rawNames;
 const conflict={review:true};
 const refs=memo.match(/\b(?:WEB-)?SS-(?:CAMP|WEEKLY)-[A-Z0-9-]+/gi)||[];
 if(refs.length>1||refs.length&&!explicit.length||explicit.length>1||names.length>1)return conflict;
 const named=names[0];
 if(!explicit.length&&(!named||!normalize(named.fields.Player).includes(' ')))return null;
 const dates=[...memo.matchAll(/\b(?:(20\d\d)[-/.])?(\d{1,2})[-/.](\d{1,2})(?:[-/.](20\d\d))?\b/g)];
 const camp=/\bcamp\b/i.test(memo);
 if(camp&&/\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+\d/i.test(memo))return conflict;
 const nameOnly=!explicit.length&&!dates.length&&!camp;
 if(nameOnly&&!exactNames.length)return null;
 if(nameOnly){
  const open=bookings.filter(({fields:b})=>b.Player?.includes(named.id)&&b['Booking status']==='Accepted'&&
    (b['Charge review']!=='Agreed'||cents(b['Charge CAD'])==null||cents(b['Verified applied CAD'])==null||
     cents(b['Charge CAD'])>cents(b['Verified applied CAD'])));
  // Preserve the existing payer-based path for weekly visits and passes.
  if(!open.some(b=>/^gmail-camp:SS-CAMP-/.test(b.fields['Source booking ID']||'')))return null;
  if(open.length!==1)return conflict;
 }
 const sessions=await db.list('sessions',['Source session ID','Session','Date','Session status']);
 const candidates=(explicit.length?explicit:bookings).filter(({fields:b})=>{
  const pid=one(b.Player),fid=one(b.Family),p=players.find(p=>p.id===pid);
  if(!fid||!p||one(p.fields.Family)!==fid||named&&named.id!==pid||
     guardians.length&&!guardians.some(g=>g.id===fid)||b['Booking status']!=='Accepted'||b['Charge review']!=='Agreed'||
     !paymentDay(b['Accepted date'])||b['Accepted date']>event.received.slice(0,10))return false;
  const session=sessions.find(s=>s.id===one(b['First session']))?.fields;
  if(!session||!['Confirmed','Planned'].includes(session['Session status'])||session.Date!==b['Start date'])return false;
  const key=session['Source session ID']||'';
  if(camp&&!/camp/i.test(session.Session)||/\bwinter\b/i.test(memo)&&!/^winter-/.test(key)||
     /\bmorning\b/i.test(memo)&&!/-am:/.test(key)||/\bafternoon\b/i.test(memo)&&!/-pm:/.test(key))return false;
  const days=String(b['Covered dates']||b['Start date']).match(/\d{4}-\d\d-\d\d/g)||[];
  if(dates.length&&(dates.length!==days.length||!days.every(day=>dates.some(([,year,m,d,y])=>
    (!(year||y)||(year||y)===day.slice(0,4))&&+m===+day.slice(5,7)&&+d===+day.slice(8)))))return false;
  if(!explicit.length&&!camp&&!/^winter-/.test(key))return false;
  return true;
 });
 if(candidates.length!==1)return conflict;
 const booking=candidates[0],b=booking.fields;
 const price=cents(b['Charge CAD']),applied=cents(b['Verified applied CAD']);
 if(price==null||applied==null||applied<0||price<=applied||!explicit.length&&price-applied!==cents(event.amount))return conflict;
 const coverage=(await db.list('attendance',['Player','Session','Session date','Booking','Coverage state'])).filter(({fields:a})=>
   a.Booking?.includes(booking.id)&&a['Coverage state']==='Active');
 const expected=new Set(String(b['Covered dates']||b['Start date']).match(/\d{4}-\d\d-\d\d/g));
 const links=regs.filter(({fields:r})=>r.Booking?.includes(booking.id)&&r.Status!=='Declined');
 const reg=links.length===1&&links[0].fields;
 const keys=String(reg?.['Camp session keys']||'').split(';').map(k=>k.trim()).filter(Boolean);
 const remainingKeys=new Set(keys);
 if(nameOnly){
  // An authenticated recent camp registration, not just a dollar match.
  const delay=Date.parse(event.received)-Date.parse(reg?.['Received at']);
  if(!reg||one(reg.Booking)!==booking.id||one(reg.Family)!==one(b.Family)||one(reg.Player)!==one(b.Player)||
     !['Expected','Confirmed'].includes(reg.Status)||normalize(reg.Child)!==normalize(named.fields.Player)||
     !/^SS-CAMP-[A-Z0-9-]+$/i.test(reg.Reference)||reg.Reference!==b['Booking reference']||
     b['Source booking ID']!=='gmail-camp:'+reg.Reference||!/^[a-f0-9]{10,32}$/i.test(reg['Source Gmail ID']||'')||
     !/^SS-CAMP-(?:DROPIN-)?V[12]$/.test(reg['Registration kind'])||!keys.length||
     !(delay>=0&&delay<=7*86400000)||b['Start date']<event.received.slice(0,10)&&delay>86400000)return conflict;
 }
 if(keys.length&&remainingKeys.size!==keys.length)return conflict;
 const covered=new Set();
 for(const {fields:a} of coverage){
  const s=sessions.find(x=>x.id===one(a.Session))?.fields;
  if(one(a.Booking)!==booking.id||one(a.Player)!==one(b.Player)||!s||s.Date!==a['Session date']||
     !['Confirmed','Planned'].includes(s['Session status'])||!expected.has(s.Date)||
     (keys.length?!remainingKeys.delete(s['Source session ID']):covered.has(s.Date)))return conflict;
  covered.add(s.Date);
 }
 if(!coverage.length||remainingKeys.size||expected.size!==covered.size||!coverage.some(a=>one(a.fields.Session)===one(b['First session'])))return conflict;
 return {bookingId:booking.id,familyId:one(b.Family),remaining:price-applied};
}

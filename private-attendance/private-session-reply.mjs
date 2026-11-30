import {sessionTimes,vancouverInstant} from './airtable-roster.mjs';
import {privateReference} from './private-booking.mjs';

const day=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Vancouver',year:'numeric',month:'2-digit',day:'2-digit'});
const months='january february march april may june july august september october november december'.split(' ');
const names='sunday monday tuesday wednesday thursday friday saturday'.split(' ');
const exact=(field,value)=>'{'+field+"}='"+String(value).replaceAll('\\','\\\\').replaceAll("'","\\'")+"'";
const norm=v=>String(v||'').trim().toLowerCase();
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const one=links=>links?.length===1?links[0]:null;

// Require the owner's affirmative date, both times, venue, coach and a single explicit CAD price.
export function privateTerms(event){
 const text=event.authored.replace(/\s+/g,' ').trim();
 if(/\?|\b(?:unless|tentative|cancelled|canceled|reschedule|instead|subject to|not confirmed|if)\b/i.test(text))return;
 const dates=[...text.matchAll(/\b(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday),?\s+([a-z]+)\s+(\d{1,2})(?:,?\s+(20\d\d))?\b/ig)];
 const fees=[...text.matchAll(/\$([0-9]+(?:\.\d{1,2})?)\s*CAD\b/ig)];
 const terms=[...text.matchAll(/\bprivate (?:lesson|session) with Coach ([\p{L}'’-]+(?: [\p{L}'’-]+){0,2}?) is confirmed for (\d{1,2}(?::\d\d)?(?:\s*[ap]\.?m\.?)?\s*[–—-]\s*\d{1,2}(?::\d\d)?\s*[ap]\.?m\.?) at ([\p{L}0-9 '-]{2,80}?)\s*[.!]/igu)];
 if(dates.length!==1||fees.length!==1||terms.length!==1||text.match(/\$/g)?.length!==1)return;
 const [,weekday,month,dd,year]=dates[0],mm=months.indexOf(norm(month))+1;
 const sent=day.format(new Date(event.received)),datePart=String(mm).padStart(2,'0')+'-'+dd.padStart(2,'0');
 const date=(year||Number(sent.slice(0,4))+(datePart<sent.slice(5)?1:0))+'-'+datePart;
 const stamp=Date.parse(date+'T12:00:00Z');
 if(!Number.isFinite(stamp)||new Date(stamp).toISOString().slice(0,10)!==date||date<sent||stamp-Date.parse(sent)>120*86400000||names[new Date(stamp).getUTCDay()]!==norm(weekday))return;
 const [,coach,range,venue]=terms[0],time=sessionTimes(range.replaceAll('.','')).map(t=>t.replace(/\s+/g,' ').trim());
 if(time.length!==2)return;
 let start,end;try{[start,end]=time.map(t=>Date.parse(vancouverInstant(date,t)));}catch{return;}
 const duration=(end-start)/60000,fee=Number(fees[0][1]);
 const stated=text.match(/\b(\d{1,3})[- ]minute\b/i);
 if(duration<=0||duration>240||fee<=0||!Number.isSafeInteger(Math.round(fee*100))||stated&&Number(stated[1])!==duration)return;
 return {date,time:time.join(' – '),venue:venue.trim(),coach,fee,start,end};
}

export async function recordPrivateSessionReply(db,e,readForm){
 const columns=['Message ID','Review','Next action','Family','Web client reference','Parent email','Subject','Bookings','Received date'];
 const prior=(await db.list('intake',columns,exact('Message ID',e.id)))[0];
 if(['Ignore','Duplicate','Matched'].includes(prior?.fields.Review))return;
 const intake=async(review,action,extra={})=>{
  const values={'Message ID':e.id,'Gmail thread ID':e.thread,'Received date':day.format(new Date(e.received)),Source:'Star Soccer Gmail',Kind:'Other',Sender:e.sender,Subject:e.subject,'Parent email':e.contact,'Original message link':'https://mail.google.com/mail/u/?authuser=starsoccervancouver%40gmail.com#all/'+e.id,Review:review,'Next action':action,...extra};
  if(!prior||Object.entries(values).some(([k,v])=>!same(prior.fields[k],v)))await db.save('intake',values,{key:'Message ID'});
 };
 const review=reason=>intake('Needs clarification','Private lesson confirmation: '+reason);
 const terms=privateTerms(e);
 if(!terms)return review('verify the single date, coach, venue, time range and CAD fee in the sent email.');
 const forms=(await db.list('intake',columns,exact('Parent email',e.contact))).filter(({fields:f})=>
  norm(f['Parent email'])===e.contact&&norm(f.Subject)==='star soccer private coaching inquiry'&&privateReference.test(f['Web client reference'])&&!['Ignore','Duplicate'].includes(f.Review)&&
  f['Received date']<=day.format(new Date(e.received))&&Date.parse(e.received)-Date.parse(f['Received date'])<=30*86400000);
 if(forms.length!==1||!readForm)return review('match the original Formspree inquiry and recipient.');
 const form=forms[0],original=await readForm(form.fields['Message ID']);
 if(original?.type!=='private-inquiry'||original.contact!==e.contact||original.id!==form.fields['Message ID']||original.reference!==form.fields['Web client reference'].toUpperCase()||Date.parse(original.received)>Date.parse(e.received))
  return review('verify the exact original Gmail message and recipient.');
 const families=(await db.list('families',['Email','Secondary guardian email','Players'],'OR('+exact('Email',e.contact)+','+exact('Secondary guardian email',e.contact)+')')).filter(r=>[r.fields.Email,r.fields['Secondary guardian email']].some(x=>norm(x)===e.contact));
 if(families.length!==1)return review('identify the family for the confirmed lesson.');
 const family=families[0],ref=original.reference,sourceId='private-inquiry:'+ref;
 const attribution={
  'Original landing page':original.attribution['Landing page path'],
  'Original traffic source':original.originalSource,
  'Original visit ID':original.attribution['Visit ID']
 };
 const columnsB=['Booking reference','Source booking ID','Booking type','Booking status','Player','Family','Original private inquiry','Start date','First session','Charge CAD','Agreed per-visit CAD','Charge review','Fixed-price package','Accepted date',...Object.keys(attribution)];
 const allBookings=await db.list('bookings',columnsB);
 const rows=allBookings.filter(r=>r.fields['Source booking ID']===sourceId||r.fields['Booking reference']?.toUpperCase()===ref||r.fields['Original private inquiry']?.includes(form.id)||form.fields.Bookings?.includes(r.id));
 if(rows.length>1)return review('multiple bookings reference this inquiry.');
 const booking=rows[0],b=booking?.fields||{};
 if(Object.entries(attribution).some(([field,value])=>b[field] && b[field]!=='Unknown' && b[field]!==value))
  return review('the booking attribution differs from the original private inquiry.');
 if(booking&&(b['Booking type']!=='Private inquiry'||!['Pending review','Accepted','Completed'].includes(b['Booking status'])||b['Source booking ID']&&b['Source booking ID']!==sourceId||b['Original private inquiry']?.length&&!same(b['Original private inquiry'],[form.id])||b.Family?.length&&!same(b.Family,[family.id])||b['Start date']&&b['Start date']!==terms.date||b['Fixed-price package']||[b['Charge CAD'],b['Agreed per-visit CAD']].some(x=>x!=null&&x!==terms.fee)))return review('existing booking terms or identity conflict with the sent email.');
 let namedPlayer;
 if(original.child){
  const named=(await db.list('players',['Player','Family'])).filter(r=>same(r.fields.Family,[family.id])&&norm(r.fields.Player)===norm(original.child));
  if(named.length!==1||b.Player?.length&&!same(b.Player,[named[0].id]))return review('the named player and the booking must agree.');
  namedPlayer=named[0].id;
 }
 const player=one(b.Player)||namedPlayer||one(family.fields.Players);
 if(!player||!family.fields.Players?.includes(player)||b.Player?.length>1||Number(original.playerCount)!==1)return review('identify the single player on this private booking.');
 if(!namedPlayer&&one(family.fields.Players)!==player)return review('verify which child the parent booked.');
 if(allBookings.some(r=>r.id!==booking?.id&&r.fields['Booking type']==='Private inquiry'&&r.fields['Booking status']!=='Cancelled'&&
  (r.fields.Family?.includes(family.id)||r.fields.Player?.includes(player))&&(!r.fields['Start date']||r.fields['Start date']===terms.date)))return review('another private booking could belong to this lesson.');
 const staff=(await db.list('staff',['Name'])).filter(r=>[norm(r.fields.Name),norm(r.fields.Name).split(' ')[0]].includes(norm(terms.coach)));
 if(staff.length!==1)return review('identify the coach in the staff list.');
 const coach=staff[0].fields.Name;
 const sessions=await db.list('sessions',['Date','Time','Venue','Coach','Source session ID','Session status','Bookings'],exact('Date',terms.date));
 const sid=booking?'private-lesson:'+booking.id+':'+terms.date:null;
 const linked=sessions.filter(r=>r.id===one(b['First session'])||sid&&r.fields['Source session ID']===sid);
 if(linked.length>1||b['First session']?.length&&linked[0]?.id!==one(b['First session']))return review('verify the existing dated session link.');
 const existing=linked[0];
 for(const r of sessions){
  const f=r.fields;
  if(r.id!==existing?.id&&f['Session status']==='Cancelled')continue;
  if(!norm(f.Coach).split(/\s*[;,]\s*/).includes(norm(coach))&&norm(f.Venue)!==norm(terms.venue)&&r.id!==existing?.id)continue;
  let a,z;try{[a,z]=sessionTimes(f.Time).map(t=>Date.parse(vancouverInstant(terms.date,t)));}catch{return review('verify the existing calendar slot.');}
  if(r.id===existing?.id){
   if(f['Session status']==='Cancelled'||norm(f.Venue)!==norm(terms.venue)||norm(f.Coach)!==norm(coach)||a!==terms.start||z!==terms.end||f.Bookings?.some(id=>id!==booking?.id))return review('the linked session differs from the sent confirmation.');
  }else if(a<terms.end&&terms.start<z)return review('another session overlaps this time and venue or coach.');
 }
 const linkKey=booking?'Confirmation:'+booking.id:null;
 if(linkKey){const logs=await db.list('draftLog',['Status','Sent Gmail ID','Gmail draft ID','Review detail'],exact('Email key',linkKey));
  if(logs.length>1||logs.some(r=>r.fields['Gmail draft ID']||r.fields['Sent Gmail ID']&&r.fields['Sent Gmail ID']!==e.id||['Sent','Resolved','Creating','Draft'].includes(r.fields.Status)&&r.fields['Sent Gmail ID']!==e.id))return review('reconcile the existing booking correspondence before linking this sent message.');}
 const values={'Booking reference':ref,'Source booking ID':sourceId,'Original private inquiry':[form.id],'Booking type':'Private inquiry','Booking status':b['Booking status']==='Completed'?'Completed':'Accepted',Player:[player],Family:[family.id],'Start date':terms.date,'Accepted date':b['Accepted date']||day.format(new Date(e.received)),'Charge CAD':terms.fee,'Agreed per-visit CAD':terms.fee,'Charge review':'Agreed'};
 Object.assign(values,attribution);
 const changes=Object.fromEntries(Object.entries(values).filter(([k,v])=>v!==undefined&&!same(b[k],v)));
 const target=booking?(Object.keys(changes).length?await db.save('bookings',changes,{id:booking.id}):booking):await db.save('bookings',values,{key:'Source booking ID'});
 const session=existing||await db.save('sessions',{Session:terms.date+' · '+terms.venue+' · private lesson',Date:terms.date,Time:terms.time,Venue:terms.venue,Coach:coach,Capacity:20,'Session status':'Planned','Source session ID':'private-lesson:'+target.id+':'+terms.date},{key:'Source session ID'});
 if(!same(b['First session'],[session.id]))await db.save('bookings',{'First session':[session.id]},{id:target.id});
 await db.save('draftLog',{'Email key':'Confirmation:'+target.id,'Email kind':'Confirmation','Source record':'https://airtable.com/appnaG94HQpEaRios/tblVsKHnBZMlxYavr/'+target.id,Status:'Sent','Sent Gmail ID':e.id,'Gmail thread ID':e.thread,Recipient:e.contact,'Review detail':'Verified the original sent private confirmation and its Formspree inquiry.'},{key:'Email key'});
 if(form.fields.Review==='New')await db.save('intake',{Review:'Matched','Next action':'Private lesson confirmed. Booking reference: '+ref},{id:form.id});
 await intake('Matched','Confirmed private lesson linked to its dated booking.',{'Web client reference':ref,Family:[family.id]});
}

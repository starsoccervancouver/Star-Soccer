import {formInquiryNote} from './parent-email-notes.mjs';
// The same inquiry reference appears in the provider notice, the coach's sent subject and the booking.
export const privateReference = /^SS-INQUIRY-(?:[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}|[a-z0-9]{8,16}-[a-z0-9]{5,16})$/i;
export const confirmationTitle = reference => 'Star Soccer private lesson confirmed | '+reference;
const fields=['Web client reference','Parent email','Subject','Message ID','Private event time','Original traffic source','Original landing page','Original visit ID','Family','Review'];
const day=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Vancouver',year:'numeric',month:'2-digit',day:'2-digit'});
const literal=value=>"'"+String(value).replaceAll('\\','\\\\').replaceAll("'","\\'")+"'";
const makeFilter=(field,value)=>'{'+field+'}='+literal(value);
const normalizeEmail=value=>String(value||'').trim().toLowerCase();
export async function recordPrivateEvent(db,event) {
  const ref=event.reference.toUpperCase(),title=confirmationTitle(ref);
  if(!privateReference.test(ref))throw Error('INVALID_PRIVATE_REFERENCE');
  const original=event.type==='private-inquiry';
  const intake={'Message ID':event.id,'Gmail thread ID':event.thread,'Received date':day.format(new Date(event.received)),
    'Private event time':event.received,'Web client reference':ref,'Parent email':event.contact,
    Source:'Star Soccer Gmail',Kind:original?'Question':'Other',Review:'New',Sender:event.sender,Subject:event.subject,
    'Original message link':'https://mail.google.com/mail/u/?authuser=starsoccervancouver%40gmail.com#all/'+encodeURIComponent(event.id),
    'Next action':original?'Once the time and field are agreed, email the family with this confirmation subject: '+title
      :'Match this sent confirmation to the original private coaching inquiry.'};
  if(original)Object.assign(intake,{'Original traffic source':event.originalSource,'Original landing page':event.attribution['Landing page path'],
    'Original visit ID':event.attribution['Visit ID'],'Parent name':event.guardian,'Requested training':event.option,
    'Referral source mentioned':event.referral,'Body excerpt':event.excerpt,...formInquiryNote(event)});
  const existing=await db.list('intake',['Message ID'],makeFilter('Message ID',event.id));
  if(!existing.length){
    if(original){
      const families=await db.list('families',['Email','Secondary guardian email'],
        'OR('+makeFilter('Email',event.contact)+','+makeFilter('Secondary guardian email',event.contact)+')');
      if(families.length===1)intake.Family=[families[0].id];
    }
    await db.save('intake',intake,{key:'Message ID'});
  }
  const rows=(await db.list('intake',fields,makeFilter('Web client reference',ref))).filter(r=>r.fields['Web client reference']===ref);
  const forms=rows.filter(r=>r.fields.Subject?.toLowerCase()==='star soccer private coaching inquiry' && r.fields['Private event time']);
  const originals=forms.filter(r=>!['Ignore','Duplicate'].includes(r.fields.Review))
    .sort((a,b)=>a.fields['Private event time'].localeCompare(b.fields['Private event time']));
  if(!originals.length)return;
  const form=originals[0], f=form.fields;
  if(originals.some(r=>['Parent email','Original traffic source','Original landing page','Original visit ID'].some(k=>r.fields[k]!==f[k])))return;
  const matches=rows.filter(r=>r.fields.Subject?.toLowerCase()===title.toLowerCase() && r.fields['Private event time']>=f['Private event time'] &&
    normalizeEmail(f['Parent email']) && normalizeEmail(r.fields['Parent email'])===normalizeEmail(f['Parent email']) &&
    !['Ignore','Duplicate'].includes(r.fields.Review)).sort((a,b)=>a.fields['Private event time'].localeCompare(b.fields['Private event time']));
  if(!matches.length)return;
  const sourceId='private-inquiry:'+ref, accepted=day.format(new Date(matches[0].fields['Private event time']));
  const found=await db.list('bookings',['Source booking ID','Booking reference','Original private inquiry','Accepted date','Booking status','Booking type','Original traffic source','Original landing page','Original visit ID','Owner approved confirmation'],
    'OR('+makeFilter('Source booking ID',sourceId)+','+makeFilter('Booking reference',ref)+",ARRAYJOIN({Original private inquiry})="+literal(f['Message ID'])+")");
  if(found.length>1)return;
  const prior=found[0], b=prior?.fields;
  if(b && (b['Booking type']!=='Private inquiry'||b['Booking status']==='Cancelled'||
    (b['Original private inquiry']?.length && !(b['Original private inquiry'].length===1 && b['Original private inquiry'][0]===form.id))||
    (b['Source booking ID'] && b['Source booking ID']!==sourceId && b['Booking reference']!==ref && b['Original private inquiry']?.[0]!==form.id)))return;
  const values={'Original private inquiry':[form.id],'Original traffic source':f['Original traffic source']||'Unknown',
    'Original landing page':f['Original landing page'],'Original visit ID':f['Original visit ID'],
    'Owner approved confirmation':true,'Accepted date':b?.['Accepted date'] && b['Accepted date']<accepted?b['Accepted date']:accepted};
  if(!b)Object.assign(values,{'Booking reference':ref,'Source booking ID':sourceId,'Booking type':'Private inquiry','Booking status':'Accepted',Family:f.Family});
  else if(b['Booking status']==='Pending review')values['Booking status']='Accepted';
  const changed=Object.fromEntries(Object.entries(values).filter(([k,v])=>
    v!=null && JSON.stringify(v)!==JSON.stringify(b?.[k])));
  if(Object.keys(changed).length)await db.save('bookings',changed,prior?{id:prior.id}:{key:'Source booking ID'});
  for(const row of [...originals,...matches]){
    if(row.fields.Review==='New')await db.save('intake',{Review:'Matched','Next action':'Private lesson confirmed. Booking reference: '+ref},{id:row.id});
  }
}

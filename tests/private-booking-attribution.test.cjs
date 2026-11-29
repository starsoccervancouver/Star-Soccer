const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const fs=require('node:fs');
const vm=require('node:vm');
const campaign=require('../campaign-source.js');
const origin='https://starsoccer.ca';
const sourceScript=fs.readFileSync(require.resolve('../campaign-source.js'),'utf8');
const samples=import('../scripts/private-booking-preview/fixtures.mjs');
const start=Date.parse('2026-11-20T18:00:00Z');
const inquiry=()=>({'Intake version':'SS-PRIVATE-V1','Client reference':'SS-INQUIRY-'+randomUUID(),
  'Original traffic source':'Google organic','Landing page path':'/programs.html','Visit ID':randomUUID()});

test('classifies explicit Google search separately from paid, maps and ambiguous Google origins',()=>{
  const examples=[
    ['','https://www.google.ca/search?q=soccer','Google organic'],
    ['?utm_source=google&utm_medium=Organic','','Google organic'],
    ['?utm_source=google&utm_medium=organic&gclid=fixture','','Paid'],
    ['?utm_source=google&utm_medium=organic&utm_campaign=gbp_listing','','Google Maps'],
    ['','https://www.google.ca/maps/place/sample','Google Maps'],
    ['','https://www.google.ca/','Google referral (unverified)'],
    ['','https://starsoccer.ca/programs.html','Unknown'],
    ['','','Unknown']
  ];
  for(const [q,r,s] of examples)assert.equal(campaign.firstSource(q,r,origin),s);
});

test('saves the first page and source across internal navigation without retaining referrer or search text',()=>{
  const memory=new Map();
  const sessionStorage={getItem:k=>memory.get(k),setItem:(k,v)=>memory.set(k,v),removeItem:k=>memory.delete(k)};
  function page(pathname,search,referrer) {
    const window={location:{pathname,search,origin},document:{referrer},sessionStorage,crypto:{randomUUID},
      performance:{getEntriesByType:()=>[{type:'navigate'}]}};
    vm.runInNewContext(sourceScript,{window,URL,URLSearchParams});
    const form=new FormData();form.set('Client reference','fixture');return window.StarCampaignSource.appendPrivate(form);
  }
  const first=page('/programs.html','','https://www.google.ca/search?q=secret-query');
  const next=page('/program-private-small-group.html','?utm_source=google&utm_medium=cpc',origin+'/programs.html');
  assert.equal(next.get('Original traffic source'),'Google organic');
  assert.equal(next.get('Landing page path'),'/programs.html');
  assert.equal(next.get('Visit ID'),first.get('Visit ID'));
  assert.doesNotMatch([...memory.values()].join(' '),/secret-query|www.google.ca/);
  const otherVisit=page('/camps.html','?gclid=redacted','https://www.google.ca/');
  assert.equal(otherVisit.get('Original traffic source'),'Paid');
  assert.notEqual(otherVisit.get('Visit ID'),first.get('Visit ID'));
  assert.doesNotMatch([...memory.values()].join(' '),/redacted/);
});

test('matching a sent confirmation is order-independent and idempotent, including across Vancouver midnight',async()=>{
  const {ledger,formMail,confirmation,deliver,parent}=await samples;
  for(const reversed of [false,true]){
    const db=ledger(), data=inquiry(), ref=data['Client reference'];
    const form=formMail(data,start), sent=confirmation(ref,parent,Date.parse('2026-11-21T06:59:59Z'));
    const messages=reversed?[sent,form]:[form,sent];
    await deliver(db,messages[0]);assert.equal(db.tables.bookings.length,0);
    await deliver(db,messages[1]);await deliver(db,form);await deliver(db,sent);
    await deliver(db,confirmation(ref,parent,start+86400000));
    assert.equal(db.tables.bookings.length,1);
    const b=db.tables.bookings[0].fields;
    assert.equal(b['Booking status'],'Accepted');assert.equal(b['Accepted date'],'2026-11-20');
    assert.equal(b['Original traffic source'],'Google organic');assert.equal(b['Original landing page'],'/programs.html');
    assert.equal(b['Original visit ID'],data['Visit ID']);
    const original=db.tables.intake.find(row=>row.fields['Message ID']===form.id);
    assert.deepEqual(b['Original private inquiry'],[original.id]);
    assert.ok(db.tables.intake.every(r=>r.fields.Review==='Matched'));
    b['Booking status']='Cancelled';await deliver(db,sent);assert.equal(b['Booking status'],'Cancelled');
  }
});

test('drafts, untrusted senders, wrong recipients and confirmations preceding the request do not confirm a booking',async()=>{
  const {ledger,formMail,confirmation,deliver,classify,parent}=await samples;
  const data=inquiry(),ref=data['Client reference'],db=ledger();
  const form=formMail(data,start);
  const unverified=structuredClone(form);unverified.payload.headers.find(h=>h.name==='Authentication-Results').value='mx.google.com; dmarc=fail';
  assert.notEqual(classify(unverified)?.type,'private-inquiry');
  await deliver(db,form);
  const draft=confirmation(ref);draft.labelIds=['DRAFT','SENT'];assert.equal(classify(draft),null);
  const indirect=confirmation(ref);indirect.payload.headers.push({name:'Cc',value:'third@example.invalid'});assert.equal(classify(indirect),null);
  const tentative=confirmation(ref);tentative.payload.headers.find(h=>h.name==='Subject').value='Can we book this time?';
  assert.equal(classify(tentative),null);
  await deliver(db,confirmation(ref,'different@example.invalid',start+1000));await deliver(db,confirmation(ref,parent,start-1000));
  assert.equal(db.tables.bookings.length,0);
});

test('a linked existing booking is enriched once and missing source stays unknown',async()=>{
  const {ledger,formMail,confirmation,deliver,parent}=await samples;
  const data=inquiry(),ref=data['Client reference'],db=ledger();
  delete data['Original traffic source'];delete data['Visit ID'];data['Landing page path']='/programs.html?q=sensitive';
  await deliver(db,formMail(data,start));
  db.tables.bookings.push({id:'rec-existing',fields:{'Booking reference':ref.toUpperCase(),'Booking type':'Private inquiry','Booking status':'Pending review'}});
  await deliver(db,confirmation(ref,parent,start+1000));
  const [b]=db.tables.bookings;
  assert.equal(db.tables.bookings.length,1);assert.equal(b.id,'rec-existing');assert.equal(b.fields['Booking status'],'Accepted');
  assert.equal(b.fields['Original traffic source'],'Unknown');assert.equal(b.fields['Original landing page'],undefined);
  assert.equal(b.fields['Original visit ID'],undefined);
});

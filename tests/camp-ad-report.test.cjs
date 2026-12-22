const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const source=require('node:fs').readFileSync(require.resolve('../campaign-source.js'),'utf8');
const {campAds,campAdReport}=require('../private-attendance/camp-ad-report.mjs');
const {classifyMessage}=require('../private-attendance/gmail-message.mjs');
function tab(){
 const store=new Map();
 const sessionStorage={getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)};
 return (pathname,search='',referrer='https://starsoccer.ca/camps.html')=>{
  const window={sessionStorage,location:{pathname,search,origin:'https://starsoccer.ca'},crypto:require('node:crypto').webcrypto,
   performance:{getEntriesByType:()=>[{type:'navigate'}]},document:{referrer}};
  vm.runInNewContext(source,{window,URL,URLSearchParams});
  return window.StarCampaignSource;
 };
}
const tags=a=>'?utm_source='+a.source+'&utm_medium=paid_social&utm_campaign='+a.campaign+'_'+a.ad;
function fixture(ad,kind){
 const page=tab();
 page('/camps.html',tags(ad)+'&fbclid=ignored','');
 const form=new FormData();
 form.set('Registration version',kind);form.set('Client reference','SS-CAMP-123456789');
 form.set('Referral source','Family / friend');
 page('/boxing-camp-registration.html').append(form);
 assert.equal(form.get('Original traffic source'),'Paid');
 assert.equal(form.get('Referral source'),'Family / friend');
 const body=[...form].map(([k,v])=>k+':\r\n'+v).join('\r\n\r\n');
 assert.ok(!body.includes('ignored'));
 const headers=[['From','noreply@formspree.io'],['Subject','Star Soccer camp registration | SS-CAMP-123456789'],['Authentication-Results','mx.google.com; dmarc=pass header.from=formspree.io']].map(([name,value])=>({name,value}));
 const event=classifyMessage({id:'msg',labelIds:['INBOX'],internalDate:'1798000000000',payload:{headers,mimeType:'text/plain',body:{data:Buffer.from(body).toString('base64url')}}},{},'owner@example.test');
 assert.equal(event.form,true);
 const identity={Family:['family'],Player:['player']};
 const r={...identity,...event.attribution,Reference:event.reference,'Registration kind':event.version,Booking:['b'],Status:'Expected','Received at':'2026-12-20T01:00:00Z'};
 const b={...identity,'Original visit ID':r['Visit ID'],'Booking type':kind==='SS-CAMP-V2'?'Camp package':'Drop-in','Booking reference':r.Reference,'Booking status':'Accepted','Charge review':'Agreed','Charge CAD':120,'Verified applied CAD':0};
 const data={registrations:[{id:'r',fields:r}],bookings:[{id:'b',fields:b}],attribution:[],payments:[],allocations:[]};
 function add(amount){
  const pid='p'+data.payments.length;
  data.payments.push({id:pid,fields:{Family:['family'],Verification:'Verified',Direction:amount>0?'Incoming':'Refund',Method:'E-transfer','Amount CAD':Math.abs(amount),'Payment date':'2026-12-22'}});
  data.allocations.push({fields:{Booking:['b'],Payment:[pid],'Review status':'Verified allocation','Applied CAD':amount}});
  b['Verified applied CAD']+=amount;
 }
 return {data,add,r,b,report:()=>campAdReport(data)};
}
for(const ad of campAds)for(const kind of ['SS-CAMP-V2','SS-CAMP-DROPIN-V2','SS-CAMP-DROPIN-V1']){
 test(ad.channel+' '+kind+' through authenticated intake, payment, split and refund',()=>{
  const {report,add,data}=fixture(ad,kind);
  assert.equal(report()[0].registered,'2026-12-19');
  assert.equal(report()[0].channel,ad.channel);
  assert.equal(report()[0].state,'Unpaid');
  add(50);assert.equal(report()[0].state,'Partial');
  add(70);assert.equal(report()[0].state,'Paid');
  assert.equal(report()[0].receipts[1].date,'2026-12-22');
  assert.equal(report()[0].net,120);
  add(-30);assert.equal(report()[0].state,'Partial');
  add(-90);assert.equal(report()[0].state,'Refunded');
  data.payments[0].fields.Family=['other'];assert.equal(report()[0].state,'Needs review');
 });
}
test('no paid credit from a referral, mismatched ad, conflicted evidence or ambiguous links',()=>{
 const {report,r,b,add,data}=fixture(campAds[0],'SS-CAMP-V2');
 add(120);
 data.payments[0].fields.Verification='Pending';assert.equal(report()[0].state,'Needs review');
 data.payments[0].fields.Verification='Verified';
 data.registrations.push(data.registrations[0]);assert.ok(report().every(x=>x.state==='Needs review'));data.registrations.pop();
 b['Original visit ID']='different';assert.equal(report()[0].state,'Needs review');b['Original visit ID']=r['Visit ID'];
 data.attribution.push({fields:{'Registration reference':r.Reference,'Visit ID':r['Visit ID'],utm_source:'facebook'}});
 assert.deepEqual(report(),[]);data.attribution=[];
 r.utm_source='facebook';assert.deepEqual(report(),[]);
 r.utm_source='instagram';r.utm_medium='organic';assert.deepEqual(report(),[]);
 delete r.utm_campaign;r['Referral source']='Instagram';assert.deepEqual(report(),[]);
});
test('fresh external visits and new tagged clicks do not inherit the previous campaign',()=>{
 const page=tab(),read=()=>{const f=new FormData();f.set('Client reference','a');return page('/boxing-camp-registration.html').append(f)};
 page('/camps.html',tags(campAds[0]),'');const id=read().get('Visit ID');
 page('/camps.html',tags(campAds[1]),'');assert.notEqual(read().get('Visit ID'),id);
 assert.equal(read().get('Campaign source (URL tag)'),'facebook');
 page('/camps.html','','https://www.google.ca/search');assert.equal(read().has('Campaign source (URL tag)'),false);
});

const {test}=require('node:test'),assert=require('node:assert/strict'),C=require('../winter-camps.js');
const now=new Date('2026-10-26T19:00:00Z');
const choice=(patch={})=>C.quoteRegistration({week:'christmas',kind:'week',slot:'am',age:5,...patch},now);
test('approved camp dates, ages, capacity and paid four-day Christmas price',()=>{
 assert.equal(choice().price,200);assert.deepEqual(choice().dates,['2026-12-21','2026-12-22','2026-12-23','2026-12-24','2026-12-25']);
 assert.equal(choice().weekName,'Winter Camp — Week 1');assert.equal(choice().standardPrice,250);assert.equal(choice().savings,50);
 assert.match(C.confirmation(choice(),'SS-CAMP-ABCDEF12','Test Player').body,/Christmas Day is included at no extra charge with your weekly package/);
 assert.equal(choice({age:14,slot:'both'}).price,340);assert.equal(choice({slot:'both'}).sessions.length,10);assert.equal(C.catalog.capacity,20);
 assert.equal(choice({slot:'both'}).separatePrice,400);assert.equal(choice({slot:'both'}).separatePrice-choice({slot:'both'}).price,60);assert.equal(choice().separatePrice,null);
 for(const age of [4,15,5.5,'5.5','x'])assert.throws(()=>choice({age}),/ages/);
});
test('Boxing Week uses the approved $185 weekly package and includes lunch for both slots',()=>{
 const q=choice({week:'boxing'});assert.equal(q.price,185);assert.equal(q.dates.length*3,15);assert.equal(q.dates[4],'2027-01-01');
 assert.equal(q.weekName,'Winter Camp — Week 2');assert.equal(q.standardPrice,250);assert.equal(q.savings,65);
 const both=choice({week:'boxing',slot:'both'});assert.equal(both.price,315);assert.equal(both.lunch,true);assert.equal(both.sessions.length,10);assert.equal(choice({slot:'pm'}).lunch,false);
 assert.equal(both.standardPrice,500);assert.equal(both.savings,185);assert.equal(both.separatePrice,370);assert.equal(both.separatePrice-both.price,55);
 assert.match(C.confirmation(both,'SS-CAMP-ABCDEF12','Test Player').body,/Full-day saving: \$55 CAD/);
});
test('drop-ins are $60 per three-hour slot including Christmas Day',()=>{
 assert.equal(choice({kind:'dropin',date:'2026-12-22'}).price,60);assert.equal(choice({kind:'dropin',slot:'both',date:'2026-12-22'}).price,120);
 assert.equal(choice({kind:'dropin',date:'2026-12-22'}).standardPrice,null);assert.equal(choice({kind:'dropin',date:'2026-12-22'}).savings,0);
 for(const [slot,price] of [['am',60],['pm',60],['both',120]])assert.equal(choice({kind:'dropin',date:'2026-12-25',slot}).price,price);
 assert.equal(choice({week:'boxing',kind:'dropin',date:'2027-01-01'}).price,60);
 assert.equal(C.quote({week:'christmas',kind:'dropin',slot:'both',date:'2026-12-25',age:8},now).price,0);
});
test('rejects unknown choices, wrong dates and sessions that have already started',()=>{
 for(const patch of [{week:'old'},{kind:'pass4'},{slot:'x'},{kind:'dropin',date:'2026-12-26'},{kind:'dropin',date:'2026-12-28'}])assert.throws(()=>choice(patch));
 assert.throws(()=>C.quoteRegistration({week:'christmas',kind:'week',slot:'am',age:9},new Date('2026-12-21T16:00:00Z')),/started/);
 assert.equal(C.quoteRegistration({week:'christmas',kind:'dropin',slot:'pm',date:'2026-12-21',age:9},new Date('2026-12-21T16:00:00Z')).price,60);
 assert.throws(()=>C.quoteRegistration({week:'boxing',kind:'dropin',slot:'pm',date:'2027-01-01',age:9},new Date('2027-01-01T19:30:00Z')),/started/);
});
test('multiple drop-in days are sorted, priced by selected daily slots and explicitly confirmed',()=>{
 const q=choice({kind:'dropin',dates:['2026-12-25','2026-12-21','2026-12-23'],slot:'both'});
 assert.deepEqual(q.dates,['2026-12-21','2026-12-23','2026-12-25']);
 assert.equal(q.price,360);assert.equal(q.sessions.length,6);assert.equal(q.lunch,true);assert.equal(q.standardPrice,null);
 const mail=C.confirmation(q,'SS-CAMP-ABCDEF12','Test Player');
 assert.match(mail.body,/Test Player’s selected camp days come to \$360 CAD/);assert.doesNotMatch(mail.body,/no extra charge/);
 assert.doesNotMatch(mail.body,/Boxing Week Sale/);
 assert.equal(choice({week:'boxing',kind:'dropin',dates:['2026-12-28','2027-01-01'],slot:'pm'}).price,120);
 for(const dates of [[],['2026-12-21','2026-12-21'],['2026-12-26'],['2027-01-01'],'2026-12-21'])assert.throws(()=>choice({kind:'dropin',dates}));
 assert.throws(()=>C.quoteRegistration({week:'christmas',kind:'dropin',dates:['2026-12-21','2026-12-23'],slot:'am',age:8},new Date('2026-12-21T16:00:00Z')),/started/);
});

test('cheaper full-week recommendation is optional and only offered before the week starts',()=>{
 const input={week:'christmas',kind:'dropin',slot:'am',age:8,dates:['2026-12-21','2026-12-22','2026-12-23','2026-12-24']};
 assert.equal(C.packageAlternative(input,now).price,200);
 assert.equal(C.packageAlternative(input,now).savings,40);
 assert.equal(C.packageAlternative({...input,slot:'both'},now).savings,140);
 assert.equal(C.packageAlternative({...input,dates:['2026-12-25']},now),null);
 assert.equal(C.packageAlternative({...input,kind:'week'},now),null);
 assert.equal(C.packageAlternative({...input,week:'boxing',dates:['2026-12-29','2026-12-30','2026-12-31','2027-01-01']},new Date('2026-12-29T15:00:00Z')),null);
});

test('the archived Week 2 route defaults closed and removes the historic intake at the Vancouver rollover',()=>{
 const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
 const html=fs.readFileSync(path.join(__dirname,'../boxing-camp-registration.html'),'utf8');
 assert.match(html,/<section[^>]*id="camp-closed"[^>]*>/);
 assert.match(html,/<section[^>]*hidden id="camp-booking"/);
 assert.match(html,/<aside hidden id="camp-quote"/);
 assert.match(html,/href="contact.html\?program=spring-camps#contact-inquiry"/);
 const removed=[];
 const nodes={'#camp-registration':{},'#camp-closed':{},'#camp-booking':{remove(){removed.push('form panel')}},'#camp-quote':{remove(){removed.push('quote')}}};
 const instant=Date.parse('2027-01-01T22:30:00Z');
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../camp-booking.js'),'utf8'),{
   window:{StarTraining:{},StarWinterCamps:C},document:{querySelector(selector){return nodes[selector]}},
   Date:class extends Date{static now(){return instant}}
 });
 assert.deepEqual(removed,['form panel','quote']);
 assert.throws(()=>C.quoteRegistration({week:'boxing',kind:'dropin',slot:'pm',date:'2027-01-01',age:8},new Date(instant)),/started/);
});

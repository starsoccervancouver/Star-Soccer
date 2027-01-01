const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const C=require('../school-day-off-camp.js');
const before=new Date('2027-01-02T20:00:00Z');
test('all seven owner-approved School Day Off options have exact prices, dates and sessions',()=>{
 const expected={'package-am':[100,2,2],'package-pm':[100,2,2],'package-full':[170,2,4],'dropin-11-am':[60,1,1],'dropin-11-pm':[60,1,1],'dropin-12-am':[60,1,1],'dropin-12-pm':[60,1,1]};
 assert.equal(C.options.length,7);
 for(const option of C.options){
  const q=C.quote(option.id,8,before);
  assert.deepEqual([q.price,q.dates.length,q.sessions.length],expected[q.id]);
  assert.equal(q.location,'Kitsilano Turf');
  assert(q.dates.every(d=>['2027-02-11','2027-02-12'].includes(d)));
  assert(q.sessions.every(s=>s.key==='school-day-off-'+s.slot+':'+s.date));
 }
 assert.match(C.quote('package-full',8,before).time,/supervised lunch/);
});
test('invalid ages, fabricated options and started local sessions fail closed',()=>{
 for(const age of [4,15,'8.5','',null])assert.throws(()=>C.quote('package-am',age,before),/age/);
 assert.throws(()=>C.quote('unapproved',8,before),/option/);
 // Use an unambiguous time well after the morning start in Vancouver.
 const firstAfternoon=new Date('2027-02-11T19:00:00Z');
 assert.throws(()=>C.quote('package-am',8,firstAfternoon),/started/);
 assert.throws(()=>C.quote('package-full',8,firstAfternoon),/started/);
 assert.equal(C.quote('dropin-11-pm',8,firstAfternoon).price,60);
 assert.equal(C.quote('dropin-11-am',8,new Date('2027-02-11T15:59:59Z')).price,60);
 assert.throws(()=>C.quote('dropin-11-am',8,new Date('2027-02-11T16:00:00Z')),/started/);
 assert.throws(()=>C.quote('dropin-11-pm',8,new Date('2027-02-11T19:30:00Z')),/started/);
 for(const option of C.options)assert.throws(()=>C.quote(option.id,8,new Date('2027-02-13T12:00:00Z')),/started/);
});
test('registration intake includes canonical dates, price, session details and unique references without a seat or payment promise',()=>{
 const q=C.quote('package-full',12,before),f=C.fields(q,'SS-CAMP-FIXTURE','SS-FAMILY-FIXTURE',2);
 assert.equal(f['Registration version'],'SS-SCHOOL-DAY-OFF-V1');
 assert.equal(f['Price CAD'],'170');assert.equal(f['Family players'],'2');assert.equal(f['Covered dates'],'2027-02-11, 2027-02-12');
 assert.equal(f['Camp session keys'].split('; ').length,4);
 assert.match(f['Payment status'],/No payment collected/);
 assert.match(f._subject,/Star Soccer camp registration/);
 assert.match(fs.readFileSync('camps.html','utf8'),/href="school-day-off-camp-registration.html">Register now/);
 const page=fs.readFileSync('school-day-off-camp-registration.html','utf8');
 for(const o of C.options)assert(page.includes('value="'+o.id+'"'));
 assert.match(page,/type="submit" disabled/);
 assert.match(fs.readFileSync('scripts/stage-site.cjs','utf8'),/'school-day-off-camp.js'/);
});

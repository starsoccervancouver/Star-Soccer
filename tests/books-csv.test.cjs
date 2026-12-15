const {test}=require('node:test');
const assert=require('node:assert/strict');
const range={startDate:'2026-12-01',endDate:'2026-12-15'};
const row=(id,fields)=>({id,fields});

test('Books CSV reconciles credits, unallocated money, gifts, exact allocations and date boundaries',async()=>{
 const {buildBooksCsv}=await import('../private-attendance/books-csv.mjs');
 const received=(d,extra)=>({Family:['f'],'Payment date':d,Method:'Cash',Verification:'Verified',Direction:'Incoming',
  'Amount CAD':50,'Verified signed CAD':50,'Evidence reference':'cash log','Verified by':'owner',...extra});
 const tables={
  sessions:[],attendance:[],
  players:[row('p',{Player:'  =TEST()',Family:['f'],Bookings:['b']})],
  families:[row('f',{Family:'Family, test',Players:['p'],Bookings:['b'],Payments:['owned','unallocated','claim','older']})],
  bookings:[row('b',{Family:['f'],Player:['p'],'Start date':'2026-12-01','Booking status':'Accepted','Charge review':'Agreed','Charge CAD':30})],
  payments:[
   row('owned',received('2026-12-15',{'Thank-you gift CAD':5,'Credit owner':['p'],'Payment Allocations':['a']})),
   row('unallocated',received('2026-12-14',{'Payment Allocations':[]})),
   row('claim',received('2026-12-14',{Verification:'Claim only'})),
   row('older',received('2026-11-30',{'Payment Allocations':[]}))
  ],
  allocations:[row('a',{Booking:['b'],Payment:['owned'],'Review status':'Verified allocation','Amount CAD':30,'Applied CAD':30})]
 };
 const csv=buildBooksCsv(tables,'2026-12-15',range);
 const lines=csv.split('\r\n');
 const find=type=>lines.filter(line=>line.startsWith('"'+type+'"'));
 assert.equal(find('Verified receipt').length,2);
 assert.match(find('Verified receipt').find(line=>line.includes('"owned"')),/,50\.00,45\.00,5\.00,/);
 assert.match(find('Allocation').join(''),/"a","b","owned".*,30\.00,"",""$/);
 assert.match(find('Player credit').join(''),/"'  =TEST\(\)".*,15\.00,""$/);
 assert.match(find('Unallocated').join(''),/"unallocated".*,50\.00$/);
 assert.equal(find('Booking').length,1);
 assert.ok(!csv.includes('"claim"')&&!csv.includes('"older"'));
 assert.throws(()=>buildBooksCsv(tables,'2026-12-15',{...range,endDate:'2026-12-00'}),{status:400});
});

test('Books CSV response is owner only, authenticated, CSRF checked and private',async t=>{
 const [{openStore},{createCoachStore,OWNER_EMAIL},{createCoachAuth},{createCoachHandler}]=await Promise.all([
  import('../private-attendance/sqlite-store.mjs'),import('../private-attendance/coach-store.mjs'),
  import('../private-attendance/coach-auth.mjs'),import('../private-attendance/coach-http.mjs')]);
 const store=openStore();t.after(()=>store.close());
 const coaches=createCoachStore({store}),owner=coaches.actor(OWNER_EMAIL),auth=createCoachAuth({store,coaches});
 const origin='https://attendance.starsoccer.ca';
 const csv='"Type"\r\n"Booking"\r\n';
 let exports=0;
 const handle=createCoachHandler({coaches,auth,cookieKey:'k'.repeat(43),assets:{},
  booksExport:(actor,input)=>{assert.equal(actor.role,'owner');assert.deepEqual(input,range);exports++;return {csv};}});
 async function download(email,valid=true){
  const session=email?auth.createVerifiedSession(email):null;
  const headers={origin,'content-type':'application/json'};
  if(session)Object.assign(headers,{cookie:'__Host-ss_staff='+session.token,'x-csrf-token':valid?session.csrf:'wrong'});
  return handle(new Request(origin+'/workspace/api/books-csv',{method:'POST',headers,body:JSON.stringify(range)}));
 }
 for(const role of ['coach','admin','super_admin']){
  const email=role+'@example.test';
  coaches.saveUser(owner,{name:role,email,role});
  assert.equal((await download(email)).status,403);
 }
 assert.equal((await download(null)).status,403);
 assert.equal((await download(owner.email,false)).status,403);
 const result=await download(owner.email);
 assert.equal(result.status,200);
 assert.equal(await result.text(),csv);
 assert.equal(result.headers.get('cache-control'),'no-store');
 assert.match(result.headers.get('content-disposition'),/attachment.*2026-12-01-to-2026-12-15\.csv/);
 assert.equal(exports,1);
});

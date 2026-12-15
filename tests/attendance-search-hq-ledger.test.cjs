const test=require('node:test');
const assert=require('node:assert/strict');

test('Search HQ may read only the allowed native reporting projections',async()=>{
 const {readSearchHqLedger}=await import('../private-attendance/search-hq-ledger.mjs');
 const key='T'.repeat(43);
 const native={
  ledger:{async list(table){
   assert.equal(table,'registrations');
   return [
    {id:'rec00000000000001',fields:{Reference:'SS-REAL-12345','Received at':'2026-12-12T20:00:00Z',Child:'Private name',Email:'private@example.invalid','Processing notes':'Private note'}},
    {id:'rec00000000000002',fields:{Reference:'SS-TEST-12345','Received at':'2026-12-12T20:00:00Z',Child:'Test registration example'}},
    {id:'rec00000000000003',fields:{Reference:'SS-REAL-23456','Received at':'2026-12-01T20:00:00Z'}}
   ];
  }}
 };
 let reads=0;
 const ask=(input,authorization=key)=>readSearchHqLedger(new Request('https://attendance.starsoccer.ca/workspace/api/search-hq-ledger',{
  method:'POST',headers:{Authorization:'Bearer '+authorization},body:JSON.stringify(input)
 }),key,()=>{reads++;return native;});
 assert.equal((await ask({view:'signup'},'different')).status,401);
 assert.equal((await ask({view:'payments-write'})).status,400);
 assert.equal((await ask({view:'privateInquiries',ids:[]})).status,200);
 assert.equal((await ask({view:'registrations',startDate:'2026-12-99',endDate:'2026-12-12'})).status,400);
 const response=await ask({view:'registrations',startDate:'2026-12-12',endDate:'2026-12-12',fields:['Child','Email']});
 assert.equal(response.headers.get('Cache-Control'),'no-store');
 assert.deepEqual(await response.json(),{records:[
  {id:'rec00000000000001',fields:{Reference:'SS-REAL-12345','Received at':'2026-12-12T20:00:00Z'}}
 ]});
 assert.equal(reads,2);
});

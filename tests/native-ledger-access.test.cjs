const test=require('node:test'),assert=require('node:assert/strict');
test('native routes require current owner, same origin and CSRF; public assets contain no imported data',async()=>{
 const [{openStore},{createCoachStore,OWNER_EMAIL},{createCoachHandler},{serveCoachAssets}]=await Promise.all(['sqlite-store','coach-store','coach-http','cloudflare/coach-assets'].map(p=>import('../private-attendance/'+p+'.mjs')));
 const db=openStore(),coaches=createCoachStore({store:db}),owner=coaches.actor(OWNER_EMAIL),origin='https://attendance.starsoccer.ca';
 coaches.saveUser(owner,{email:'coach@example.test',name:'Fixture coach',role:'coach'});
 const coach=coaches.actor('coach@example.test'),sessions={owner,coach};let reads=0;
 const setup=(on=true)=>createCoachHandler({coaches,auth:{session:token=>sessions[token]?{actor:sessions[token],csrf:token+'-csrf'}:null},cookieKey:'test'.repeat(16),origin,overview:()=>assert.fail('Unrelated Airtable read'),assets:{},nativeLedger:on?()=>{reads++;return {label:'Private fixture sentinel'};}:null});
 const app=setup();
 const call=(token,body,extra={},handler=app)=>handler(new Request(origin+'/workspace/api/v1/ledger/query',{method:'POST',body:JSON.stringify(body),headers:{'Content-Type':'application/json','Origin':origin,Cookie:'__Host-ss_staff='+token,'X-CSRF-Token':token+'-csrf',...extra}}));
 for(const body of [{view:'list',kind:'Families'},{view:'record',id:'0'.repeat(32)},{view:'export',kind:'Payments'}])assert.equal((await call('coach',body)).status,403);
 assert.equal((await call('anonymous',{})).status,403);assert.equal((await call('owner',{}, {Origin:'https://unrelated.example'})).status,403);
 assert.equal((await call('owner',{}, {'X-CSRF-Token':'incorrect'})).status,403);
 assert.equal((await call('owner',{}, {},setup(false))).status,404);
 assert.equal((await call('owner',{unknown:'filter'})).status,400);assert.equal(reads,0);
 const ok=await call('owner',{view:'overview'});assert.equal(ok.status,200);assert.equal(ok.headers.get('cache-control'),'no-store');assert.equal(reads,1);
 assert.equal(serveCoachAssets(new Request(origin+'/workspace/api/v1/ledger/query')),null);
 assert.ok(!(await serveCoachAssets(new Request(origin+'/workspace')).text()).includes('Private fixture sentinel'));
 db.close();
});

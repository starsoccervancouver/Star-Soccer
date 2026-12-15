// Real independent Worker with throwaway SQLite, deterministic clock and a
// failure-injectable bucket. The runtime suite separately exercises R2 itself.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {brand,secret,provision,api,ok,sessionInput}=require('./starter-fixture.cjs');
const {testBucket}=require('./offsite-bucket.cjs');
const hour=3600000;
const start=Date.parse('2030-07-10T12:17:00Z');
const clock=t=>t.mock.timers.enable({apis:['Date'],now:start});

async function setup(t,slug='pine',enrolled=true){
  const app=await provision(t,slug);
  const {createStarter}=await import('../private-attendance/cloudflare/starter-worker.mjs');
  const worker=createStarter(brand(slug)).worker;
  const {env,store}=app;
  const base=store.get('SELECT base FROM ol_import').base;
  const bucket=testBucket(base);
  if(enrolled)store.run('INSERT INTO staff_passkeys VALUES(?,?,?,?,?,?)',secret(),env.COACH_OWNER_EMAIL,
    secret(),0,'[]',new Date().toISOString());
  const status=async()=> (await ok(api(app,app.owner,'desk'))).offsiteBackup;
  const fire=(scheduledTime=Date.now(),cron='17 * * * *')=>worker.scheduled({scheduledTime,cron},env,{});
  const points=()=>[...bucket.objects.values()].filter(r=>r.key.endsWith('.cdesk'));
  Object.assign(env,{OFFSITE_BACKUPS:'hourly',ACADEMY_BACKUPS:bucket,ACADEMY_BACKUP_KEY:secret()});
  app.restart();
  return {app,env,worker,base,bucket,status,fire,points};
}

test('default, restore and disabled schedules never access storage, and no HTTP route starts the schedule',async t=>{
  clock(t);
  const {app,env,fire,points,status,worker}=await setup(t);
  for(const flags of [{OFFSITE_BACKUPS:undefined},{OFFSITE_BACKUPS:'disabled'},
    {RESTORE_OBJECT:''},{RESTORE_SHA256:'broken'},{RESTORE_UNTIL:String(start-1)}]){
    let touched=false;
    const blocked=new Proxy({},{get(){touched=true;throw Error();}});
    await worker.scheduled({scheduledTime:start,cron:'17 * * * *'},{...env,...flags,
      ATTENDANCE_COORDINATOR:blocked,ACADEMY_BACKUPS:blocked},{});
    assert.equal(touched,false);
  }
  assert.equal((await status()).state,'waiting');
  for(const path of ['/__academy/backup','/workspace/api/recovery/restore','/workspace/api/recovery/offsite']){
    const response=await app.fetch(new Request(app.origin+path,{method:'POST',headers:{
      origin:app.origin,'x-academy-scheduled-at':String(start),Cookie:'__Host-ss_staff='+app.owner.token,
      'X-CSRF-Token':app.owner.csrf}}));
    assert.equal(response.status,404);
  }
  await assert.rejects(fire(start,'*/10 * * * *'),/SCHEDULE_MISMATCH/);
  await assert.rejects(fire(start-hour));
  await assert.rejects(fire(start+hour));
  assert.equal(points().length,0);
  t.mock.timers.setTime(start+2*hour+1);
  assert.equal((await status()).state,'late');
});

test('an unapproved destination, missing key or missing owner passkey never receives an archive',async t=>{
  clock(t);
  const {env,app,fire,bucket,status,points}=await setup(t);
  const lake=await setup(t,'lake');
  for(const destination of [lake.bucket,testBucket(),testBucket('wrong')]){
    env.ACADEMY_BACKUPS=destination;
    app.restart();
    await assert.rejects(fire(),/OFFSITE_BACKUP_FAILED/);
    assert.equal((await status()).state,'failed');
    assert(![...destination.objects.keys()].some(k=>k.endsWith('.cdesk')));
  }
  env.ACADEMY_BACKUPS=bucket;
  for(const key of [env.COOKIE_KEY,undefined,'broken']){
    env.ACADEMY_BACKUP_KEY=key;
    app.restart();
    assert.equal((await status()).state,'configuration');
    await assert.rejects(fire());
    assert.equal(points().length,0);
  }
  const empty=await setup(t,'pine',false);
  await assert.rejects(empty.fire());
  assert.equal(empty.points().length,0);
});

test('an interrupted transfer, a lost receipt and overlapping timers keep one immutable verified copy',async t=>{
  clock(t);
  for(const slug of ['pine','lake']){
    const {app,bucket,fire,status,points}=await setup(t,slug);
    const put=bucket.put;
    let tries=0,initial;
    bucket.put=async (key,body,options)=>{
      assert.equal(options.onlyIf.etagDoesNotMatch,'*');
      if(++tries===1){initial=Buffer.from(body);throw Error('temporary interruption');}
      assert.deepEqual(body,initial);
      await put(key,body,options);
      throw Error('response lost');
    };
    const event=Date.now();
    await Promise.all([fire(),fire(),fire()]);
    assert.equal(tries,2);
    assert.equal(points().length,1);
    const original=Buffer.from(points()[0].bytes);
    assert.deepEqual(await status(),{state:'verified',verifiedAt:new Date(event).toISOString(),attemptedAt:new Date(event).toISOString()});
    // A later edit belongs to the next hour, never an overwrite of this point.
    await ok(api(app,app.owner,'sessions/create',sessionInput()));
    app.restart();
    const before=app.storage.changes();
    await fire(event);
    assert.equal(app.storage.changes(),before);
    assert.equal(tries,2);
    t.mock.timers.setTime(event+hour);
    bucket.put=put;
    await fire();
    assert.equal(points().length,2);
    assert.deepEqual(points()[0].bytes,original);
    assert.notDeepEqual(points()[1].bytes,original);
    assert.equal((await status()).verifiedAt,new Date(event+hour).toISOString());
    t.mock.timers.setTime(start);
  }
});

test('a failed readback never advances the last verified time, retry and the next hour recover',async t=>{
  clock(t);
  const {app,bucket,fire,status,points}=await setup(t);
  await fire();
  const stamp=(await status()).verifiedAt;
  const original=Buffer.from(points()[0].bytes);
  t.mock.timers.setTime(start+hour);
  const get=bucket.get;
  bucket.get=async name=>{
    const obj=await get(name);
    if(obj && name.endsWith('.cdesk'))obj.arrayBuffer=async()=>new Uint8Array(obj.size).buffer;
    return obj;
  };
  await assert.rejects(fire());
  assert.equal(points().length,2);
  assert.deepEqual(await status(),{state:'failed',verifiedAt:stamp,attemptedAt:new Date().toISOString()});
  bucket.get=get;
  app.restart();
  await fire();
  assert.equal(points().length,2);
  const good=await status();
  assert.equal(good.state,'verified');
  assert.equal(good.verifiedAt,new Date().toISOString());
  t.mock.timers.setTime(start+4*hour);
  assert.equal((await status()).state,'late');
  const put=bucket.put;
  bucket.put=async()=>{throw Error('outage');};
  await assert.rejects(fire());
  assert.equal((await status()).verifiedAt,good.verifiedAt);
  assert.equal(points().length,2);
  bucket.put=put;
  await fire();
  assert.equal(points().length,3);
  assert.equal((await status()).state,'verified');
  assert.deepEqual(points()[0].bytes,original);
});

test('hour rollover never backdates a capture and a corrupt existing object is never overwritten',async t=>{
  clock(t);
  const {bucket,fire,status,points}=await setup(t);
  t.mock.timers.setTime(start+45*60000);
  await assert.rejects(fire(start));
  assert.equal(points().length,0);
  await fire();
  const original=points()[0];
  const {createHash}=require('node:crypto');
  original.bytes[48]^=1;
  original.customMetadata.sha256=createHash('sha256').update(original.bytes).digest('hex');
  await assert.rejects(fire());
  assert.equal((await status()).state,'failed');
  assert.equal(points().length,1);
  assert.strictEqual(bucket.objects.get(original.key),original);
});

test('operator preparation uses the correct identity and never copies credentials into the deployable starter',async t=>{
  const {prepareOffsite}=await import('../scripts/prepare-offsite.mjs');
  const template='main = "starter-worker.mjs"\n[vars]\nATTENDANCE_MODE = "disabled"\nOWNER_APPROVED = "false"\nOFFSITE_BACKUPS = "disabled"\n';
  for(const slug of ['pine','lake']){
    const {env,base}=await setup(t,slug);
    const options={club:brand(slug),env,template,bucket:'encrypted-'+slug+'-test'};
    const {marker,config}=prepareOffsite(options);
    assert.equal(marker,base);
    assert(config.includes('OFFSITE_BACKUPS = "hourly"') && config.includes('17 * * * *'));
    assert(config.includes('ACADEMY_BACKUPS') && config.includes(options.bucket));
    assert(config.includes('OWNER_APPROVED = "false"'));
    for(const value of [env.COACH_OWNER_EMAIL,env.COOKIE_KEY,env.ACADEMY_BACKUP_KEY])assert(!config.includes(value));
    assert.throws(()=>prepareOffsite({...options,bucket:'bad"\n[vars]'}));
    assert.throws(()=>prepareOffsite({...options,env:{}}));
    assert.throws(()=>prepareOffsite({...options,template:template+'COOKIE_KEY=""'}));
  }
});

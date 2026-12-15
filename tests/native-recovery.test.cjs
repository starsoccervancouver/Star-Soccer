// In-memory academies and throwaway ES256 credentials. Exercise the real
// WebAuthn verifier without any network, physical device or persisted secrets.
const test=require('node:test');
const assert=require('node:assert/strict');
const {createHash,generateKeyPairSync,randomBytes,sign}=require('node:crypto');
const {isoCBOR}=require('@simplewebauthn/server/helpers');
const {brand,localStorage,secret,settings,sessionInput}=require('./starter-fixture.cjs');

const hash=input=>createHash('sha256').update(input).digest();
const b64=input=>Buffer.from(input).toString('base64url');
const token=invite=>new URL(invite.url).hash.slice('#enroll='.length);
const authData=(rp,flags)=>Buffer.concat([hash(rp),Buffer.from([flags,0,0,0,0])]);
const client=(origin,challenge,type)=>Buffer.from(JSON.stringify({origin,challenge,type,crossOrigin:false}));
function device() {
  const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const {x,y}=publicKey.export({format:'jwk'});
  const id=randomBytes(32);
  const key=isoCBOR.encode(new Map([[1,2],[3,-7],[-1,1],[-2,Buffer.from(x,'base64url')],[-3,Buffer.from(y,'base64url')]]));
  const response=body=>({type:'public-key',id:b64(id),rawId:b64(id),response:body,clientExtensionResults:{}});
  return {
    id:b64(id),
    register({options},origin,{flags=0x45,rp=options.rp.id}={}) {
      const data=Buffer.concat([authData(rp,flags),Buffer.alloc(16),Buffer.from([0,id.length]),id,key]);
      return response({transports:['internal'],clientDataJSON:b64(client(origin,options.challenge,'webauthn.create')),
        attestationObject:b64(isoCBOR.encode(new Map([['fmt','none'],['authData',data],['attStmt',new Map()]])))});
    },
    login({options},origin,flags=5) {
      const json=client(origin,options.challenge,'webauthn.get');
      const data=authData(options.rpId,flags);
      return response({clientDataJSON:b64(json),authenticatorData:b64(data),
        signature:b64(sign('sha256',Buffer.concat([data,hash(json)]),privateKey))});
    }
  };
}

async function fixture(t,slug) {
  const {createCoachAuth}=await import('../private-attendance/coach-auth.mjs');
  const {createNativeRecovery}=await import('../private-attendance/native-recovery.mjs');
  const {initializeNativeStarter}=await import('../private-attendance/native-starter.mjs');
  const {durableSqliteStore}=await import('../private-attendance/cloudflare/storage.mjs');
  const club=brand(slug),env=settings(slug),storage=localStorage(),store=durableSqliteStore(storage);
  t.after(storage.close);
  let now=Date.parse('2030-07-01T10:00:00Z');
  const origin=env.COACH_ORIGIN,clock=()=>now,browser=secret();
  const {coaches,createSession}=initializeNativeStarter({store,clubId:env.CLUB_ID,clubSite:club.siteUrl,
    clock:()=>new Date(now),origin,ownerEmail:env.COACH_OWNER_EMAIL,ownerName:env.COACH_OWNER_NAME,timeZone:club.timeZone});
  const params={store,coaches,origin,clock,rpName:club.name+' Coach Desk'};
  const auth=createCoachAuth(params),reopen=()=>createNativeRecovery({...params,auth});
  const recovery=reopen();
  async function enroll(invite,phone) {
    const request=await auth.registrationOptions({browser,token:token(invite)});
    return auth.verifyRegistration({challengeId:request.challengeId,response:phone.register(request,origin),browser});
  }
  const phone=device(),session=await enroll(auth.bootstrapOwner(),phone);
  return {recovery,store,auth,storage,origin,browser,owner:session.profile,phone,session,enroll,
    coaches,createSession,reopen,advance:ms=>{now+=ms;}};
}

test('owner verification is tied to one action, session and browser and never creates a second sign-in',async t=>{
  for (const slug of ['pine','lake']) {
    const {auth,browser,owner,origin,session,store,phone}=await fixture(t,slug);
    const purpose=action=>'step-up:'+hash(JSON.stringify([action,owner.email,session.token])).toString('hex');
    const issue=purpose('issue'),replace=purpose('replace');
    const args={address:owner.email,browser},request=await auth.loginOptions(args,issue);
    const data={challengeId:request.challengeId,response:phone.login(request,origin),browser};
    await assert.rejects(auth.verifyLogin(data),/SIGN_IN_EXPIRED/);
    await assert.rejects(auth.verifyLogin(data,replace),/SIGN_IN_EXPIRED/);
    await assert.rejects(auth.verifyLogin({...data,browser:secret()},issue),/SIGN_IN_EXPIRED/);
    await assert.rejects(auth.verifyLogin({...data,response:phone.login(request,origin,1)},issue),/SIGN_IN_FAILED/);
    assert.deepEqual(await auth.verifyLogin(data,issue),{actor:owner});
    await assert.rejects(auth.verifyLogin(data,issue),/SIGN_IN_EXPIRED/);
    assert.equal(store.get('SELECT COUNT(*) n FROM staff_sessions').n,1);
    const ordinary=await auth.loginOptions({...args,purpose:issue});
    await assert.rejects(auth.verifyLogin({...data,challengeId:ordinary.challengeId},issue),/SIGN_IN_EXPIRED/);
    await assert.rejects(auth.loginOptions(args,'owner-recovery'),/INVALID_REQUEST/);
  }
});

test('recovery requires the right academy, browser, origin, RP and verified new credential',async t=>{
  const pine=await fixture(t,'pine'),lake=await fixture(t,'lake');
  for (const [club,other] of [[pine,lake],[lake,pine]]) {
    const {recovery,browser,owner,origin,store,phone,session,auth}=club;
    const old=recovery.issue(owner).code;
    const pending=await recovery.options({code:old,browser});
    const {code}=recovery.issue(owner);
    assert.match(code,/^[A-F0-9]{64}$/);
    assert.notEqual(old,code);
    await assert.rejects(recovery.options({code:old,browser}),/RECOVERY_INVALID/);
    await assert.rejects(recovery.options({code:'',browser}),/RECOVERY_INVALID/);
    await assert.rejects(other.recovery.options({code,browser}),/RECOVERY_INVALID/);
    await assert.rejects(recovery.finish({...pending,browser,response:{}}),/SIGN_IN_EXPIRED/);
    const challenge=await recovery.options({code:code.toLowerCase().match(/.{8}/g).join('-'),browser});
    assert.equal(challenge.options.authenticatorSelection.userVerification,'required');
    const next=device(),response=next.register(challenge,origin);
    const fields={browser,challengeId:challenge.challengeId,response};
    await assert.rejects(recovery.finish({...fields,browser:secret()}),/SIGN_IN_EXPIRED/);
    await assert.rejects(other.recovery.finish(fields),/SIGN_IN_EXPIRED/);
    await assert.rejects(auth.verifyRegistration(fields),/SIGN_IN_EXPIRED/);
    await assert.rejects(auth.verifyLogin(fields),/SIGN_IN_EXPIRED/);
    for (const response of [next.register(challenge,other.origin),next.register(challenge,origin,{rp:new URL(other.origin).hostname}),
      next.register(challenge,origin,{flags:0x41}),next.register(challenge,origin,{flags:0x44}),phone.register(challenge,origin),{}])
      await assert.rejects(recovery.finish({...fields,response}),/PASSKEY_VERIFICATION_FAILED/);
    assert.deepEqual(auth.session(session.token).actor,owner);
    for (const table of ['coach_audit','staff_challenges','staff_invites','staff_sessions','staff_recovery']) {
      const rows=JSON.stringify(store.all('SELECT * FROM '+table));
      assert(!rows.includes(code)&&!rows.includes(old));
    }
    club.advance(300001);
    await assert.rejects(recovery.finish(fields),/SIGN_IN_EXPIRED/);
    await recovery.options({code,browser});
  }
});

test('owner recovery replaces all old access atomically and concurrent attempts have exactly one winner',async t=>{
  for (const slug of ['pine','lake']) {
    const {recovery,browser,owner,origin,store,storage,session,auth,phone,reopen}=await fixture(t,slug);
    const {code}=recovery.issue(owner);
    const earlier=auth.createVerifiedSession(owner.email);
    const login=await auth.loginOptions({address:owner.email,browser});
    const fresh=device(),second=device(),restarted=reopen();
    const attempt=async key=>{
      const request=await restarted.options({code,browser});
      return {browser,challengeId:request.challengeId,response:key.register(request,origin)};
    };
    const first=await attempt(fresh),parallel=await attempt(second);
    for (const fault of [/INSERT INTO staff_passkeys/,/INSERT INTO coach_audit/,/INSERT INTO staff_sessions/]) {
      storage.failOnce(fault);
      await assert.rejects(restarted.finish(first),/Simulated interruption/);
      assert(auth.session(session.token));
      assert.equal(store.get('SELECT id FROM staff_passkeys').id,phone.id);
      assert.equal(store.get('SELECT COUNT(*) n FROM staff_recovery').n,1);
    }
    const results=await Promise.allSettled([restarted.finish(first),restarted.finish(parallel)]);
    const wins=results.filter(r=>r.status==='fulfilled');
    assert.equal(wins.length,1);
    const winner=results[0].status==='fulfilled'?fresh:second;
    const current=wins[0].value;
    assert.equal(current.profile.sessionVersion,owner.sessionVersion+1);
    assert.equal(auth.session(current.token).actor.email,owner.email);
    assert.equal(auth.session(session.token),null);
    assert.equal(auth.session(earlier.token),null);
    assert.equal(store.get('SELECT COUNT(*) n FROM staff_recovery').n,0);
    assert.equal(store.get('SELECT COUNT(*) n FROM staff_sessions').n,1);
    assert.equal(store.get('SELECT COUNT(*) n FROM staff_passkeys').n,1);
    assert.equal(store.get('SELECT id FROM staff_passkeys').id,winner.id);
    await assert.rejects(auth.verifyLogin({...login,browser,response:phone.login(login,origin)}),/SIGN_IN_EXPIRED/);
    await assert.rejects(restarted.finish(first),/SIGN_IN_EXPIRED/);
    await assert.rejects(recovery.options({code,browser}),/RECOVERY_INVALID/);
    assert.throws(()=>recovery.issue(owner),/OWNER_ONLY/);
    const request=await auth.loginOptions({address:owner.email,browser});
    assert.equal((await auth.verifyLogin({...request,browser,response:winner.login(request,origin)})).profile.email,owner.email);
    assert.equal(store.get("SELECT COUNT(*) n FROM coach_audit WHERE action='owner-passkey-recovered'").n,1);
  }
});

test('staff replacement retains the account and assignments, revokes stale links and leaves other accounts signed in',async t=>{
  for (const slug of ['pine','lake']) {
    const {recovery,owner,origin,store,storage,session,auth,coaches,createSession,enroll,browser}=await fixture(t,slug);
    const staff={name:'Avery',role:'coach',email:'avery@'+slug+'.test'};
    const supervisor={name:'Jean',role:'super_admin',email:'jean@'+slug+'.test'};
    for (const account of [staff,supervisor]) coaches.saveUser(owner,account);
    const elevated=coaches.actor(supervisor.email);
    const previous=await enroll(auth.issueInvite(owner,staff.email),device());
    const sessionId=createSession(owner,sessionInput()).session.id;
    coaches.assign(owner,{email:staff.email,sessionId,assigned:true});
    const target={email:staff.email};
    for (const claimant of [previous.profile,elevated,{...elevated,role:'owner'},{...owner,sessionVersion:99}]) {
      assert.throws(()=>recovery.replace(claimant,target),/OWNER_ONLY/);
      assert.throws(()=>recovery.issue(claimant),/OWNER_ONLY/);
    }
    assert.throws(()=>recovery.replace(owner,{email:owner.email}),/INVALID_REPLACEMENT/);
    storage.failOnce(/INSERT INTO staff_invites/);
    assert.throws(()=>recovery.replace(owner,target),/Simulated interruption/);
    assert(auth.session(previous.token));
    const one=recovery.replace(owner,target);
    assert.equal(new URL(one.url).origin,origin);
    assert.equal(auth.session(previous.token),null);
    assert(auth.session(session.token));
    const pending=await auth.registrationOptions({token:token(one),browser});
    const two=recovery.replace(owner,target);
    await assert.rejects(auth.verifyRegistration({...pending,browser,response:device().register(pending,origin)}),/SIGN_IN_EXPIRED/);
    await assert.rejects(enroll(one,device()),/INVITE_EXPIRED/);
    const signed=await enroll(two,device());
    assert.equal(signed.profile.role,staff.role);
    assert.equal(signed.profile.sessionVersion,previous.profile.sessionVersion+2);
    assert(coaches.canSession(signed.profile,sessionId));
    assert.equal(store.get('SELECT COUNT(*) n FROM staff_passkeys WHERE email=?',staff.email).n,1);
    coaches.saveUser(owner,{...staff,active:false,expectedVersion:signed.profile.sessionVersion});
    assert.throws(()=>recovery.replace(owner,target),/ACCOUNT_NOT_ACTIVE/);
    const link=recovery.replace(owner,{email:supervisor.email});
    assert.equal((await enroll(link,device())).profile.familyAccess,true);
    assert.deepEqual(store.all('PRAGMA foreign_key_check'),[]);
  }
});

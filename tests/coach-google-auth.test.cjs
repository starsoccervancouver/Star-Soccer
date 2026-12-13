const {test}=require('node:test'),assert=require('node:assert/strict'),{createHash}=require('node:crypto');
const modules=Promise.all([import('../private-attendance/sqlite-store.mjs'),import('../private-attendance/coach-store.mjs'),import('../private-attendance/coach-google-auth.mjs'),import('jose')]);
let keyPromise;
test('automatic Google return requires a fresh token from exactly the previous active subject',async t=>{
 const x=await setup(t);
 const finish=(flow,resume)=>x.google.finish({state:flow.state,code:flow.code,browser:x.browser,resume});
 const manual=await finish(await x.prepare()),resume=manual.googleReturn;
 assert.match(resume,/^\d{13}\.[\w-]{43}$/);
 assert.equal(x.google.canResume(resume),false,'No immediate callback loop');
 x.advance(12*3600000);
 assert.equal(x.google.canResume(resume),true);
 assert.equal(x.google.canResume(resume.slice(0,-2)+'**'),false);
 await assert.rejects(x.prepare({},{resume:'forged'}),/GOOGLE_SIGN_IN_EXPIRED/);
 await assert.rejects(x.prepare({},{resume,operationsPreview:true}),/GOOGLE_SIGN_IN_EXPIRED/);
 const route='#view=books',auto=await x.prepare({},{resume,returnFragment:route});
 assert.equal(auto.url.searchParams.get('prompt'),'none');
 assert.equal(auto.url.searchParams.get('login_hint'),auto.claims.sub);
 assert(!auto.url.href.includes(resume));assert(!auto.url.href.includes('books'));
 assert.equal(x.sessions.length,1,'A remembered browser alone cannot authorize a session');
 await assert.rejects(finish(auto,undefined),/GOOGLE_SIGN_IN_EXPIRED/);
 const verified=await finish(auto,resume);
 assert.equal(verified.returnFragment,route);assert.equal(x.sessions.length,2);
 await assert.rejects(finish(auto,resume),/GOOGLE_SIGN_IN_EXPIRED/);
 const cancelled=await x.prepare({},{resume,returnFragment:route});
 const flow={state:cancelled.state,browser:x.browser,resume};
 assert.throws(()=>x.google.cancelResume({...flow,browser:'w'.repeat(43)}),/GOOGLE_SIGN_IN_EXPIRED/);
 assert.equal(x.google.cancelResume(flow),route);
 await assert.rejects(finish(cancelled,resume),/GOOGLE_SIGN_IN_EXPIRED/);
 const alternate={email:'coach@fixture.test',hd:'fixture.test',sub:'other-fixture-subject'};
 x.coaches.saveUser(x.owner,{email:alternate.email,name:'Other account',role:'coach'});
 await assert.rejects(finish(await x.prepare(alternate,{resume}),resume),/GOOGLE_ACCOUNT_CHANGED/);
 assert.equal(x.sessions.length,2);
 const linked=await finish(await x.prepare(alternate));
 x.advance(120000);
 assert.equal(x.google.canResume(linked.googleReturn),true);
 const beforeRevocation=await x.prepare(alternate,{resume:linked.googleReturn});
 x.coaches.saveUser(x.owner,{email:alternate.email,name:'Other account',role:'coach',active:false,expectedVersion:1});
 assert.equal(x.google.canResume(linked.googleReturn),false);
 await assert.rejects(finish(beforeRevocation,linked.googleReturn),/GOOGLE_SIGN_IN_EXPIRED/);
 x.advance(30*86400000);
 assert.equal(x.google.canResume(resume),false);
});

test('the host-only Google preference stays private and clears on sign-out or failed return',async t=>{
 const x=await setup(t);
 const [{createCoachAuth},{createCoachHandler}]=await Promise.all([
  import('../private-attendance/coach-auth.mjs'),import('../private-attendance/coach-http.mjs')]);
 const {store,coaches}=x,origin='https://attendance.starsoccer.ca';
 const auth=createCoachAuth({store,coaches,origin,clock:x.now});
 const first=await x.prepare();
 const googleAuth={...x.google,finish:async options=>{
  const result=await x.google.finish(options);
  return {...result,...auth.createVerifiedSession(result.profile.email)};
 }};
 const handler=createCoachHandler({auth,coaches,origin,googleAuth,clock:x.now,assets:{},cookieKey:'fixture-only-'.repeat(4)});
 const api=(path,cookie,body,csrf)=>handler(new Request(origin+'/workspace/api/'+path,{method:body?'POST':'GET',
  headers:{cookie,origin,'Content-Type':'application/json','X-CSRF-Token':csrf||''},body:JSON.stringify(body)}));
 const callback=await api('auth/google/callback?state='+first.state+'&code='+first.code,'__Host-ss_google_flow='+x.browser);
 const cookies=callback.headers.getSetCookie(),pick=name=>cookies.find(c=>c.startsWith(name+'=')).split(';')[0];
 const staff=pick('__Host-ss_staff'),marker=pick('__Host-ss_google_return');
 assert.match(cookies.find(c=>c.startsWith(marker)),/Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000/);
 assert(!marker.includes(x.owner.email));assert(!marker.includes(first.claims.sub));
 x.advance(120000);
 const signed=await (await api('bootstrap',staff+'; '+marker)).json();
 assert(!signed.resumeGoogle);assert.equal(signed.profile.email,x.owner.email);
 const anon=await api('bootstrap',marker),b=await anon.json();
 assert.equal(b.resumeGoogle,true);assert.equal(b.profile,null);
 assert(!JSON.stringify(b).includes(marker.split('=')[1]));
 const browser=anon.headers.get('set-cookie').split(';')[0];
 assert.equal((await api('auth/google/start',browser,{automatic:true},b.csrfToken)).status,401);
 const start=await api('auth/google/start',browser+'; '+marker,{automatic:true},b.csrfToken);
 const destination=new URL((await start.json()).url);
 assert.equal(destination.searchParams.get('prompt'),'none');
 const refused=await api('auth/google/callback?error=interaction_required&state='+destination.searchParams.get('state'),marker);
 assert.equal(refused.headers.get('location'),'/workspace#google-interactive');
 const cleared=res=>res.headers.getSetCookie().some(c=>/^__Host-ss_google_return=;.*Max-Age=0/.test(c));
 assert(cleared(refused));
 const out=await api('logout',staff+'; '+marker,{},signed.csrfToken);
 assert(cleared(out));assert.equal(auth.session(staff.split('=')[1]),null);
});

test('sign-in restores the requested Coach Desk page and expires its private route with the flow',async t=>{
 const x=await setup(t),fragment='#view=families&family=rec00000000000001';
 const first=await x.prepare({},{returnFragment:fragment});
 assert(!first.url.href.includes('rec00000000000001'));
 const completed=await x.google.finish({state:first.state,code:first.code,browser:x.browser});
 assert.equal(completed.returnFragment,fragment);
 assert.equal(x.store.get('SELECT COUNT(*) AS n FROM staff_google_flow_routes').n,0);
 await x.prepare({},{returnFragment:fragment});
 const next=await x.prepare();
 const home=await x.google.finish({state:next.state,code:next.code,browser:x.browser});
 assert.equal(home.returnFragment,undefined);
 assert.equal(x.store.get('SELECT COUNT(*) AS n FROM staff_google_flow_routes').n,0);
});
test('a player profile link survives sign-in only with an exact player route',async t=>{
 const x=await setup(t),fragment='#view=profiles&player=rec00000000000002';
 const first=await x.prepare({},{returnFragment:fragment});
 assert(!first.url.href.includes('rec00000000000002'));
 assert.equal((await x.google.finish({state:first.state,code:first.code,browser:x.browser})).returnFragment,fragment);
 const {coachReturnFragment}=await import('../private-attendance/coach-path.mjs');
 for(const invalid of [fragment+'&section=notes',fragment.replace('profiles','books'),fragment.slice(0,-1)])assert.equal(coachReturnFragment(invalid),'');
});
test('an exact Books receipt link survives Google sign-in without exposing its IDs to Google',async t=>{
 const x=await setup(t),{coachReturnFragment}=await import('../private-attendance/coach-path.mjs');
 for(const kind of ['family','player']){
  const fragment='#view=books&balance='+kind+'-rec00000000000002&receipt=rec00000000000003';
  const flow=await x.prepare({},{returnFragment:fragment});
  assert(!flow.url.href.includes('rec0000000000000'));
  assert.equal((await x.google.finish({state:flow.state,code:flow.code,browser:x.browser})).returnFragment,fragment);
  for(const invalid of [fragment+'&section=notes',fragment.replace(kind+'-','booking-'),fragment.slice(0,-1)])assert.equal(coachReturnFragment(invalid),'');
 }
});
test('report-item sign-in restores an exact private identifier within its category',async t=>{
 const x=await setup(t),{coachReturnFragment}=await import('../private-attendance/coach-path.mjs');
 const digest='r'.repeat(43),gmailId='abcd1234ef56';
 for(const [kind,id] of [['registrations',digest],['inquiries',gmailId]]){
  const fragment='#view=reports&filter='+kind+'&item='+id;
  const flow=await x.prepare({},{returnFragment:fragment});
  assert(!flow.url.href.includes(id));
  assert.equal((await x.google.finish({state:flow.state,code:flow.code,browser:x.browser})).returnFragment,fragment);
  for(const invalid of [fragment+'.'+digest,fragment+'&filter=other',fragment.replace(kind,'all'),fragment.replace('reports','books')]){
   assert.equal(coachReturnFragment(invalid),'');
  }
 }
 assert.equal(coachReturnFragment('#view=reports&filter=payments&item='+gmailId),'');
});
test('operations preview requires a linked owner and never creates a staff session',async t=>{
 const x=await setup(t);
 const finish=flow=>x.google.finish({state:flow.state,code:flow.code,browser:x.browser});
 const preview=()=>x.prepare({},{operationsPreview:true});
 await assert.rejects(()=>preview().then(finish),/GOOGLE_ACCOUNT_NOT_LINKED/);
 await finish(await x.prepare());
 const flow=await preview();
 assert.match(flow.state,/^preview\./);
 assert.equal((await finish(flow)).previewOwner.email,x.owner.email);
 assert.deepEqual(x.sessions,[x.owner.email]);
});
async function setup(t){const [{openStore},{createCoachStore,OWNER_EMAIL},{createCoachGoogleAuth,GOOGLE_COACH_REDIRECT},jose]=await modules;keyPromise??=jose.generateKeyPair('RS256');const keys=await keyPromise,store=openStore();t.after(()=>store.close());const coaches=createCoachStore({store}),owner=coaches.actor(OWNER_EMAIL),clientId='test-client.apps.googleusercontent.com',clientSecret='fixture-secret-not-live',browser='b'.repeat(43);let now=Date.now(),responseToken='',calls=[],sessions=[],networkFailure=false;
 const google=createCoachGoogleAuth({store,coaches,auth:{createVerifiedSession:address=>{sessions.push(address);return {profile:coaches.actor(address),token:'fixture-session'};}},clientId,clientSecret,clock:()=>now,keyResolver:keys.publicKey,fetchFn:async(url,options)=>{assert.equal(url,'https://oauth2.googleapis.com/token');assert.equal(options.redirect,'manual');assert.equal(options.method,'POST');calls.push(new URLSearchParams(options.body));if(networkFailure)throw Error('fixture network failure');return new Response(JSON.stringify({id_token:responseToken,access_token:'unused-secret'}),{status:200});}});
 async function prepare(overrides={},opts={}){const flow=google.start({browser,resume:opts.resume,operationsPreview:opts.operationsPreview,returnFragment:opts.returnFragment}),url=new URL(flow.url),seconds=Math.floor(now/1000),claims={iss:'https://accounts.google.com',aud:clientId,sub:'fixture-owner-subject',iat:seconds,exp:seconds+3600,nonce:url.searchParams.get('nonce'),email:OWNER_EMAIL,email_verified:true,...overrides};responseToken=await new jose.SignJWT(claims).setProtectedHeader({alg:opts.alg||'RS256'}).sign(opts.key||keys.privateKey);return {...flow,url,claims,code:'fixture-google-code'};}
 return {store,coaches,owner,google,clientId,clientSecret,browser,sessions,calls,prepare,redirect:GOOGLE_COACH_REDIRECT,advance:ms=>{now+=ms;},token:value=>{responseToken=value;},networkFailure:()=>{networkFailure=true;},now:()=>now};}

test('Google code flow uses exact redirect, minimal scopes, nonce/state and PKCE, with hashed state/browser storage',async t=>{const x=await setup(t),flow=await x.prepare(),params=flow.url.searchParams,row=x.store.get('SELECT * FROM staff_google_flows');assert.equal(flow.url.origin,'https://accounts.google.com');assert.equal(params.get('redirect_uri'),x.redirect);assert.equal(params.get('scope'),'openid email');assert.equal(params.get('access_type'),'online');assert.equal(params.get('prompt'),null);assert.equal(params.get('response_type'),'code');assert.equal(params.get('code_challenge_method'),'S256');assert(!JSON.stringify(row).includes(flow.state));assert(!JSON.stringify(row).includes(x.browser));const result=await x.google.finish({code:flow.code,state:flow.state,browser:x.browser});assert.equal(result.profile.role,'owner');assert.equal(x.sessions.length,1);assert.equal(x.calls[0].get('redirect_uri'),x.redirect);assert.equal(x.calls[0].get('client_secret'),x.clientSecret);assert.equal(createHash('sha256').update(x.calls[0].get('code_verifier')).digest('base64url'),params.get('code_challenge'));assert.equal(x.store.all('SELECT * FROM staff_google_flows').length,0);assert.equal(x.store.get('SELECT subject FROM staff_google_accounts').subject,flow.claims.sub);});

test('callback requires correct unexpired state and browser binding, and state cannot be reused',async t=>{const x=await setup(t),flow=await x.prepare();await assert.rejects(()=>x.google.finish({code:flow.code,state:flow.state,browser:'c'.repeat(43)}),/GOOGLE_SIGN_IN_EXPIRED/);assert.equal(x.calls.length,0);await x.google.finish({code:flow.code,state:flow.state,browser:x.browser});await assert.rejects(()=>x.google.finish({code:flow.code,state:flow.state,browser:x.browser}),/GOOGLE_SIGN_IN_EXPIRED/);assert.equal(x.calls.length,1);const expired=await x.prepare();x.advance(600001);await assert.rejects(()=>x.google.finish({code:expired.code,state:expired.state,browser:x.browser}),/GOOGLE_SIGN_IN_EXPIRED/);assert.equal(x.calls.length,1);});

test('only preapproved active accounts receive Google sessions; token identity never supplies roles',async t=>{const x=await setup(t),unapproved=await x.prepare({email:'unknown@gmail.com',role:'owner'});await assert.rejects(()=>x.google.finish({code:unapproved.code,state:unapproved.state,browser:x.browser}),/ACCOUNT_NOT_ACTIVE/);assert.equal(x.sessions.length,0);assert.equal(x.store.get('SELECT COUNT(*) AS n FROM coach_users').n,1);x.coaches.saveUser(x.owner,{email:'coach@gmail.com',name:'Fixture coach',role:'coach'});const approved=await x.prepare({email:'coach@gmail.com',sub:'fixture-coach-sub',role:'owner'}),result=await x.google.finish({code:approved.code,state:approved.state,browser:x.browser});assert.equal(result.profile.role,'coach');x.coaches.saveUser(x.owner,{email:'coach@gmail.com',name:'Fixture coach',role:'coach',active:false,expectedVersion:1});const disabled=await x.prepare({email:'coach@gmail.com',sub:'fixture-coach-sub'});await assert.rejects(()=>x.google.finish({code:disabled.code,state:disabled.state,browser:x.browser}),/ACCOUNT_NOT_ACTIVE/);assert.equal(x.sessions.length,1);});

test('wrong issuer, audience, nonce, verification, issued/expiry times and unsigned tokens fail closed',async t=>{const x=await setup(t);for(const claims of [{iss:'https://evil.test'},{aud:'other.apps.googleusercontent.com'},{azp:'other.apps.googleusercontent.com'},{nonce:'wrong'},{email_verified:false},{email_verified:'true'},{iat:Math.floor(x.now()/1000)+120},{iat:Math.floor(x.now()/1000)-700},{exp:Math.floor(x.now()/1000)-1},{sub:''}]){const flow=await x.prepare(claims);await assert.rejects(()=>x.google.finish({code:flow.code,state:flow.state,browser:x.browser}),/GOOGLE_SIGN_IN_FAILED/);}const unsigned=await x.prepare();x.token('eyJhbGciOiJub25lIn0.e30.');await assert.rejects(()=>x.google.finish({code:unsigned.code,state:unsigned.state,browser:x.browser}),/GOOGLE_SIGN_IN_FAILED/);assert.equal(x.sessions.length,0);assert.equal(x.store.all('SELECT * FROM staff_google_accounts').length,0);});

test('stable Google subject is pinned and cannot be replaced by another account claiming the same email',async t=>{const x=await setup(t),first=await x.prepare();await x.google.finish({code:first.code,state:first.state,browser:x.browser});const changed=await x.prepare({sub:'different-subject'});await assert.rejects(()=>x.google.finish({code:changed.code,state:changed.state,browser:x.browser}),/GOOGLE_ACCOUNT_CHANGED/);assert.equal(x.sessions.length,1);const again=await x.prepare();await x.google.finish({code:again.code,state:again.state,browser:x.browser});assert.equal(x.sessions.length,2);});

test('non-Google mailbox claims require a verified Workspace hosted-domain claim, and network failures consume state',async t=>{const x=await setup(t);x.coaches.saveUser(x.owner,{email:'coach@example.test',name:'Workspace coach',role:'coach'});const unsupported=await x.prepare({email:'coach@example.test',sub:'workspace-sub'});await assert.rejects(()=>x.google.finish({code:unsupported.code,state:unsupported.state,browser:x.browser}),/GOOGLE_ACCOUNT_NOT_SUPPORTED/);const workspace=await x.prepare({email:'coach@example.test',sub:'workspace-sub',hd:'example.test'});assert.equal((await x.google.finish({code:workspace.code,state:workspace.state,browser:x.browser})).profile.role,'coach');const failed=await x.prepare();x.networkFailure();await assert.rejects(()=>x.google.finish({code:failed.code,state:failed.state,browser:x.browser}),/GOOGLE_SIGN_IN_FAILED/);await assert.rejects(()=>x.google.finish({code:failed.code,state:failed.state,browser:x.browser}),/GOOGLE_SIGN_IN_EXPIRED/);});

test('renamed Google account retains its established coach identity and record ownership',async t=>{
 const x=await setup(t),first=await x.prepare();
 await x.google.finish({code:first.code,state:first.state,browser:x.browser});
 x.store.run('INSERT INTO coach_notes(id,author_email,session_id,category,body,created_at,updated_at,version) VALUES(?,?,?,?,?,?,?,?)','rename-note',x.owner.email,'fixture-session','General','Keep this note','2026-01-01','2026-01-01',1);
 x.store.run('INSERT INTO coach_plans VALUES(?,?,?,?,?)','fixture-session',JSON.stringify({objective:'Keep this plan'}),x.owner.email,'2026-01-01',1);
 const notesBefore=x.store.all('SELECT * FROM coach_notes'),plansBefore=x.store.all('SELECT * FROM coach_plans');
 const renamed=await x.prepare({email:'Romeo@example.test',hd:'example.test'});
 const result=await x.google.finish({code:renamed.code,state:renamed.state,browser:x.browser});
 assert.equal(result.profile.email,x.owner.email);assert.equal(result.profile.role,'owner');
 assert.equal(result.profile.displayEmail,'Romeo@example.test');
 assert.equal(x.coaches.actor(x.owner.email).displayEmail,'Romeo@example.test');
 assert.equal(x.store.get('SELECT display_email FROM coach_users WHERE email=?',x.owner.email).display_email,'Romeo@example.test');
 assert.equal(x.sessions.at(-1),x.owner.email);
 assert.deepEqual(x.store.all('SELECT * FROM coach_notes'),notesBefore);
 assert.deepEqual(x.store.all('SELECT * FROM coach_plans'),plansBefore);
 assert.equal(x.store.get('SELECT COUNT(*) AS n FROM coach_users').n,1);
 assert.equal(x.store.get('SELECT COUNT(*) AS n FROM staff_google_accounts').n,1);
 assert.equal(x.store.get('SELECT email FROM staff_google_accounts').email,x.owner.email);
 const unrelated=await x.prepare({email:'romeo@example.test',hd:'example.test',sub:'different-google-account'});
 await assert.rejects(()=>x.google.finish({code:unrelated.code,state:unrelated.state,browser:x.browser}),/ACCOUNT_NOT_ACTIVE/);
});

test('renamed coaches retain their role and disabled accounts cannot regain access',async t=>{
 const x=await setup(t);x.coaches.saveUser(x.owner,{email:'coach@gmail.com',name:'Fixture coach',role:'coach'});
 const first=await x.prepare({email:'coach@gmail.com',sub:'coach-sub'});
 await x.google.finish({code:first.code,state:first.state,browser:x.browser});
 const renamed=await x.prepare({email:'renamed@example.test',hd:'example.test',sub:'coach-sub',role:'owner'});
 const result=await x.google.finish({code:renamed.code,state:renamed.state,browser:x.browser});
 assert.equal(result.profile.role,'coach');assert.equal(result.profile.email,'coach@gmail.com');
 assert.equal(result.profile.displayEmail,'renamed@example.test');
 x.coaches.saveUser(x.owner,{email:'coach@gmail.com',name:'Fixture coach',role:'coach',active:false,expectedVersion:1});
 const disabled=await x.prepare({email:'disabled-rename@example.test',hd:'example.test',sub:'coach-sub'});
 await assert.rejects(()=>x.google.finish({code:disabled.code,state:disabled.state,browser:x.browser}),/ACCOUNT_NOT_ACTIVE/);
 assert.equal(x.store.get('SELECT display_email FROM coach_users WHERE email=?','coach@gmail.com').display_email,'renamed@example.test');
});

test('a Google email rename never merges existing approved accounts',async t=>{
 const x=await setup(t),first=await x.prepare();await x.google.finish({code:first.code,state:first.state,browser:x.browser});
 x.coaches.saveUser(x.owner,{email:'other@example.test',name:'Other coach',role:'coach'});
 const collision=await x.prepare({email:'other@example.test',hd:'example.test'});
 await assert.rejects(()=>x.google.finish({code:collision.code,state:collision.state,browser:x.browser}),/GOOGLE_ACCOUNT_CHANGED/);
 assert.equal(x.sessions.length,1);assert.equal(x.coaches.actor('other@example.test').role,'coach');
 assert.equal(x.coaches.actor(x.owner.email).displayEmail,first.claims.email);
 assert.equal(x.store.get('SELECT display_email FROM coach_users WHERE email=?',x.owner.email).display_email,first.claims.email);
 assert.equal(x.store.get('SELECT display_email FROM coach_users WHERE email=?','other@example.test').display_email,null);
});

test('unverified renamed Google email cannot overwrite the last verified display email',async t=>{
 const x=await setup(t),first=await x.prepare();
 await x.google.finish({code:first.code,state:first.state,browser:x.browser});
 const unverified=await x.prepare({email:'unverified@example.test',hd:'example.test',email_verified:false});
 await assert.rejects(()=>x.google.finish({code:unverified.code,state:unverified.state,browser:x.browser}),/GOOGLE_SIGN_IN_FAILED/);
 assert.equal(x.sessions.length,1);
 assert.equal(x.coaches.actor(x.owner.email).email,x.owner.email);
 assert.equal(x.coaches.actor(x.owner.email).displayEmail,first.claims.email);
 assert.equal(x.store.get('SELECT display_email FROM coach_users WHERE email=?',x.owner.email).display_email,first.claims.email);
});

const {test}=require('node:test'),assert=require('node:assert/strict');
test('the public entry document is compressed without transforming or caching private responses',async()=>{
 const {serveCoachAssets}=await import('../private-attendance/cloudflare/coach-assets.mjs');
 const {brotliDecompressSync,gunzipSync}=require('node:zlib');
 for(const url of ['https://starsoccer.ca/coachdesk','https://attendance.starsoccer.ca/workspace']){
  const identity=await serveCoachAssets(new Request(url)).text();
  const opening=identity.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(opening&&identity.indexOf(opening[0])<identity.indexOf('rel="stylesheet"'));
  const openingHash=require('node:crypto').createHash('sha256').update(opening[1]).digest('base64');
  const policy=serveCoachAssets(new Request(url)).headers.get('Content-Security-Policy');
  assert.equal(policy.split('; ').find(item=>item.startsWith('script-src')),"script-src 'self' 'sha256-"+openingHash+"'");
  for(const [accept,coding] of [['gzip, deflate, br','br'],['gzip;q=1, br;q=0.5','gzip'],['*;q=1, br;q=0','gzip'],['br;q=0, gzip;q=0','identity']]){
   const response=serveCoachAssets(new Request(url,{headers:{'Accept-Encoding':accept}}));
   assert.equal(response.headers.get('Vary'),'Accept-Encoding');
   assert.equal(response.headers.get('Cache-Control'),'no-store, no-transform');
   assert.equal(response.headers.get('Content-Encoding'),coding==='identity'?null:coding);
   const bytes=Buffer.from(await response.arrayBuffer());
   if(coding==='identity')assert.equal(bytes.toString(),identity);
   else{
    const decode=coding==='br'?brotliDecompressSync:gunzipSync;
    assert.equal(decode(bytes).toString(),identity);
    assert(bytes.length<Buffer.byteLength(identity)/3,'Most of the first HTML transfer should be eliminated');
   }
  }
  const head=new Request(url,{method:'HEAD',headers:{'Accept-Encoding':'br, gzip'}});
  Object.defineProperty(head,'cf',{value:{clientAcceptEncoding:'gzip'}});
  const response=serveCoachAssets(head);
  assert.equal(response.headers.get('Content-Encoding'),'gzip');assert.equal((await response.arrayBuffer()).byteLength,0);
  assert.equal(serveCoachAssets(new Request(url,{headers:{'Accept-Encoding':'*;q=0'}})).status,406);
  assert.equal(serveCoachAssets(new Request(url+'/api/bootstrap',{headers:{'Accept-Encoding':'br'}})),null);
 }
});
test('saved and search links strip query parameters only at exact public Coach Desk entries',async()=>{
 const {serveCoachAssets}=await import('../private-attendance/cloudflare/coach-assets.mjs');
 const {publicCoachBuilds}=await import('../private-attendance/cloudflare/assets.generated.mjs');
 for(const [base,build] of Object.entries(publicCoachBuilds)){
  const origin=base==='/workspace'?'https://attendance.starsoccer.ca':'https://starsoccer.ca';
  const query='?utm_source=google&gclid=saved&next=https%3A%2F%2Fother.test%2F';
  for(const path of [base,base+'/'])for(const method of ['GET','HEAD']){
   const response=serveCoachAssets(new Request(origin+path+query+'#view=books',{method}));
   assert.equal(response.status,302);
   assert.equal(response.headers.get('Location'),base,'No query or fragment override');
   assert.equal(response.headers.get('Cache-Control'),'no-store');
   assert.equal(response.headers.get('Referrer-Policy'),'no-referrer');
   assert.equal(response.headers.has('Set-Cookie'),false);
   assert.equal(await response.text(),'');
   assert.equal(serveCoachAssets(new Request(origin+base,{method})).status,200);
  }
  for(const path of [base+'-extra',base+'//',base+'/api/bootstrap',base+'/api/auth/google/callback',build.jsPath,build.cssPath]){
   assert.equal(serveCoachAssets(new Request(origin+path+query)),null);
  }
  assert.equal(serveCoachAssets(new Request(origin+base+query,{method:'POST'})),null);
 }
});
test('script and stylesheet downloads serve precompressed variants on both Coach Desk entries',async()=>{
 const {serveCoachAssets}=await import('../private-attendance/cloudflare/coach-assets.mjs');
 const {publicCoachBuilds}=await import('../private-attendance/cloudflare/assets.generated.mjs');
 const {brotliDecompressSync,gunzipSync}=require('node:zlib');
 for(const [base,build] of Object.entries(publicCoachBuilds)){
  const origin=base==='/workspace'?'https://attendance.starsoccer.ca':'https://starsoccer.ca';
  for(const type of ['js','css']){
   const url=origin+build[type+'Path'];
   const uncompressed=serveCoachAssets(new Request(url));
   assert.equal(await uncompressed.text(),build[type]);
   for(const [encoding,unpack] of [['br',brotliDecompressSync],['gzip',gunzipSync]]){
    const headers={'Accept-Encoding':encoding};
    const compressed=serveCoachAssets(new Request(url,{headers}));
    assert.equal(compressed.headers.get('Content-Encoding'),encoding);
    assert.equal(compressed.headers.get('Vary'),'Accept-Encoding');
    assert.match(compressed.headers.get('Cache-Control'),/immutable, no-transform/);
    assert.notEqual(compressed.headers.get('ETag'),uncompressed.headers.get('ETag'));
    const bytes=Buffer.from(await compressed.arrayBuffer());
    assert.equal(bytes.length,Number(compressed.headers.get('Content-Length')));
    assert.equal(unpack(bytes).toString(),build[type]);
    const head=serveCoachAssets(new Request(url,{headers,method:'HEAD'}));
    assert.equal(head.headers.get('Content-Length'),String(bytes.length));
    assert.equal((await head.arrayBuffer()).byteLength,0);
    headers['If-None-Match']=compressed.headers.get('ETag');
    assert.equal(serveCoachAssets(new Request(url,{headers})).status,304);
    headers['Accept-Encoding']='identity';
    assert.equal(serveCoachAssets(new Request(url,{headers})).status,200);
   }
  }
 }
});
test('public bundles bypass the coordinator; private APIs and parent routes retain their writer',async()=>{
 const [{default:worker},{publicCoachBuilds:builds,coachBuildMetrics:metrics}]=await Promise.all([import('../private-attendance/cloudflare/production-worker.mjs'),import('../private-attendance/cloudflare/assets.generated.mjs')]);
 let calls=0;const env={ATTENDANCE_MODE:'live',LIVE_EMAIL_SENDS:'false',OWNER_APPROVED:'true',ADMIN_KEY:'preview',COOKIE_KEY:'preview',AIRTABLE_TOKEN:'preview',AIRTABLE_CONFIG:'{}',COACH_DASHBOARD_ENABLED:'true',COACH_MAIN_ORIGIN:'https://starsoccer.ca',COACH_MAIN_PATH:'/coachdesk',COACH_MAIN_SIGNIN_READY:'true',ATTENDANCE_COORDINATOR:{idFromName:()=>1,get:()=>({fetch:()=>{calls++;return new Response('private',{headers:{'Cache-Control':'no-store'}});}})}};
 const expectedMark=require('node:fs').readFileSync(require('node:path').join(__dirname,'../private-attendance/web/coach-desk-mark.svg'),'utf8');
 for(const [origin,base]of [['https://starsoccer.ca','/coachdesk'],['https://attendance.starsoccer.ca','/workspace']]){
  const saved=await worker.fetch(new Request(origin+base+'?utm_source=google'),env);
  assert.equal(saved.status,302);assert.equal(saved.headers.get('location'),base);
  const page=await worker.fetch(new Request(origin+base),env);assert.equal(page.status,200);assert.equal(page.headers.get('cache-control'),'no-store, no-transform');const html=await page.text();assert.equal((html.match(/<script[^>]+src=/g)||[]).length,1);assert.equal((html.match(/rel="stylesheet"/g)||[]).length,1);assert(html.includes(builds[base].jsPath));
  const logos = [...html.matchAll(/<img data-club-logo src="([^"]+)"/g)].map(match => match[1]);
  assert.equal(logos.length, 3,'Sign-in, opening Overview and workspace use the club logo');
  assert.equal(new Set(logos).size, 1,'All three views reuse a single cached image');
  assert(logos[0].startsWith(base+'/assets/logo.'));
  const displayLogo = await worker.fetch(new Request(origin+logos[0]),env);
  assert.equal(displayLogo.headers.get('content-type'),'image/webp'); assert.match(displayLogo.headers.get('cache-control'),/immutable/);
  const logoBytes = Buffer.from(await displayLogo.arrayBuffer()); assert.equal(logoBytes.toString('ascii',8,12),'WEBP');
  assert(logoBytes.length < 40000,'Coach Desk must use the small display logo');
  for(const font of ['manrope','instrument-serif']){
   const legacyPath=base+'/assets/'+font+'.woff2';
   const fontPath=builds[base].css.match(new RegExp(base+'/assets/'+font+'\\.[a-f0-9]{20}\\.woff2'))?.[0];
   assert(fontPath);
   if(font==='manrope')assert(html.includes('href="'+fontPath+'"'),'Preload and CSS must share the font');
   const current=await worker.fetch(new Request(origin+fontPath),env);
   const legacy=await worker.fetch(new Request(origin+legacyPath),env);
   assert.equal(current.status,200);assert.equal(current.headers.get('content-type'),'font/woff2');
   assert.match(current.headers.get('cache-control'),/immutable/);
   assert.match(legacy.headers.get('cache-control'),/must-revalidate/);
   assert.deepEqual(Buffer.from(await current.arrayBuffer()),Buffer.from(await legacy.arrayBuffer()));
  }
  const response=await worker.fetch(new Request(origin+builds[base].jsPath,{headers:{cookie:'__Host-ss_staff=fictional'}}),env);assert.equal(response.status,200);assert.match(response.headers.get('cache-control'),/immutable/);assert(!response.headers.has('set-cookie'));assert.equal(await response.text(),builds[base].js);
  const conditional=await worker.fetch(new Request(origin+builds[base].jsPath,{headers:{'If-None-Match':response.headers.get('etag')}}),env);assert.equal(conditional.status,304);assert.equal(await conditional.text(),'');
  const compressed=await worker.fetch(new Request(origin+builds[base].jsPath,{headers:{'If-None-Match':'W/'+response.headers.get('etag')}}),env);assert.equal(compressed.status,304);
  assert.equal((await worker.fetch(new Request(origin+builds[base].cssPath,{method:'HEAD'}),env)).status,200);
  const logo=await worker.fetch(new Request(origin+base+'/assets/logo.svg'),env);assert.equal(logo.status,200);assert.match(logo.headers.get('cache-control'),/must-revalidate/);
  const markPath=base+'/assets/coach-desk-mark.svg';
  assert(html.includes('href="'+markPath+'"'),'favicon uses the correct Coach Desk entry path');
  const mark=await worker.fetch(new Request(origin+markPath),env);
  assert.equal(mark.status,200);assert.equal(mark.headers.get('content-type'),'image/svg+xml');
  assert.equal(await mark.text(),expectedMark);assert.match(mark.headers.get('cache-control'),/must-revalidate/);
  const revalidated=await worker.fetch(new Request(origin+markPath,{headers:{'If-None-Match':mark.headers.get('etag')}}),env);
  assert.equal(revalidated.status,304);
 }
 assert.equal(calls,0,'No public asset touches the private writer');
 const pending={...env,COACH_MAIN_SIGNIN_READY:'false'};
 const shortcut=await worker.fetch(new Request('https://starsoccer.ca/coachdesk'),pending);assert.equal(shortcut.status,302);assert.equal(shortcut.headers.get('location'),'https://attendance.starsoccer.ca/workspace');assert.equal(shortcut.headers.get('cache-control'),'no-store');
 assert.equal((await worker.fetch(new Request('https://starsoccer.ca/coachdesk/api/bootstrap'),pending)).status,404);assert.equal(calls,0);
 await worker.fetch(new Request('https://starsoccer.ca/coachdesk/api/desk'),env);await worker.fetch(new Request('https://attendance.starsoccer.ca/respond?token=private'),env);assert.equal(calls,2);
 assert.equal((await worker.fetch(new Request('https://starsoccer.ca/coachdesk-unrelated'),env)).status,404);assert.equal((await worker.fetch(new Request('https://evil.test/coachdesk'),env)).status,404);assert.equal((await worker.fetch(new Request('https://attendance.starsoccer.ca/coachdesk'),env)).status,404);
 assert(metrics.bundleBytes<metrics.sourceBytes);assert(metrics.bundleGzipBytes<metrics.sourceGzipBytes);assert.equal(metrics.bundleRequests,2);
});
test('main-site sign-in uses the exact new callback and keeps strict origin/path/CSRF guards',async t=>{
 const [{openStore},{createCoachStore,OWNER_EMAIL},{createCoachAuth},{createCoachHandler},{createCoachGoogleAuth}]=await Promise.all([import('../private-attendance/sqlite-store.mjs'),import('../private-attendance/coach-store.mjs'),import('../private-attendance/coach-auth.mjs'),import('../private-attendance/coach-http.mjs'),import('../private-attendance/coach-google-auth.mjs')]);
 const store=openStore();t.after(()=>store.close());const origin='https://starsoccer.ca',basePath='/coachdesk',coaches=createCoachStore({store}),auth=createCoachAuth({store,coaches,origin,basePath}),google=createCoachGoogleAuth({store,coaches,auth,origin,basePath,clientId:'preview.apps.googleusercontent.com',clientSecret:'fictional-secret',fetchFn:()=>{throw Error('No external requests');}});
 const start=google.start({browser:'b'.repeat(43)});assert.equal(new URL(start.url).searchParams.get('redirect_uri'),origin+basePath+'/api/auth/google/callback');
 const handler=createCoachHandler({coaches,auth,origin,basePath,googleAuth:{start:()=>start,finish:()=>auth.createVerifiedSession(OWNER_EMAIL)},cookieKey:'k'.repeat(43),overview:async()=>({sessions:[]}),assets:{}});
 const bootstrap=await handler(new Request(origin+basePath+'/api/bootstrap')),body=await bootstrap.json();assert.equal(bootstrap.status,200);assert.equal(body.profile,null);assert.equal(bootstrap.headers.get('cache-control'),'no-store');
 const cookie=bootstrap.headers.get('set-cookie').split(';')[0];assert.equal((await handler(new Request(origin+basePath+'/api/auth/google/start',{method:'POST',headers:{origin:'https://attendance.starsoccer.ca',cookie,'x-csrf-token':body.csrfToken,'Content-Type':'application/json'},body:'{}'}))).status,403);
 const callback=await handler(new Request(origin+basePath+'/api/auth/google/callback?code=fixture&state=fixture',{headers:{cookie:'__Host-ss_google_flow='+'b'.repeat(43)}}));assert.equal(callback.status,303);assert.equal(callback.headers.get('location'),basePath);assert(callback.headers.getSetCookie().some(value=>value.includes('__Host-ss_staff=')&&value.includes('HttpOnly; Secure; SameSite=Strict')));
 assert.equal((await handler(new Request(origin+'/workspace/api/bootstrap'))).status,404);assert.equal((await handler(new Request(origin+'/coachdesk-extra/api/bootstrap'))).status,404);assert.equal((await handler(new Request('https://evil.test/coachdesk/api/bootstrap'))).status,404);
 assert.match(auth.issueInvite(coaches.actor(OWNER_EMAIL),OWNER_EMAIL).url,/^https:\/\/starsoccer\.ca\/coachdesk#enroll=/);
});

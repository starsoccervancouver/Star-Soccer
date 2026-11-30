/* Browser-only regression: every request is intercepted; no Google account or live records are used. */
const assert=require('node:assert/strict'),fs=require('node:fs'),{chromium}=require('playwright');
(async()=>{
 const [{openStore},{createCoachStore,OWNER_EMAIL},{createCoachAuth},{createCoachHandler}]=await Promise.all([import('../private-attendance/sqlite-store.mjs'),import('../private-attendance/coach-store.mjs'),import('../private-attendance/coach-auth.mjs'),import('../private-attendance/coach-http.mjs')]);
 const origin='https://attendance.starsoccer.ca',googleURL='https://accounts.google.com/o/oauth2/v2/auth?client_id=fixture.apps.googleusercontent.com&state=fixture-only',browser=await chromium.launch(),stores=[],contexts=[];let checks=0;
 const assets={};for(const [url,file,type]of [['/workspace','workspace.html','text/html'],['/workspace/assets/workspace.css','workspace.css','text/css'],['/workspace/assets/workspace.js','workspace.js','text/javascript'],['/assets/app.css','app.css','text/css'],['/assets/logo.svg','logo.svg','image/svg+xml']])assets[url]={body:fs.readFileSync('private-attendance/web/'+file,'utf8'),type};assets['/workspace/assets/passkeys.js']={body:fs.readFileSync('node_modules/@simplewebauthn/browser/dist/bundle/index.umd.min.js','utf8'),type:'text/javascript'};require('./coach-fixture-fonts.cjs')(assets);
 async function scenario({destination=googleURL,approved=false}={}){
  const store=openStore();stores.push(store);const coaches=createCoachStore({store}),auth=createCoachAuth({store,coaches});let starts=0,googleNavigations=0,returnFragment='';
  const signInStarts=[];
  const handler=createCoachHandler({coaches,auth,cookieKey:'fixture-cookie-key'.repeat(3),assets,overview:async()=>{if(!approved)throw Error('Must not read business data during sign-in');return {sessions:[],observedAt:new Date().toISOString()};},familyLedger:{detail:async id=>{assert.equal(id,'rec00000000000001');return {name:'Fictional guardian',players:[],playerProfiles:[],timeline:[],registrations:[],bookings:[],payments:[]};}},attendance:{save:()=>{throw Error('Must never write attendance');}},googleAuth:{
   start:({browser:binding,returnFragment:route})=>{returnFragment=route;assert.match(binding,/^[A-Za-z0-9_-]{43}$/);starts++;return {url:destination,state:'fixture-only'};},
   finish:async()=>{if(approved)return {...auth.createVerifiedSession(OWNER_EMAIL),returnFragment};throw Error('Unapproved fixture account');}
  }});
  const context=await browser.newContext();contexts.push(context);await context.route('**/*',async route=>{const req=route.request(),url=new URL(req.url());if(url.origin==='https://accounts.google.com'){assert.equal(req.url(),googleURL);googleNavigations++;await route.fulfill({status:200,contentType:'text/html',body:'<h1>Fictional Google sign-in destination</h1>'});return;}assert.equal(url.origin,origin,'No live or unapproved network allowed');const r=await handler(new Request(req.url(),{method:req.method(),headers:await req.allHeaders(),...(!['GET','HEAD'].includes(req.method())?{body:req.postData()}:{} )}));await route.fulfill({status:r.status,headers:{...Object.fromEntries(r.headers),...(r.headers.has('set-cookie')?{'set-cookie':r.headers.getSetCookie().join('\n')}:{})},body:Buffer.from(await r.arrayBuffer())});});
  const page=await context.newPage();page.setDefaultTimeout(5000);
  page.on('request',request=>{if(new URL(request.url()).pathname.endsWith('/auth/google/start'))signInStarts.push(request.postDataJSON());});
  return {page,context,handler,signInStarts,starts:()=>starts,googleNavigations:()=>googleNavigations};
 }
 try{
  const linked=await scenario({approved:true}),familyRoute='#view=families&family=rec00000000000001';
  await linked.page.goto(origin+'/workspace'+familyRoute);
  await linked.page.getByRole('button',{name:'Continue with Google',exact:true}).click();
  await linked.page.waitForURL(googleURL);
  assert.equal(linked.signInStarts[0]?.returnFragment,familyRoute,'Opening a shared family link should preserve the intended page through sign-in');
  const returned=await linked.handler(new Request(origin+'/workspace/api/auth/google/callback?code=fixture-code&state=fixture-state'));
  assert.equal(returned.status,303);assert.equal(returned.headers.get('location'),'/workspace'+familyRoute);
  // Follow the handler's redirect inside the intercepted fixture, including its fictional staff cookie.
  const staff=returned.headers.getSetCookie().find(value=>value.startsWith('__Host-ss_staff='));
  await linked.context.addCookies([{url:origin,name:'__Host-ss_staff',value:staff.split(';')[0].slice('__Host-ss_staff='.length),secure:true,httpOnly:true,sameSite:'Strict'}]);
  await linked.page.goto(origin+returned.headers.get('location'));
  await linked.page.getByRole('heading',{name:'Fictional guardian',exact:true}).waitFor();
  assert.equal(new URL(linked.page.url()).hash,familyRoute);checks++;
  const first=await scenario();await first.page.goto(origin+'/workspace');await first.page.getByRole('button',{name:'Continue with Google',exact:true}).waitFor();assert.equal(await first.page.locator('#app').isVisible(),false);checks++;await first.page.getByRole('button',{name:'Continue with Google',exact:true}).click();await first.page.waitForURL(googleURL);assert.equal(first.starts(),1,'First-time click must call one CSRF-protected start');assert.equal(first.googleNavigations(),1);checks++;
  const bad=await scenario({destination:'https://evil.example.test/auth'});await bad.page.goto(origin+'/workspace');await bad.page.getByRole('button',{name:'Continue with Google',exact:true}).click();await bad.page.locator('#global-error').getByText('The sign-in destination could not be verified. Please try again.',{exact:true}).waitFor();assert.equal(bad.page.url(),origin+'/workspace');assert.equal(bad.starts(),1);assert.equal(bad.googleNavigations(),0);assert.equal(await bad.page.getByRole('button',{name:'Continue with Google',exact:true}).isEnabled(),true);checks++;
  const failed=await scenario(),callback=await failed.handler(new Request(origin+'/workspace/api/auth/google/callback?code=fixture-code&state=fixture-state'));assert.equal(callback.status,303);assert.equal(callback.headers.get('location'),'/workspace#google-error');assert(callback.headers.get('set-cookie').includes('__Host-ss_google_flow=;'));await failed.page.goto(origin+callback.headers.get('location'));await failed.page.locator('#global-error').getByText('Google sign-in did not finish, or that account is not approved for Coach Desk. Try again with your approved Google account.',{exact:true}).waitFor();assert.equal(failed.page.url(),origin+'/workspace');assert.equal(await failed.page.locator('#app').isVisible(),false);assert.equal(await failed.page.getByRole('button',{name:'Continue with Google',exact:true}).isVisible(),true);checks++;
  console.log('Coach Google sign-in UI: '+checks+' isolated first-click, CSRF-start, safe-navigation and denied-callback checks passed. No live network, accounts or records touched.');
 }finally{await browser.close();for(const store of stores)store.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});

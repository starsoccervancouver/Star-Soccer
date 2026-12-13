// Only synthetic data and a loopback server. Measures cold workspace and warm ledger opening separately.
const {chromium}=require('playwright'),assert=require('node:assert/strict'),http=require('node:http');
(async()=>{
 const [{openStore},{importSnapshot,ledgerQuery},{createCoachStore,OWNER_EMAIL},{createCoachHandler},{serveCoachAssets}]=await Promise.all(['sqlite-store','native-ledger','coach-store','coach-http','cloudflare/coach-assets'].map(p=>import('../private-attendance/'+p+'.mjs')));
 const db=openStore(),coaches=createCoachStore({store:db}),actor=coaches.actor(OWNER_EMAIL),origin='https://attendance.starsoccer.ca',now=new Date().toISOString(),today=now.slice(0,10);
 const kinds=[['Players',100],['Payments',100],['Attendance',300],['Dated Attendance (internal)',80],['Follow-ups',20]];
 importSnapshot(db,{base:'synthetic',checked:now,tables:kinds.map(([kind,count])=>({id:kind,name:kind,primaryFieldId:'n',expected:count,fields:[{id:'n',name:'Name',type:'singleLineText'},{id:'d',name:'Date',type:'date'}],records:Array.from({length:count},(_,i)=>({id:String(i),createdTime:now,cellValuesByFieldId:{n:'Synthetic '+kind+' '+i,d:today}}))}))});
 const auth={session:raw=>raw==='fixture'?{actor,csrf:'csrf'}:null};
 const app=createCoachHandler({coaches,auth,cookieKey:'fixture'.repeat(9),overview:async()=>({observedAt:now,sessions:[]}),origin,assets:{},nativeLedger:(actor,q)=>ledgerQuery(db,actor,q,today)});
 const server=http.createServer(async(req,res)=>{
  try{const parts=[];for await(const chunk of req)parts.push(chunk);
  const headers=new Headers(req.headers);if(headers.get('x-synthetic-session')==='owner')headers.set('cookie','__Host-ss_staff=fixture');if(headers.has('origin'))headers.set('origin',origin);
  const r=new Request(origin+req.url,{headers,method:req.method,...(parts.length?{body:Buffer.concat(parts)}:{})});
  const reply=serveCoachAssets(r)||await app(r);res.writeHead(reply.status,Object.fromEntries(reply.headers));res.end(Buffer.from(await reply.arrayBuffer()));
  }catch{res.writeHead(500);res.end();}
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const url='http://127.0.0.1:'+server.address().port;
 let browser;
 try{browser=await chromium.launch();
 for(const [label,width] of [['Desktop',1280],['Mobile',390]]){
  const context=await browser.newContext({viewport:{width,height:850}}),page=await context.newPage();

  // This synthetic identity is recognized only by the loopback test fixture.
  page.setDefaultTimeout(8500);await context.setExtraHTTPHeaders({'X-Synthetic-Session':'owner'});
  const cdp=await context.newCDPSession(page);
  await cdp.send('Network.enable');
  if(label==='Mobile')await cdp.send('Network.emulateNetworkConditions',{offline:false,latency:120,downloadThroughput:1.6e6/8,uploadThroughput:750e3/8});
  const start=performance.now();await page.goto(url+'/workspace',{waitUntil:'domcontentloaded'});
  const nav=page.locator('#nav-ledger');await nav.waitFor({state:'attached'});await page.waitForFunction(()=>!document.querySelector('#nav-ledger').hidden,{},{timeout:12000});
  const ready=performance.now();if(!await nav.isVisible()){const toggle=page.locator('[aria-controls="desk-nav-more-items"]').first();if(await toggle.count())await toggle.click();}
  await nav.click();await page.getByRole('heading',{name:'Upcoming sessions'}).waitFor();
  const open=performance.now();await page.getByRole('button',{name:'Staging Books'}).click();
  await page.getByRole('heading',{name:'Payment receipts'}).waitFor();
  await page.getByRole('button',{name:'Back',exact:true}).click();
  await page.getByRole('heading',{name:'Upcoming sessions'}).waitFor();
  await page.selectOption('#ledger-kind','Players');await page.fill('#ledger-search','Players 7');await page.getByRole('button',{name:'Apply filters'}).click();
  await page.getByRole('button',{name:'Synthetic Players 7',exact:true}).click();await page.getByRole('heading',{name:'Linked records'}).waitFor();
  assert.match(new URL(page.url()).hash,/^#view=ledger&record=[a-f0-9]{32}$/);
  await page.reload({waitUntil:'domcontentloaded'});
  await page.getByRole('heading',{name:'Synthetic Players 7',exact:true}).waitFor();
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  console.log(JSON.stringify({device:label,rows:600,coldDeskMs:Math.round(ready-start),openLedgerMs:Math.round(open-ready),coldThroughLedgerMs:Math.round(open-start)}));
  await context.close();
 }
 }finally{await browser?.close();server.close();db.close();}
})().catch(e=>{console.error(e.message);process.exitCode=1;});

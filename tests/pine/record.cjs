// Record independent club UI in real time. Only .test pages from the in-memory Worker are captured.
// The left column is commentary. The right column is the unmodified viewport.
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {secret}=require('./starter-fixture.cjs');
const dir=process.env.PINE_OUTPUT;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const btn=(p,name)=>p.getByRole('button',{name,exact:true});
const view={width:390,height:844};
const W=1440,H=960;
const shell=`<!doctype html><style>
*{box-sizing:border-box}body{background:#0d2030;color:#f1f9fa;margin:0;font-family:"Liberation Sans",Arial,sans-serif;overflow:hidden}
header,footer{position:absolute;left:84px;width:710px;display:flex;justify-content:space-between;align-items:center}
header{top:72px;font-size:23px;font-weight:700}header span{color:#95b0c3;font-weight:400;font-size:21px}
section{position:absolute;left:84px;width:730px;top:218px}
label{font-size:20px;color:#6ce9c0;font-weight:700;letter-spacing:2px;text-transform:uppercase}
h1{margin:26px 0 27px;font-size:60px;font-weight:600;line-height:1.075;letter-spacing:-1.7px;max-width:700px}
p{font-size:31px;line-height:1.34;margin-top:0;color:#c9d9e5;max-width:680px}
aside{position:absolute;top:0;right:0;height:100%;width:535px;background:#204052}
#box{position:absolute;top:58px;right:72px;background:#fff;outline:9px solid #071721;box-shadow:0 21px 52px #0005;width:390px;height:844px;overflow:hidden}
#img{width:390px;height:844px} #tap{display:none;position:absolute;z-index:5;border:3px solid #0aac95;border-radius:50%;background:#54f8cc55;width:36px;height:36px;transform:translate(-50%,-50%)}
footer{bottom:68px;display:block;color:#a8c3d1;font-size:21px}
#line{height:5px;background:#304957;margin-bottom:23px}#progress{height:5px;background:#6ce9c0}
#count{float:right;font-weight:700;color:white}#tag{font-size:19px;color:#a8ffdd;letter-spacing:1.3px;font-weight:700}
</style><header>Coach Desk &nbsp; / &nbsp; Pine Academy<span>Mobile walkthrough</span></header>
<section><label></label><h1></h1><p></p><div id="tag"></div></section>
<aside><div id="box"><img id="img"><div id="tap"></div></div></aside>
<footer><div id="line"><div id="progress"></div></div><span id="count"></span>Fictional test &nbsp; / &nbsp; Stripe test mode &nbsp; / &nbsp; Local inbox</footer>`;
async function run(){
 const {preview}=await import('../scripts/start-coach-starter.mjs');
 const simulated=process.env.PINE_OFFLINE==='yes';
 const provider=simulated?(await import('../private-attendance/simulated.mjs')).simulated():(await import('../private-attendance/sandbox.mjs')).sandbox();
 const {startMailbox}=await import('../private-attendance/pine-mail.mjs');
 const key=secret(),demo=await preview({headless:true,viewport:view,backupKey:key});
 const {app,club}=demo,rows=table=>app.storage.sql.exec('SELECT * FROM '+table+' ORDER BY rowid').toArray();
 const mailbox=await startMailbox();
 let apiCalls=0;
 const tracked={};
 for(const method of ['create','confirm','retrieve'])tracked[method]=async (...args)=>{
   apiCalls++;
   try{
     const result=await provider[method](...args);
     console.log('Sandbox',method,method==='retrieve'?result.status:method==='confirm'?result:'created');
     return result;
   }catch(e){
     console.log('Sandbox',method,/^[A-Z0-9_]+$/.test(e.message)?e.message:'REQUEST_FAILED');
     throw e;
   }
 };
 app.env.PINE_TEST={provider:tracked,mailbox,simulated};
 const retryTimer=setInterval(()=>app.env.PINE_TEST.drain?.().catch(()=>{}),2000);
 const clips=[];
 let active,stage,screen,rec,playback=true,pump;
 async function frame(p){
   const bytes=await p.screenshot({type:'png',timeout:3000});
   if(p===active)await stage.evaluate(async b=>{let i=document.getElementById('img');i.src='data:image/png;base64,'+b;await i.decode()},bytes.toString('base64'));
 }
 async function show(p,n,who,title,body,tag='',ms=3100){
   await p.evaluate(()=>document.fonts.ready);
   active=null;
   const src=(await p.screenshot({type:'png',path:path.join(dir,'step-'+String(n).padStart(2,'0')+'.png')})).toString('base64');
   await stage.evaluate(async ({src,n,who,title,body,tag})=>{
      const q=s=>document.querySelector(s);
      q('#img').src='data:image/png;base64,'+src;q('label').textContent=who;q('h1').textContent=title;
      q('p').textContent=body;q('#tag').textContent=tag;q('#tag').style.color=tag.startsWith('GAP')?'#ffbf87':'#a8ffdd';
      q('#count').textContent=String(n).padStart(2,'0')+' / 14';q('#progress').style.width=100*n/14+'%';
      await q('#img').decode();
      if(q('section').getBoundingClientRect().bottom>807)throw Error('Overlay exceeds frame');
   },{src,n,who,title,body,tag});
   active=p;clips.push({n,who,title,body,seconds:Math.round((Date.now()-started)/100)/10});
   console.log('Scene',n,title);
   await sleep(ms);
 }
 async function press(locator){
   await locator.scrollIntoViewIfNeeded();
   const rect=await locator.boundingBox();
   if(rect)await stage.evaluate(r=>{let tap=document.querySelector('#tap');tap.style.left=(r.x+r.width/2)+'px';tap.style.top=(r.y+r.height/2)+'px';tap.style.display='block';setTimeout(()=>tap.style.display='none',390)},rect);
   await sleep(150);await locator.tap();await sleep(460);
 }
 let started;
 try{
   const owner=await demo.staffPage(app.invite);owner.setDefaultTimeout(12000);
   await owner.locator('#enroll-button').tap();
   await owner.locator('.camp-panel').waitFor();
   await btn(owner,'New camp').scrollIntoViewIfNeeded();
   await owner.locator('.camp-panel').evaluate(e=>e.scrollIntoView({block:'center',behavior:'instant'}));
   const now=new Date(),today=new Date(+now+86400000).toISOString().slice(0,10),tomorrow=new Date(+now+172800000).toISOString().slice(0,10);
   const zone='America/Vancouver';
   const data={title:'Meadow skills',description:'Small groups, passing and footwork.',venue:'Meadow Field',first:today,last:tomorrow,startTime:'16:30',endTime:'18:00',minAge:'8',maxAge:'12',capacity:'3',price:'90.50'};
   const dlg=owner.getByRole('dialog'),field=k=>dlg.locator('[name="'+k+'"]');
   screen=await demo.browser.newContext({viewport:{width:W,height:H},recordVideo:{dir:path.join(process.env.RUNNER_TEMP,'raw'),size:{width:W,height:H}}});
   await screen.route('**/*',r=>r.abort());
   stage=await screen.newPage();rec=stage.video();await stage.setContent(simulated?shell.replace('Stripe test mode','SIMULATED PAYMENT').replace('Mobile walkthrough','Offline preview'):shell);started=Date.now();
   pump=(async()=>{while(playback){if(active)try{await frame(active)}catch(e){if(!playback)break}await sleep(60)}})();
   await show(owner,1,'Academy owner','One camp, two dates','Pine Academy is starting with three places. Follow one family from the public page to the final payment record.','TEST CAMP   /   C$90.50 PACKAGE',3100);
   await press(btn(owner,'New camp'));
   await field('timeZone').selectOption(zone);
   for(const [k,v] of Object.entries(data)){await field(k).fill(v);await sleep(190)}
   await show(owner,2,'Academy owner','Set the offer','The owner sets the venue, age range, capacity and package price. Both dates belong to the same booking.','',2400);
   await press(btn(dlg,'Preview camp'));
   await dlg.frameLocator('iframe').getByRole('heading',{name:data.title}).waitFor();
   await show(owner,3,'Academy owner','Preview, then publish','The owner checks the parent page before sharing a link. Publishing creates a roster for each day.','WORKS   /   ONE LINK FOR BOTH DATES',2600);
   await press(btn(dlg,'Publish camp'));
   const link=await dlg.locator('.camp-share input').inputValue();
   assert.equal(new URL(link).origin,app.origin);
   await sleep(1250);await press(btn(dlg,'Close'));
   const parent=await demo.staffPage(null);parent.setDefaultTimeout(12000);
   await parent.goto(link);await parent.getByRole('heading',{name:data.title}).waitFor();
   assert.ok((await parent.locator('body').innerText()).includes(simulated?'simulated payment':'Stripe sandbox'));
   await show(parent,4,'Parent','Open the camp link','Parents can see the dates and full price on a phone. They can register without making an account.','WORKS   /   BRANDED SIGN-UP',3300);
   await press(parent.locator('aside a'));
   const family={player:'Alex Vale',guardian:'Jamie Vale',birthDate:(now.getUTCFullYear()-10)+'-01-01',email:'jamie@pine.test'};
   for(const name of ['player','birthDate','guardian','email']){
     const box=parent.locator('[name="'+name+'"]');
     if(name==='birthDate')await box.fill(family[name]);else await box.pressSequentially(family[name],{delay:50});
     await sleep(200);
   }
   await parent.getByRole('checkbox').check();await btn(parent,'Submit registration').scrollIntoViewIfNeeded();
   await show(parent,5,'Parent','Register Alex','Jamie agrees to the price and submits one form for both dates. The camp holds a spot while payment is pending.','ONE BOOKING   /   TWO SESSIONS',3000);
   await press(btn(parent,'Submit registration'));
   const outcome=async name=>{
     const main=parent.locator('main[data-outcome]');
     await main.waitFor();
     assert.equal(await main.getAttribute('data-outcome'),name);
     assert.ok(await parent.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
   };
   await outcome('open');
   assert.equal(await parent.locator('.package li').count(),2);
   assert.equal(rows('camp_bookings').length,1);assert.equal(rows('booking_payments').length,0);
   assert.equal(mailbox.messages.length,0);
   const token=await parent.locator('input[name=token]').inputValue();
   const pay=btn(parent,'Pay C$90.50 in test mode');
   await show(parent,6,'Test checkout','Choose a test card',simulated?'Stripe verification is unavailable. Both card responses in this run are simulated locally.':'This page uses Stripe’s sandbox API. The choices below the dates let us test a decline and a successful payment.','TEST METHODS   /   NO CARD ENTRY',4100);
   await press(parent.locator('[value=decline]'));
   await sleep(700);
   await press(pay);
   await outcome('declined');
   assert.equal(rows('booking_payments').length,0);assert.equal(mailbox.messages.length,0);
   const intentCount=()=>rows('ol_event').filter(e=>e.action==='pine-intent-bound').length;
   assert.equal(intentCount(),1);
   await show(parent,7,'Parent','The first card declines','The full C$90.50 is still due. The inbox is empty. Jamie can retry here without registering Alex again.','VERIFIED   /   NO PAYMENT OR EMAIL',4100);
   await owner.reload();await owner.locator('.camp-open-list').waitFor();
   await press(owner.locator('.camp-open-list'));
   const entry=dlg.locator('.camp-entry').filter({hasText:family.player});
   await entry.getByText('C$90.50 due',{exact:true}).waitFor();
   await entry.getByText('Confirmation waits for payment',{exact:true}).waitFor();
   await show(owner,8,'Academy owner','The spot stays held','Staff see the unpaid balance. A family that leaves here still occupies a place. We need a time limit for unpaid reservations.','GAP   /   RELEASE ABANDONED SPOTS',4400);
   await show(parent,9,'Parent','Retry with Visa',simulated?'Jamie tries a second card on the same booking. The server checks the amount and currency against the simulated response.':'Jamie can try the second test card on the same booking. The server checks the amount and currency with Stripe before recording payment.','RETRY   /   SAME PAYMENT REQUEST',3600);
   assert.ok(await parent.locator('[value=visa]').isChecked());
   await press(pay);await outcome('paid');
   const verify=()=>{
     const payments=rows('booking_payments');
     assert.equal(payments.length,1);assert.equal(payments[0].amount_cents,9050);
     assert.equal(payments[0].method,'stripe-test');
     assert.equal(rows('camp_bookings').length,1);assert.equal(intentCount(),1);
     assert.equal(mailbox.messages.length,1);
     assert.equal(rows('ol_event').filter(e=>e.action==='pine-confirmation-sent').length,1);
   };
   verify();
   await show(parent,10,'Parent',simulated?'Simulated success':'Payment verified',simulated?'Pine recorded a simulated C$90.50 payment and automatically sent the confirmation to a local inbox.':'Stripe returned a successful test payment. Pine recorded C$90.50 and automatically sent the confirmation.','VERIFIED   /   C$0.00 DUE',3600);
   const msg=mailbox.messages[0];
   assert.equal(msg.to,family.email);assert.equal(msg.subject,'Pine Academy | Registration confirmed');
   for(const term of [family.player,data.title,data.venue,'C$90.50','C$0.00'])assert.ok(msg.text.includes(term));
   assert.equal(msg.id,rows('booking_payments')[0].id);
   const inbox=await demo.browser.newPage({viewport:view});
   await inbox.route('**/*',r=>r.abort());
   await inbox.setContent('<style>body{background:#f0f5f7;margin:0;font:15px/1.5 Arial;color:#14394a}header{padding:20px;background:white;border-bottom:1px solid #d5dfe4}b{font-size:18px;display:block;margin:17px 0 6px}small{color:#536875}iframe{width:100%;height:640px;border:0}</style><header><strong>Pine test inbox &nbsp; · &nbsp; 1 message</strong><b></b><small></small></header><iframe sandbox></iframe>');
   await inbox.evaluate(({subject,to,html})=>{
     document.querySelector('b').textContent=subject;
     document.querySelector('small').textContent='To '+to;
     document.querySelector('iframe').srcdoc=html;
   },msg);
   await inbox.frameLocator('iframe').getByText('Registration confirmed',{exact:true}).waitFor();
   await show(inbox,11,'Received email','One confirmation','This is the email captured by the local mail server. It shows Alex’s dates, venue, payment and remaining balance. No external inbox was contacted.','VERIFIED   /   AUTOMATIC EMAIL',5900);
   const before=apiCalls;
   app.restart();
   const replay=await app.fetch(new Request(app.origin+'/pine/pay',{method:'POST',headers:{origin:app.origin},body:new URLSearchParams({token,choice:'visa'})}));
   assert.equal(replay.status,200);assert.ok((await replay.text()).includes('data-outcome="paid"'));
   await app.env.PINE_TEST.drain();verify();assert.equal(apiCalls,before);
   await owner.reload();await owner.locator('.camp-open-list').waitFor();
   const rosters=owner.locator('.academy-roster');await rosters.nth(1).waitFor();assert.equal(await rosters.count(),2);
   for(let i=0;i<2;i++){
      const roster=rosters.nth(i);if(!await roster.evaluate(e=>e.open))await roster.locator('summary').tap();
      await roster.locator('.academy-player').filter({hasText:family.player}).waitFor();
   }
   await rosters.first().evaluate(e=>e.scrollIntoView({block:'center',behavior:'instant'}));
   await show(owner,12,'Academy owner','Two rosters, one fee','Alex appears on both dates. The registration and payment survived a restart and a repeat submission.','VERIFIED   /   ONE BOOKING',3400);
   await press(owner.locator('.camp-open-list'));
   await entry.getByText('Paid in full',{exact:true}).waitFor();
   await entry.getByText('Confirmation delivered to test inbox',{exact:true}).waitFor();
   assert.equal(await btn(entry,'View draft').count(),0);
   await show(owner,13,'Academy owner','No manual follow-up','The owner sees a settled balance and delivery status together. No one had to record a transfer or send a draft.','VERIFIED   /   PAID AND DELIVERED',3900);
   await press(btn(entry,'Payment history'));
   await dlg.locator('.camp-receipt').filter({hasText:'Stripe test'}).waitFor();
   assert.equal(await dlg.locator('.camp-receipt').count(),1);
   assert.equal(await btn(dlg,'Void payment').count(),0);
   verify();
   await show(owner,14,'Final check','One payment, one email',simulated?'Pine kept one record and one email after a retry. We still need to verify the payment against Stripe’s sandbox.':'Replaying the payment made no extra Stripe request and sent no second email. Live card entry and delivery to real inboxes still need testing.','TEST COMPLETE   /   C$90.50 SETTLED',5200);
   fs.writeFileSync(path.join(dir,'scenes.json'),JSON.stringify(clips,null,2));
   console.log(simulated?'PASS simulated decline and success, SMTP captured, Stripe API unverified.':'PASS Stripe sandbox decline and success, two rosters, one payment, one SMTP message, no duplicate after restart.');
 }finally{
   clearInterval(retryTimer);await mailbox.close();playback=false;if(pump)await pump;
   if(screen){await screen.close();if(rec)await rec.saveAs(path.join(process.env.RUNNER_TEMP,'walk.webm'))}
   await demo.close();
 }
}
run().catch(e=>{console.error(e);process.exitCode=1});

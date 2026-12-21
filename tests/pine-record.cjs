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
<footer><div id="line"><div id="progress"></div></div><span id="count"></span>Fictional test &nbsp; / &nbsp; No emails sent or money moved</footer>`;
async function run(){
 const {preview}=await import('../scripts/start-coach-starter.mjs');
 const key=secret(),demo=await preview({headless:true,viewport:view,backupKey:key});
 const {app,club}=demo,rows=table=>app.storage.sql.exec('SELECT * FROM '+table+' ORDER BY rowid').toArray();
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
   const now=new Date(),today=now.toISOString().slice(0,10),tomorrow=new Date(+now+86400000).toISOString().slice(0,10);
   const zone=now.getUTCHours()<12?'UTC':'Pacific/Honolulu';
   const data={title:'Meadow skills',description:'Small groups, passing and footwork.',venue:'Meadow Field',first:today,last:tomorrow,startTime:'16:30',endTime:'18:00',minAge:'8',maxAge:'12',capacity:'3',price:'90.50'};
   const dlg=owner.getByRole('dialog'),field=k=>dlg.locator('[name="'+k+'"]');
   screen=await demo.browser.newContext({viewport:{width:W,height:H},recordVideo:{dir:path.join(process.env.RUNNER_TEMP,'raw'),size:{width:W,height:H}}});
   await screen.route('**/*',r=>r.abort());
   stage=await screen.newPage();rec=stage.video();await stage.setContent(shell);started=Date.now();
   pump=(async()=>{while(playback){if(active)try{await frame(active)}catch(e){if(!playback)break}await sleep(60)}})();
   await show(owner,1,'Academy owner','One camp, two dates','Pine Academy is starting with three places. Follow one family from the public page to the final payment record.','LIVE TEST   /   C$90.50 PACKAGE',3100);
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
   await show(parent,4,'Parent','Open the camp link','Parents can see the dates and full price on a phone. They can register without making an account.','WORKS   /   BRANDED SIGN-UP',3300);
   await press(parent.locator('aside a'));
   const family={player:'Alex Vale',guardian:'Jamie Vale',birthDate:(now.getUTCFullYear()-10)+'-01-01',email:'jamie@pine.test'};
   for(const name of ['player','birthDate','guardian','email']){
     const box=parent.locator('[name="'+name+'"]');
     if(name==='birthDate')await box.fill(family[name]);else await box.pressSequentially(family[name],{delay:50});
     await sleep(200);
   }
   await parent.getByRole('checkbox').check();await btn(parent,'Submit registration').scrollIntoViewIfNeeded();
   await show(parent,5,'Parent','Agree to the price','The family agrees to the C$90.50 fee. Submitting this form reserves a place without collecting funds.','GAP   /   NO CHECKOUT',3000);
   await press(btn(parent,'Submit registration'));
   await parent.locator('[data-outcome="confirmed"]').waitFor();assert.equal(await parent.locator('.package li').count(),2);
   assert.equal(rows('camp_bookings').length,1);assert.equal(rows('camp_confirmation_drafts').length,1);
   await show(parent,6,'Parent','Place confirmed','The confirmation lists both days. It gives no payment link or transfer instructions. That leaves the family with a question about how to pay.','GAP   /   ADD A PAYMENT NEXT STEP',4600);
   await owner.reload();await owner.locator('.camp-open-list').waitFor();
   const rosters=owner.locator('.academy-roster');await rosters.nth(1).waitFor();assert.equal(await rosters.count(),2);
   for(let i=0;i<2;i++){
      const roster=rosters.nth(i);if(!await roster.evaluate(e=>e.open))await roster.locator('summary').tap();
      await roster.locator('.academy-player').filter({hasText:family.player}).waitFor();
   }
   await rosters.first().evaluate(e=>e.scrollIntoView({block:'center',behavior:'instant'}));
   await show(owner,7,'Academy owner','Both rosters updated','Alex appears on both dates. The two rosters still point to one booking, so staff only need to collect the package price once.','WORKS   /   ONE BOOKING',3600);
   const mark=btn(rosters.first(),'Present');if(await mark.count()&&await mark.isEnabled()){await press(mark);await rosters.first().locator('.academy-mark-status').filter({hasText:'Present'}).waitFor();await sleep(800)}
   await press(owner.locator('.camp-open-list'));
   const entry=dlg.locator('.camp-entry').filter({hasText:family.player});
   await entry.getByText('C$90.50 due',{exact:true}).waitFor();
   await show(owner,8,'Academy owner','The full fee is due','Staff can see the outstanding amount beside the booking. Reserving the place did not change the balance.','C$90.50 DUE',2700);
   await press(btn(entry,'View draft'));await dlg.getByText('Unsent',{exact:true}).waitFor();
   await show(owner,9,'Academy owner','A draft stays unsent','The independent preview prepares a letter locally. Staff still need to contact the family through their own channel.','GAP   /   NO AUTOMATIC DELIVERY',3800);
   await press(btn(dlg,'Back to registrations'));await press(btn(entry,'Record payment'));
   const due=txt=>dlg.locator('.camp-balance strong').filter({hasText:txt}).waitFor(), amount=field('amount');
   await due('C$90.50 due');assert.equal(await amount.inputValue(),'90.50');
   await amount.fill('30.00');await press(btn(dlg,'Cash'));
   await show(owner,10,'Payment record','Record C$30 cash','The owner enters an amount and chooses Cash. For this test, we interrupt the response after the save succeeds.','TEST   /   LOST CONNECTION',3450);
   demo.dropNextSave('programmes/record-payment');await press(btn(dlg,'Save payment'));await btn(dlg,'Retry save').waitFor();
   await show(owner,11,'Recovery test','Did it save?','The app cannot confirm the save. We restart the test service and retry the very same entry.','TEST   /   INTERRUPTED SAVE',3100);
   app.restart();const retry=owner.waitForResponse(r=>r.url().endsWith('/programmes/record-payment'));
   await press(btn(dlg,'Retry save'));assert.equal((await (await retry).json()).replay,true);
   await due('C$60.50 due');assert.equal(rows('booking_payments').length,1);assert.equal(await amount.inputValue(),'60.50');
   await show(owner,12,'Payment record','One cash entry','The retry finds the original entry. The balance drops from C$90.50 to C$60.50 just once.','WORKS   /   NO DUPLICATE',3450);
   await press(btn(dlg,'E-transfer'));
   await show(owner,13,'Payment record','Record the balance','In a live club, the owner would verify the deposit at the bank first. This selection only records the method and amount.','GAP   /   MANUAL VERIFICATION',3900);
   await press(btn(dlg,'Save payment'));await due('Paid in full');
   assert.equal(await dlg.locator('.camp-receipt').count(),2);
   assert.equal(rows('booking_payments').length,2);assert.equal(rows('camp_bookings').length,1);
   assert.equal(rows('camp_confirmation_drafts').length,1);
   await show(owner,14,'Academy owner','Paid in full','C$30 cash plus a C$60.50 e-transfer clears one booking. I’d pilot this with clubs that already collect payments offline.','VERIFIED   /   C$0.00 DUE',5300);
   await press(btn(dlg,'Back to registrations'));await entry.getByText('Paid in full',{exact:true}).waitFor();await sleep(2050);
   fs.writeFileSync(path.join(dir,'scenes.json'),JSON.stringify(clips,null,2));
   console.log('PASS one booking, two rosters, retry, two manual entries, paid in full, unsent draft.');
 }finally{
   playback=false;if(pump)await pump;
   if(screen){await screen.close();if(rec)await rec.saveAs(path.join(process.env.RUNNER_TEMP,'walk.webm'))}
   await demo.close();
 }
}
run().catch(e=>{console.error(e);process.exitCode=1});

const {chromium}=require('playwright'),assert=require('node:assert/strict');
const fs=require('fs'),host='http://127.0.0.1:4371/',out='outputs/january/';
fs.mkdirSync(out,{recursive:true});
(async()=>{const b=await chromium.launch();try{
for(const width of [390,1440]){
 const p=await b.newPage({viewport:{width,height:width===390?844:950},timezoneId:'America/Vancouver',isMobile:width===390,hasTouch:width===390});p.setDefaultTimeout(3500);
 const errors=[];p.on('pageerror',e=>errors.push(e.message));await p.route('**/*',r=>r.request().url().startsWith(host)?r.continue():r.abort());
 await p.clock.setFixedTime(new Date('2027-01-01T19:00:00Z'));
 const visit=async u=>{await p.goto(host+u);await p.evaluate(()=>document.fonts.ready);assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,u+' overflow');};
 for(const u of ['index.html','locations.html','programs.html']){
 await visit(u);const body=await p.locator('body').innerText();assert(!/11–16|6–12|6–16|3:45–5:00/.test(body),u);assert(/Monday/i.test(body),u);assert(!/Thursday|Wednesday|4:30–5:30 PM/i.test(body),u);assert(body.includes('8–12'),u);
 }
 assert.deepEqual(await p.locator('.schedule-list [data-session-day]:not([data-audience="adult"])').evaluateAll(rows=>rows.map(row=>row.dataset.sessionDay)),['monday','friday','sunday']);
 await p.locator('.schedule-list').first().screenshot({path:out+width+'-schedule.png',style:'header{visibility:hidden!important}'});
 for(const [id,min,max,time,price,pass,start] of [['monday',10,14,'3:45–5:15 PM',30,95,'04'],['friday',8,12,'3:45–5:15 PM',25,80,'08'],['sunday',6,9,'9:00–10:30 AM',30,95,'03']]){
 for(const type of ['dropin','pass4']){
 await visit('programs.html?day='+id+'#session-'+id);
 const card=p.locator('#session-'+id);
 assert((await card.innerText()).includes(time));
 await card.locator('a[href*="type='+type+'"]').click();
 await p.waitForLoadState('load');await p.evaluate(()=>document.fonts.ready);
 const age=p.locator('#player-age');assert.equal(await age.getAttribute('min'),String(min));assert.equal(await age.getAttribute('max'),String(max));
 assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,id+type);
 if(id==='monday'&&type==='pass4')await p.screenshot({path:out+width+'-form.png',fullPage:true});
 await p.fill('[name="Player name"]','Preview Player');await p.fill('[name=email]','preview@example.invalid');await p.selectOption('[name=Experience]','new');
 const send=p.locator('#training-registration [type=submit]');
 for(const a of [min-1,max+1]){await age.fill(String(a));assert(!(await age.evaluate(el=>el.checkValidity())));}
 await age.fill(String(type==='dropin'?min:max));await send.click();
 await p.locator('#receipt').waitFor({state:'visible'});const state=await p.evaluate(()=>[window.__preview,document.querySelector('#receipt').innerText,document.querySelector('#registration-status').innerText]);
 assert.equal(state[0].length,1,JSON.stringify([errors,state[2]]));const data=state[0][0];assert.equal(data['Session ID'],id);assert.equal(data['Expected start date'],'2027-01-'+start);assert.equal(data['Price CAD'],String(type==='pass4'?pass:price));assert.equal(data['Covered dates'].split(', ').length,type==='pass4'?4:1);assert(state[1].includes(time)&&state[1].includes(min+'–'+max)&&state[1].includes('Kitsilano Turf'),state[1]);
 if(id==='monday'&&type==='pass4')await p.screenshot({path:out+width+'-receipt.png',fullPage:true});
 console.log(width,id,type,data['Covered dates']);
 }}
 await visit('registration.html?sessionId=wednesday&type=pass4');assert(await p.locator('#training-registration').isHidden());assert((await p.locator('#booking-title').innerText()).includes('Monday'));
 for(const type of ['dropin','pass4']){
   await visit('registration.html?sessionId=thursday&type='+type);
   assert(await p.locator('#training-registration').isHidden());
   assert.equal(await p.locator('.quick-back a').getAttribute('href'),'programs.html?day=sunday#session-sunday');
 }
 assert.deepEqual(errors,[]);await p.close();
}
}finally{await b.close()}})().catch(e=>{console.error(e);process.exitCode=1})

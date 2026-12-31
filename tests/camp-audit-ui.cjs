/* Camp audit regressions. All pages are served from local source; all external traffic is blocked. */
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..'),origin='https://camp-fixture.example.invalid';
const types={'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.woff2':'font/woff2','.avif':'image/avif','.webp':'image/webp','.png':'image/png','.jpg':'image/jpeg'};

(async()=>{
  const browser=await chromium.launch();let checks=0;
  try{
    const context=await browser.newContext({viewport:{width:390,height:844}});
    await context.route('**/*',route=>{
      const url=new URL(route.request().url());
      if(url.origin!==origin)return route.abort();
      const file=path.resolve(root,'.'+url.pathname);
      if(!file.startsWith(root+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile())return route.fulfill({status:404,body:'Fixture missing'});
      return route.fulfill({status:200,contentType:types[path.extname(file)]||'application/octet-stream',body:fs.readFileSync(file)});
    });
    await context.addInitScript(()=>{
      const BaseDate=Date,ms=BaseDate.parse('2026-10-29T19:00:00Z');
      window.Date=class extends BaseDate{constructor(...args){super(...(args.length?args:[ms]));}static now(){return ms;}};
      const realFetch=window.fetch.bind(window),realTimeout=window.setTimeout.bind(window);
      window.setTimeout=(fn,delay,...args)=>realTimeout(fn,delay===20000?15:delay,...args);
      window.fixtureRequests=[];window.fixtureOutcomes=[];
      window.fetch=async(url,options={})=>{
        if(String(url)!=='https://formspree.io/f/testform')return realFetch(url,options);
        window.fixtureRequests.push(Object.fromEntries(options.body.entries()));
        const outcome=window.fixtureOutcomes.shift()||'accept';
        if(outcome==='timeout')return new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>reject(new DOMException('Fixture timeout','AbortError')),{once:true}));
        if(outcome==='network')throw new TypeError('Fixture network failure');
        if(outcome==='malformed')return new Response('not JSON',{status:200});
        return new Response(JSON.stringify(outcome==='reject'?{errors:[{message:'Fixture rejected'}]}:{next:'https://formspree.io/thanks'}),{status:outcome==='reject'?422:200,headers:{'content-type':'application/json'}});
      };
    });
    async function pageFor(query=''){
      const page=await context.newPage();page.on('pageerror',error=>{throw error;});
      await page.goto(origin+'/boxing-camp-registration.html'+query);
      await page.locator('.family-add-player').waitFor();await page.evaluate(()=>{document.querySelector('form').action='https://formspree.io/f/testform';});return page;
    }
    async function fill(page,siblings=false){
      await page.locator('[name="email"]').fill('fixture@example.invalid');
      await page.locator('[name="Player name"]').fill('Fixture Player One');
      await page.locator('[name="Player age"]').fill('7');
      if(siblings){await page.locator('.family-add-player').click();await page.locator('#player-2-name').fill('Fixture Player Two');await page.locator('#player-2-age').fill('10');await page.locator('#player-2-notes').fill('Second player fixture note');}
    }
    async function submit(page){await page.locator('#camp-registration [type="submit"]').click();}
    async function outcome(page,list){await page.evaluate(list=>{window.fixtureOutcomes=list;},list);}
    const requestData=page=>page.evaluate(()=>window.fixtureRequests);
    async function failStatus(page,pattern){await page.locator('#camp-status').filter({hasText:pattern}).waitFor();}
    async function check(label,fn){await fn();checks++;console.log('PASS '+label);}
    await check('the opening camp chooser fits a phone and preserves both booking paths',async()=>{
      const camps=require('../winter-camps.js');
      const page=await context.newPage();
      await page.setViewportSize({width:320,height:844});
      await page.goto(origin+'/camps.html');
      const chooser=page.locator('.camp-chooser');
      assert.equal(await page.getByRole('heading',{level:1}).textContent(),'Youth Soccer Camps in Vancouver');
      assert.equal(await page.getByRole('link',{name:/Pro-D Day camp/i}).count(),0);
      const week=camps.getWeek('boxing'),route='boxing-camp-registration.html';
      const card=chooser.locator('#winter-week-2');
      assert.match(await card.textContent(),/Kitsilano Turf · Ages 5–14/);
      assert.deepEqual(await card.locator('dd').allTextContents(),['$'+week.price,'$'+week.fullDayPrice,'$60']);
      assert.equal(await card.getByRole('link',{name:'Choose Week 2'}).getAttribute('href'),route);
      assert.equal(await card.getByRole('link',{name:/Book a drop-in/}).getAttribute('href'),route+'?kind=dropin');
      assert.match(await card.locator('.camp-confirmation').textContent(),/confirm your place by email before payment/);
      assert.match(await chooser.locator('#winter-week-2-title').textContent(),/Dec 28, 2026–Jan 1, 2027/);
      assert.equal(await page.locator('.camp-week-card').count(),1);
      assert.equal(await page.locator('a[href*="christmas-camp-registration"]').count(),0);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320);
      const school=page.locator('.camp-chooser + #school-day-off-camps');
      assert.equal(await school.count(),1);
      assert.deepEqual(await school.locator('dd').allTextContents(),['$100 CAD','$170 CAD','$60 CAD']);
      assert.match(await school.textContent(),/February 11–12, 2027/);
      assert.equal(await school.getByRole('link',{name:'Request a place'}).getAttribute('href'),'contact.html?program=school-day-off#contact-inquiry');
      assert.equal(await page.locator('#school-day-off-camps + .camp-learning').count(),1);
      await chooser.getByRole('link',{name:/Book a drop-in.*Week 2/}).click();
      assert.equal(new URL(page.url()).pathname,'/boxing-camp-registration.html');
      await page.locator('[name="Booking option"][value="dropin"]:checked').waitFor();
      await page.close();
    });

    await check('the finished Week 1 page takes no bookings and leads to Week 2',async()=>{
      for(const query of ['','?kind=dropin&slot=both'])for(const width of [320,1280]){
        const page=await context.newPage();page.on('pageerror',error=>{throw error;});
        await page.setViewportSize({width,height:844});
        await page.goto(origin+'/christmas-camp-registration.html'+query);
        assert.match(await page.getByRole('heading',{level:1}).textContent(),/^Winter Camp Week\s1 has finished$/);
        assert.equal(await page.locator('form,input,select,textarea,[type="submit"]').count(),0);
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
        await page.getByRole('link',{name:'Choose Week 2'}).click();
        await page.locator('#camp-registration').waitFor();
        assert.equal(new URL(page.url()).pathname,'/boxing-camp-registration.html');
        await page.close();
      }
    });

    await check('drop-in time, daily price and lunch follow the selected session before choosing dates',async()=>{
      for(const width of [375,1280]){
        const page=await pageFor('?kind=dropin&slot=pm');
        await page.setViewportSize({width,height:844});
        const session=page.locator('[name="Daily session"]');
        const quickTime=page.locator('[data-quick-camp-time]');
        const detailsTime=page.locator('[data-camp-info-time]');
        const rate=page.locator('[data-camp-info-savings]');
        assert.equal(await quickTime.innerText(),'12:30–3:30 PM');
        assert.equal(await detailsTime.innerText(),'12:30–3:30 PM');
        await session.selectOption('both');
        assert.match(await quickTime.innerText(),/9 AM–noon & 12:30–3:30 PM · Supervised lunch included/);
        assert.match(await rate.innerText(),/\$120 per day for both sessions/);
        const firstDay=page.locator('[name="Camp days"]').first();
        await firstDay.check();
        assert.equal(await page.locator('[data-camp-total]').innerText(),'$120 CAD');
        await firstDay.uncheck();
        await session.selectOption('am');
        assert.equal(await quickTime.innerText(),'9 AM–noon');
        assert.equal(await detailsTime.innerText(),'9 AM–noon');
        assert.match(await rate.innerText(),/\$60 per 3-hour session/);
        assert.equal(await page.locator('#camp-registration [type="submit"]').isDisabled(),true);
        await page.close();
      }
    });

    await check('full-day incentives reach family totals, requests and receipts',async()=>{
      const price=315,separate=370,saving=55;
      const page=await pageFor('?slot=both');await fill(page,true);
      assert.equal(await page.locator('[data-camp-total]').textContent(),'$'+price*2+' CAD');
      assert.equal(await page.locator('[data-camp-standard]').textContent(),'$'+separate*2);
      assert.equal(await page.locator('[data-camp-saving]').textContent(),'$'+saving*2);
      assert.match(await page.locator('[data-camp-info-savings]').textContent(),/Morning \+ afternoon separately/);
      assert.match(await page.locator('[data-camp-info-lunch]').textContent(),/Supervised lunch included/);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      await submit(page);await page.locator('#camp-receipt').waitFor({state:'visible'});
      const requests=await requestData(page);assert.equal(requests.length,2);
      assert(requests.every(r=>r['Price CAD']===String(price)&&r['Camp slot']==='both'&&r['Camp session keys'].split('; ').length===10));
      assert((await page.locator('.camp-receipt-details').textContent()).includes('Total for all players: $'+price*2+' CAD'));
      await page.close();
    });

    await check('two siblings retain one family reference and separate canonical per-player requests',async()=>{
      const page=await pageFor();await fill(page,true);
      assert.equal(await page.locator('[data-camp-total]').textContent(),'$370 CAD');
      await submit(page);await page.locator('#camp-receipt').waitFor({state:'visible'});
      const requests=await requestData(page);assert.equal(requests.length,2);
      assert.deepEqual(requests.map(r=>r['Player name']),['Fixture Player One','Fixture Player Two']);
      assert.deepEqual(requests.map(r=>r['Player age']),['7','10']);
      assert.equal(requests[1].Notes,'Second player fixture note');
      assert(requests.every(r=>r.email==='fixture@example.invalid'&&r['Price CAD']==='185'&&r['Family players']==='2'&&r['Registration version']==='SS-CAMP-V2'&&r['Camp slot']==='am'));
      assert.equal(requests[0]['Family reference'],requests[1]['Family reference']);
      assert.notEqual(requests[0]['Client reference'],requests[1]['Client reference']);
      assert(requests.every(r=>/^SS-CAMP-[A-Z0-9-]{6,40}$/.test(r['Client reference'])));
      assert.match(await page.locator('.camp-receipt-details').textContent(),/Total for all players: \$370 CAD/);
      await page.evaluate(()=>document.querySelector('#camp-registration').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
      assert.equal((await requestData(page)).length,2);await page.close();
    });
    await check('explicit rejection permits retry with unchanged player and family references',async()=>{
      const page=await pageFor();await fill(page);await outcome(page,['reject','accept']);
      await submit(page);await failStatus(page,/not accepted/);
      assert.equal(await page.locator('#camp-registration [type="submit"]').isDisabled(),false);
      await submit(page);await page.locator('#camp-receipt').waitFor({state:'visible'});
      const requests=await requestData(page);assert.equal(requests.length,2);
      assert.equal(requests[0]['Client reference'],requests[1]['Client reference']);assert.equal(requests[0]['Family reference'],requests[1]['Family reference']);await page.close();
    });
    await check('partial sibling acceptance locks details and retries only the explicitly rejected player',async()=>{
      const page=await pageFor();await fill(page,true);await outcome(page,['accept','reject']);
      await submit(page);await failStatus(page,/Retry only the remaining players using the original details/);
      const status=await page.locator('#camp-status').textContent();assert.match(status,/Player 1: submitted/);assert.match(status,/Player 2: not accepted/);
      assert.equal(await page.locator('#camp-registration [type="submit"]').isDisabled(),true);assert.equal(await page.locator('.family-add-player').isDisabled(),true);
      assert.equal(await page.locator('[name="email"]').isDisabled(),true);assert.equal(await page.locator('#player-2-name').isDisabled(),true);
      assert.equal(await page.locator('#camp-receipt').isVisible(),false);
      await page.evaluate(()=>document.querySelector('#camp-registration').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
      assert.equal((await requestData(page)).length,2);
      await page.locator('.registration-retry').click();await page.locator('#camp-receipt').waitFor({state:'visible'});
      const requests=await requestData(page);assert.equal(requests.length,3);assert.deepEqual(requests[2],requests[1]);
      assert.equal(requests.filter(request=>request['Player name']==='Fixture Player One').length,1);await page.close();
    });
    await check('uncertain partial sibling outcomes keep all submissions locked without a retry button',async()=>{
      for(const failure of ['timeout','network','malformed']){
        const page=await pageFor();await fill(page,true);await outcome(page,['accept',failure]);
        await submit(page);await failStatus(page,/Sending has stopped to avoid duplicates/);
        assert.match(await page.locator('#camp-status').textContent(),/Player 2: delivery uncertain/);
        assert.equal(await page.locator('.registration-retry').count(),0);assert.equal(await page.locator('#camp-registration [type="submit"]').isDisabled(),true);
        assert.equal(await page.locator('#camp-receipt').isVisible(),false);
        await page.evaluate(()=>document.querySelector('#camp-registration').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
        assert.equal((await requestData(page)).length,2);await page.close();
      }
    });
    await check('timeouts never show a completed receipt or enable blind retries',async()=>{
      const page=await pageFor();await fill(page);await outcome(page,['timeout']);
      await submit(page);await failStatus(page,/delivery uncertain/);
      assert.equal(await page.locator('#camp-receipt').isVisible(),false);assert.equal(await page.locator('#camp-registration [type="submit"]').isDisabled(),true);
      assert.equal((await requestData(page)).length,1);await page.close();
    });
    await check('uncertain retry after a rejection changes state to uncertain and freezes',async()=>{
      const page=await pageFor();await fill(page);await outcome(page,['reject','timeout']);
      await submit(page);await failStatus(page,/not accepted/);await submit(page);await failStatus(page,/delivery uncertain/);
      assert.equal(await page.locator('#camp-registration [type="submit"]').isDisabled(),true);assert.equal(await page.locator('#camp-receipt').isVisible(),false);await page.close();
    });
    await check('Paid-day selection offers the cheaper full week for one or both daily slots',async()=>{
      for(const slot of ['am','both']){
        const page=await pageFor('?kind=dropin&slot='+slot);
        for(const date of ['2026-12-28','2026-12-29','2026-12-30','2026-12-31'])await page.locator('[name="Camp days"][value="'+date+'"]').check();
        assert.equal(await page.locator('[data-camp-total]').textContent(),slot==='am'?'$240 CAD':'$480 CAD');
        assert.equal(await page.locator('.camp-package-saving').isVisible(),true);
        assert.match(await page.locator('.camp-package-saving').textContent(),slot==='am'?/Save \$55 per player/:/Save \$165 per player/);
        await page.locator('.camp-package-saving button').click();
        assert.equal(await page.locator('[name="Booking option"][value="week"]').isChecked(),true);
        assert.equal(await page.locator('[data-camp-total]').textContent(),slot==='am'?'$185 CAD':'$315 CAD');
        assert.equal(await page.locator('#camp-dates li').count(),5);assert.match(await page.locator('#camp-dates').textContent(),/Jan 1/);
        await fill(page);await submit(page);await page.locator('#camp-receipt').waitFor({state:'visible'});
        const [request]=await requestData(page);assert.equal(request['Camp slot'],slot);assert.equal(request['Camp booking kind'],'week');assert.equal(request['Covered dates'].split(', ').length,5);
        assert.equal(request['Camp session keys'].split('; ').length,slot==='am'?5:10);await page.close();
      }
    });
    console.log(checks+' camp audit browser checks passed; no live requests.');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});

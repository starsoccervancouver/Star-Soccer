// Real exported bundle, owner sign-in and Worker. Simulate the academy's
// existing website locally and keep the test clipboard inside this browser.
const assert = require('node:assert/strict');
const path = require('node:path');
const btn = (root,name)=>root.getByRole('button',{name,exact:true});
async function fit(page) {
  const dimensions = await page.evaluate(()=>({
    screen:innerWidth, content:document.documentElement.scrollWidth,
    overflow:[...document.querySelectorAll('dialog[open],dialog[open] form')].some(e=>e.scrollWidth>e.clientWidth+1)
  }));
  assert(!dimensions.overflow && dimensions.content<=dimensions.screen+1,JSON.stringify(dimensions));
}
async function screenshot(page,demo,label) {
  if (process.env.STARTER_SCREENSHOT) await page.screenshot({
    path:path.join(path.dirname(process.env.STARTER_SCREENSHOT),demo.slug+'-'+label+'.png'),
    fullPage:label==='public'
  });
}
async function run() {
  const {preview} = await import('../scripts/start-coach-starter.mjs');
  const demo = await preview({headless:true,viewport:{width:375,height:812}});
  const {app,club,slug} = demo;
  const messages=[];
  try {
    const page = await demo.staffPage(app.invite);
    page.setDefaultTimeout(6500);
    page.on('pageerror',e=>messages.push(e.message));
    page.on('console',m=>{if (m.type()==='error'&&!m.text().includes('net::ERR_FAILED')) messages.push(m.text().slice(0,180));});
    await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{
      async writeText(value) { window.copied = value; }
    }}));
    await page.locator('#enroll-button').click();
    await btn(page,'New camp').click();
    const dialog = page.getByRole('dialog');
    const field = name=>dialog.locator('[name="'+name+'"]');
    const title = 'Meadow skills & games';
    const data = {title,description:'Two mornings of footwork and small-sided matches.',venue:'Meadow Field',
      first:'2030-07-09',last:'2030-07-11',startTime:'09:30',endTime:'11:00',minAge:'8',maxAge:'11',capacity:'12',price:'90.50'};
    for (const [key,value] of Object.entries(data)) await field(key).fill(value);
    assert.equal(await field('timeZone').inputValue(),club.timeZone);
    await dialog.locator('.camp-days button').nth(1).click();
    assert.equal(await dialog.locator('.camp-days [aria-pressed=true]').count(),2);
    await fit(page);
    await screenshot(page,demo,'editor');
    await btn(dialog,'Save draft').click();
    const camp = page.locator('.camp-item');
    await camp.getByText('Draft',{exact:true}).waitFor();
    assert.equal(await btn(camp,'Registration link').count(),0);
    assert.equal(await page.locator('.academy-row strong').count(),0);
    await btn(camp,'Preview').click();
    const frame = dialog.frameLocator('iframe');
    await frame.getByRole('heading',{name:title}).waitFor();
    assert.equal(await frame.locator('li').count(),2);
    assert.equal(await frame.locator('.price').textContent(),'C$90.50');
    assert.equal(await frame.locator('li').first().locator('time').getAttribute('datetime'),data.first);
    assert.equal(await frame.locator('li').last().locator('time').getAttribute('datetime'),data.last);
    const previewText = await frame.locator('body').textContent();
    assert(await frame.getByRole('button',{name:'Preview only'}).isDisabled());
    assert.equal(await frame.locator('input[name=ticket]').inputValue(),'');
    await frame.locator('body').evaluate(()=>document.fonts.ready);
    assert.equal(await frame.locator('.hero').evaluate(el=>getComputedStyle(el).borderRadius),'17px');
    await fit(page);
    await screenshot(page,demo,'preview');
    demo.dropNextSave('programmes/publish');
    await btn(dialog,'Publish camp').click();
    await dialog.getByText(/Couldn’t confirm/).waitFor();
    app.restart();
    await btn(dialog,'Publish camp').click();
    await btn(dialog,'Copy link').click();
    await dialog.getByText('Registration link copied.').waitFor();
    const link = await page.evaluate(()=>window.copied);
    assert.equal(new URL(link).origin,app.origin);
    assert.match(new URL(link).pathname,/^\/register\/[0-9a-f]{32}$/);
    assert.equal(await dialog.locator('input').inputValue(),link);
    await btn(dialog,'Close').click();
    await page.locator('.academy-row strong').nth(1).waitFor();
    assert.equal(await page.locator('.academy-row strong').count(),2);
    await fit(page);
    await screenshot(page,demo,'camps');

    const parent = await demo.staffPage(null,{width:360,height:780});
    parent.setDefaultTimeout(6500);
    await parent.route(club.siteUrl,route=>route.fulfill({contentType:'text/html',body:'<a href="'+link+'">Register</a>'}));
    await parent.goto(club.siteUrl);
    await parent.getByRole('link',{name:'Register',exact:true}).click();
    await parent.getByRole('heading',{name:title}).waitFor();
    assert.equal(await parent.locator('body').textContent(),previewText.replace('Preview only','Submit registration'));
    assert((await parent.locator('header').innerText()).includes(club.name));
    assert((await parent.locator('.zone').innerText()).includes(club.timeZone));
    assert.equal(await parent.locator('form[method=post]').count(),1);
    assert.equal(await parent.locator('script').count(),0);
    assert(await parent.locator('input[name=ticket]').inputValue());
    assert.equal((await parent.context().cookies()).length,0);
    await parent.evaluate(()=>document.fonts.ready);
    await fit(parent);
    await screenshot(parent,demo,'public');

    await page.setViewportSize({width:1280,height:840});
    await btn(camp,'Edit').click();
    await field('last').fill('2030-07-12');
    assert.equal(await dialog.locator('.camp-days [aria-pressed=true]').count(),3);
    await field('last').fill(data.last);
    await field('price').fill('115.75');
    await field('capacity').fill('14');
    assert.equal(await dialog.locator('.camp-days [aria-pressed=true]').count(),2);
    await btn(dialog,'Preview camp').click();
    await frame.getByText('C$115.75',{exact:true}).waitFor();
    await fit(page);
    await screenshot(page,demo,'revised');
    await parent.reload();
    assert.equal(await parent.locator('.price').innerText(),'C$90.50');
    await btn(dialog,'Publish changes').click();
    await btn(dialog,'Copy link').click();
    await dialog.getByText('Registration link copied.').waitFor();
    assert.equal(await page.evaluate(()=>window.copied),link);
    await parent.reload();
    assert.equal(await parent.locator('.price').innerText(),'C$115.75');
    await parent.getByText('14 places',{exact:true}).waitFor();
    await btn(dialog,'Unpublish').click();
    await btn(dialog,'Unpublish page').click();
    await camp.getByText('Unpublished',{exact:true}).waitFor();
    assert.equal((await app.fetch(new Request(link))).status,404);
    assert.equal(await page.locator('.academy-row strong').count(),2);
    assert.deepEqual(demo.failures,[]);
    assert.deepEqual(messages,[]);
    console.log('PASS '+club.name+' · camp drafts, owner preview, interrupted publish, external Register button, private edit, stable link and withdrawal');
  } catch(error) {
    console.error('Browser check',demo.failures,messages);
    throw error;
  } finally { await demo.close(); }
}
run().catch(error=>{console.error(error);process.exitCode=1;});

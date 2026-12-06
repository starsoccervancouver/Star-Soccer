/* The form service, Gmail notification and ledger writes here are synthetic. */
const assert = require('node:assert/strict');

module.exports = async function checkSelectivo(browser, base) {
  const page = await browser.newPage({viewport: {width: 375, height: 812}});
  const requests = [];
  let response = {status: 422, body: {errors: ['check fields']}};
  let slots = null;
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === base) {
      if (url.pathname === '/selectivo.html' && slots !== null) {
        const html = await (await route.fetch()).text();
        return route.fulfill({contentType:'text/html', body:html.replace(/(id="selectivo-schedule">)[^<]*/, '$1' + JSON.stringify(slots))});
      }
      return route.continue();
    }
    if (url.host !== 'formspree.io') return route.abort();
    assert.equal(url.pathname, '/f/mvkkyyyw');
    const req = route.request();
    const payload = new Response(req.postDataBuffer(), {headers: {'Content-Type': req.headers()['content-type']}});
    requests.push(Object.fromEntries(await payload.formData()));
    return route.fulfill({status:response.status, json:response.body});
  });
  const form = page.locator('#selectivo-interest');
  const submit = form.locator('[type=submit]');
  const feedback = form.locator('[data-feedback]');
  async function completeFields() {
    await form.getByLabel('Parent or guardian name').fill('Example Guardian');
    await form.getByLabel('Parent or guardian email').fill('guardian@example.test');
    await form.getByLabel('Player name', {exact:true}).fill('Example Player');
    await form.getByLabel('Player birth year').fill('2014');
    await form.getByRole('checkbox').check();
  }
  try {
    await page.addInitScript(() => {
      window.tryoutMeasurements = [];
      window.gtag = (...args) => window.tryoutMeasurements.push(args);
    });
    const measurements = () => page.evaluate(() => window.tryoutMeasurements.filter(args => args[1] === 'selectivo_tryout_submission_accepted'));
    await page.clock.install({time:new Date('2026-12-01T12:00:00Z')});
    await page.goto(base + '/selectivo.html');
    for (const width of [375, 1280]) {
      await page.setViewportSize({width, height: 812});
      for (const [name, destination] of [['Register for a tryout', '#selectivo-interest'], ['Explore preparation', '#preparation']]) {
        const shortcut = page.locator('.sel-actions').getByRole('link', {name});
        await shortcut.click();
        assert.equal(new URL(page.url()).hash, destination);
        await page.waitForFunction(selector => {
          const top = document.querySelector(selector).getBoundingClientRect().top;
          return top >= document.querySelector('.site-header').getBoundingClientRect().bottom - 1 && top < innerHeight;
        }, destination);
      }
    }
    await page.setViewportSize({width:375,height:812});
    const dates = form.getByLabel('Tryout date');
    assert.equal(await dates.locator('option').count(),4);
    await dates.selectOption({label:'Both sessions'});
    await submit.click();
    assert.equal(await form.evaluate(el => el.checkValidity()),false);
    assert.equal(requests.length,0);
    await completeFields();
    await form.getByLabel('Player birth year').fill('9999');
    await submit.click();
    assert.equal(requests.length,0);
    await form.getByLabel('Player birth year').fill('2014');
    await submit.click();
    await feedback.getByText(/did not accept/).waitFor();
    assert.deepEqual(await measurements(), []);
    assert.equal(await submit.isEnabled(),true);
    assert.equal(await form.getByLabel('Player name',{exact:true}).inputValue(),'Example Player');

    response = {status:200, body:{next:'/accepted'}};
    await form.evaluate(el => {el.requestSubmit(); el.requestSubmit();});
    await feedback.getByText(/registration was submitted/).waitFor();
    assert.equal(requests.length,2);
    assert.equal(requests[0]['Client reference'],requests[1]['Client reference']);
    assert.equal(await submit.isDisabled(),true);
    assert.equal(await feedback.evaluate(el=>el===document.activeElement),true);
    assert.deepEqual(await page.evaluate(()=>window.StarFunnel.events()), [
      {event:'program_view',program:'selectivo'},
      {event:'registration_start',program:'selectivo'},
      {event:'submission_accepted',program:'selectivo',kind:'tryout'}
    ]);
    assert.deepEqual(await measurements(), [['event','selectivo_tryout_submission_accepted',{send_to:'G-RP4ZF0M5LN'}]]);
    const intake = requests.at(-1);
    assert.equal(intake['Player birth year'],'2014');
    assert.match(intake['Requested tryout'],/December 13.*1:30.*Kitsilano Turf.*December 20.*1:30.*Kitsilano Turf/);
    assert.ok(intake['Requested option'].includes(intake['Requested tryout']));
    assert.equal(intake['Tryout contact acknowledgement'],'Yes');
    assert.equal(intake['Registration version'],undefined);

    // Exercise the real staff classifier and save path with the captured browser payload.
    const {classifyMessage} = await import('../private-attendance/gmail-message.mjs');
    const {syncLedgerEvent} = await import('../private-attendance/gmail-ledger.mjs');
    const body = Object.entries(intake).map(([key,value]) => key + ': ' + value).join('\n');
    const message = {id:'synthetic',threadId:'synthetic',internalDate:String(Date.now()),labelIds:['INBOX'],
      payload:{headers:[{name:'From',value:'noreply@formspree.io'},{name:'Subject',value:intake.subject},
        {name:'Authentication-Results',value:'mx.google.com; dmarc=pass header.from=formspree.io'}],
        mimeType:'text/plain',body:{data:Buffer.from(body).toString('base64url')}}};
    const writes = [];
    await syncLedgerEvent({list:async()=>[],save:async(table,fields)=>writes.push({table,fields})},
      classifyMessage(message,{},'staff@example.test'));
    assert.deepEqual(writes.map(row=>row.table),['intake']);
    assert.equal(writes[0].fields.Kind,'Question');
    assert.equal(writes[0].fields['Player name'],'Example Player');
    assert.equal(writes[0].fields['Requested training'],intake['Requested option']);

    const start = Date.UTC(new Date().getUTCFullYear()+1,11,12,18);
    const slot = (hour, requests) => ({start:new Date(start+hour*3600000).toISOString(),
      end:new Date(start+(hour+1)*3600000).toISOString(),venue:'Synthetic field',requests});
    slots = [slot(0,'closed'),slot(2,'open')];
    await page.reload();
    assert.equal(await page.locator('#sel-schedule li').count(),2);
    await completeFields();
    const choice = form.getByLabel('Tryout date');
    assert.equal(await choice.evaluate(el=>el.options.length),2);
    assert.equal(await form.evaluate(el=>el.checkValidity()),false);
    await choice.selectOption({index:1});
    await submit.click();
    await feedback.getByText(/registration was submitted/).waitFor();
    assert.match(requests.at(-1)['Requested option'],/Synthetic field/);

    response = {status:503, body:{}};
    await page.reload();
    await choice.selectOption({index:1});
    await completeFields();
    await submit.click();
    await feedback.getByText(/could not confirm/).waitFor();
    assert.deepEqual(await measurements(), []);
    assert.equal(await submit.isDisabled(),true);
    assert.equal(await form.getByRole('link',{name:/Email these details|Open email/}).count(),1);
    slots = [slot(0,'closed')];
    await page.reload();
    assert.equal(await form.isVisible(),false);
    assert.equal(await page.getByRole('heading',{name:'Tryout registration is closed'}).count(),1);
  } finally { await page.close(); }
};

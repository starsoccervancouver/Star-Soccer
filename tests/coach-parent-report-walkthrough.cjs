/* Run after the match-log walkthrough in the same isolated Coach Desk.
   Only the actual family-facing preview is exported. */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { openDestination } = require('./coach-fixture-navigation.cjs');

const familyCopy = {
  'Match observations': 'Against Harbour Juniors, Maya’s first touch took her toward a defender who had come up on her right. We saw a similar moment near the touchline against Cedar Rovers when she turned into pressure.',
  'Strengths': 'Maya can find time for a quick look over her shoulder before the ball reaches her feet, even with a defender one stride away. We saw her do this repeatedly against Northside United.',
  'Training priority': 'We want Maya to spot the open side before her first touch. In practice, a teammate will pass to her while a defender closes one of two gates. As the ball travels, Maya will look over the shoulder farther from the ball and take her first touch through the open gate.',
  'Next-game progress': 'Against Cedar Rovers, Maya checked her shoulder before receiving 2 of the first 5 passes we counted. We counted only passes where a defender was within one stride of her. Against Northside United on Dec 13, she checked on 4 of 5 using the same rule. We’ll practise looking over either shoulder and repeat the count next match.'
};

async function runParentReport({page, card, maya, milo, openOtherCard, output}) {
  await fs.mkdir(output, {recursive:true});
  const panel = card.locator('#profile-parent-report');
  const preview = panel.locator('#parent-report-preview');
  const headings = Object.keys(familyCopy);
  const requests = [];
  const logRequest = req => requests.push({method:req.method(),path:new URL(req.url()).pathname});
  page.on('request',logRequest);
  const openPanel = async () => {
    if (!await panel.evaluate(el => el.open)) await panel.locator('summary').first().click();
  };
  const button = name => panel.getByRole('button',{name,exact:true});
  const input = name => panel.getByRole('textbox',{name,exact:true});
  const containsPrivateData = /First-half sideline video|pilot inquiry|https?:\/\/|mailto:|[\w.+-]+@[\w.-]+|rec\d{14}|a10000000000000[12]|Source training priority|Supporting observations|Save draft|Milo Rowan/i;
  async function checkSize(label) {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), label + ' fits without sideways scrolling');
  }
  async function screenshot(width,name) {
    await page.setViewportSize({width,height:844});
    await checkSize('Family preview at ' + width);
    const bounds = await preview.boundingBox();
    // Keep the pinned app header outside the captured family-facing article.
    await page.setViewportSize({width,height:Math.ceil(bounds.height)+360});
    await preview.evaluate(el => el.scrollIntoView({block:'center',behavior:'instant'}));
    await preview.screenshot({path:path.join(output,name+'.png'),animations:'disabled'});
  }
  try {
    await openOtherCard(maya);
    await openPanel();
    await button('Prepare report').click();
    const source = panel.getByRole('combobox',{name:'Source training priority',exact:true});
    if (!await source.inputValue()) await source.selectOption({label:'Check the far shoulder before receiving under pressure'});
    for (const opponent of ['Harbour Juniors','Cedar Rovers'])
      await panel.getByRole('checkbox',{name:new RegExp(opponent)}).check();
    const check = panel.getByRole('combobox',{name:'Next-game check',exact:true});
    await check.selectOption('');
    await button('Use selected notes').click();
    assert.ok((await input('Match observations').inputValue()).length>0);
    assert.equal(await input('Strengths').inputValue(),'','A strength requires the coach’s own assessment');
    assert.ok(!containsPrivateData.test(await input('Match observations').inputValue()));
    assert.ok(!containsPrivateData.test(await input('Training priority').inputValue()));
    await input('Match observations').fill(familyCopy['Match observations']);
    await input('Training priority').fill(familyCopy['Training priority']);
    const pendingStrength='Maya showed she can look over her shoulder with a defender close to her against Cedar Rovers.';
    await input('Strengths').fill(pendingStrength);
    await button('Preview report').click();
    await preview.getByText('Next-game progress is pending for this report.',{exact:true}).waitFor();
    assert.ok(!(await preview.innerText()).includes('4 of 5'),'Unmeasured progress has no invented result');
    await button('Back to editor').click();
    const later = await check.locator('option').filter({hasText:'Northside United'}).getAttribute('value');
    page.once('dialog',dialog=>dialog.dismiss());
    await check.selectOption(later);
    assert.equal(await check.inputValue(),'','Cancelling an evidence change keeps the original selection');
    assert.equal(await input('Strengths').inputValue(),pendingStrength);
    page.once('dialog',dialog=>dialog.accept());
    await check.selectOption(later);
    assert.equal(await input('Strengths').inputValue(),'','Review the strength when its supporting evidence changes');
    await input('Strengths').fill(familyCopy.Strengths);
    await button('Use selected notes').click();
    for (const label of headings.slice(0,3))
      assert.equal(await input(label).inputValue(),familyCopy[label],'Prefilling preserves coach wording');
    await input('Next-game progress').fill(familyCopy['Next-game progress']);
    for (const width of [320,390]) {
      await page.setViewportSize({width,height:844});
      await checkSize('Report editor at ' + width);
    }
    await button('Preview report').click();
    for (const text of Object.values(familyCopy)) await preview.getByText(text,{exact:true}).waitFor();
    assert.equal(await panel.getByRole('button',{name:/\b(?:send|email|share)\b/i}).count(),0);
    assert.equal(await panel.locator('a[href^="mailto:"],a[href*="mail.google.com"]').count(),0);
    const saves = requests.filter(r=>r.path.endsWith('/match-analysis/report'));
    assert.equal(saves.length,0,'Opening, prefilling and previewing do not save a draft');
    const [saved] = await Promise.all([
      page.waitForResponse(res=>res.url().endsWith('/match-analysis/report')),button('Save draft').click()
    ]);
    assert.equal(saved.status(),200);
    const {report} = await saved.json();
    assert.equal(report.playerId,maya.id);
    assert.equal(report.observationIds.length,2);
    assert.equal(report.checkId,later);

    await page.reload();
    await openDestination(page,'profiles');
    if (!await card.getByRole('heading',{name:maya.name,exact:true}).isVisible())
      await page.locator('[data-profile-id="'+maya.id+'"]').click();
    await openPanel();
    const title = await preview.getByRole('heading',{name:maya.name,exact:true}).innerText();
    const sections = [];
    for (const heading of headings) {
      const name = await preview.getByRole('heading',{name:heading,exact:true}).innerText();
      const text = await preview.getByText(familyCopy[heading],{exact:true}).innerText();
      sections.push({heading:name,text});
    }
    assert.ok(!containsPrivateData.test(await preview.innerText()),'The family preview contains no internal record data or controls');
    assert.equal(await preview.locator('a,input,button,textarea,select').count(),0);
    await fs.writeFile(path.join(output,'maya-parent-report.json'),JSON.stringify({title,sections},null,2)+'\n','utf8');
    await screenshot(1120,'maya-parent-report');
    await screenshot(390,'maya-parent-report-mobile');
    await page.setViewportSize({width:320,height:844});
    await checkSize('Saved report at 320');
    await openOtherCard(milo);
    await openPanel();
    await panel.getByText(/no .*priorit|record .*priorit|add .*priority|create .*priority|needs .*priority|save .*priority/i).first().waitFor();
    assert.equal(await panel.getByRole('button',{name:'Edit report'}).count(),0);
    assert.ok(!(await panel.innerText()).includes('Maya'));
    assert.equal(requests.filter(r=>r.path.endsWith('/match-analysis/report')).length,1);
    assert.ok(!requests.some(r=>/\/(?:send|mail|reply|confirm|outbox)(?:\/|$)/i.test(r.path)),'No delivery operation was called');
    console.log('Maya’s family report saved and reopened with two observations, a coach-written strength, one priority and the later game check. No report on Milo’s card; no send action. See '+output);
  } finally {
    page.off('request',logRequest);
  }
}

module.exports = {runParentReport};

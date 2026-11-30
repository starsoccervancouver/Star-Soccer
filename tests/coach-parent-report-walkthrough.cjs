/* Run after the match-log walkthrough in the same isolated Coach Desk.
   Only the actual family-facing preview is exported. */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');

const familyCopy = {
  'Match observations': 'Against Harbour Juniors, Maya’s first touch took her toward a defender who had come up on her right. We saw a similar moment near the touchline against Cedar Rovers when she turned into pressure.',
  'Strengths': 'Maya can find time for a quick look over her shoulder before the ball reaches her feet, even with a defender one stride away. We saw her do this repeatedly against Northside United.',
  'Training priority': 'We want Maya to spot the open side before her first touch. In practice, a teammate will pass to her while a defender closes one of two gates. As the ball travels, Maya will look over the shoulder farther from the ball and take her first touch through the open gate.',
  'Next-game progress': 'Against Cedar Rovers, Maya checked her shoulder before receiving 2 of the first 5 passes we counted. We counted only passes where a defender was within one stride of her. Against Northside United on Dec 13, she checked on 4 of 5 using the same rule. We’ll practise looking over either shoulder and repeat the count next match.'
};

async function runParentReport({page, card, maya, milo, openOtherCard, output, pdfOutput, emailOutput, fixtureNetwork, email, seedNewerReport}) {
  await Promise.all([output, pdfOutput, emailOutput].map(folder => fs.mkdir(folder, { recursive: true })));
  const panel = card.locator('#profile-parent-report');
  const preview = panel.locator('#parent-report-preview');
  const headings = Object.keys(familyCopy);
  const desk = new URL(page.url());
  const assetDirectory = desk.pathname.replace(/\/$/, '') + '/assets/';
  const requests = [];
  const downloads = [];
  const logDownload = download => downloads.push(download.suggestedFilename());
  const logRequest = req => requests.push({
    method: req.method(), path: new URL(req.url()).pathname, url: req.url(), body: req.postData()
  });
  page.on('request',logRequest);
  page.on('download',logDownload);
  const openPanel = async () => {
    if (!await panel.evaluate(el => el.open)) await panel.locator('summary').first().click();
  };
  const button = name => panel.getByRole('button',{name,exact:true});
  const draftButton = button('Draft parent email');
  const draftLink = panel.getByRole('link',{name:'Open draft in Gmail',exact:true});
  const draftRequests = () => requests.filter(r => r.path.endsWith('/match-analysis/report-email-draft'));
  const statusPath = '/match-analysis/report-email-draft-status';
  const lookupResponse = () => page.waitForResponse(res => res.url().endsWith(statusPath));
  const input = name => panel.getByRole('textbox',{name,exact:true});
  async function reloadMayaCard() {
    assert.equal(new URLSearchParams(new URL(page.url()).hash.slice(1)).get('player'),maya.id);
    await page.reload();
    await card.getByRole('heading',{level:2,name:maya.name,exact:true}).waitFor();
  }
  async function reopenMayaReport() {
    await reloadMayaCard();
    await panel.locator('summary').waitFor();
    await page.waitForFunction(el=>el.open,await panel.elementHandle());
  }
  async function followDraftLink() {
    const href = await draftLink.getAttribute('href');
    const rel = (await draftLink.getAttribute('rel') || '').split(/\s+/);
    assert.ok(rel.includes('noopener') && rel.includes('noreferrer'));
    const [tab] = await Promise.all([page.context().waitForEvent('page'),draftLink.click()]);
    try {
      await tab.waitForURL(href);
      assert.equal(await tab.title(),'Isolated draft navigation');
      return new URL(tab.url());
    } finally {
      await tab.close();
    }
  }
  async function verifyMayaDestination(draftId, expectedUrl, downloadedPDF) {
    const opened = await followDraftLink();
    assert.equal(opened.href,expectedUrl);
    assert.equal(opened.origin,'https://mail.google.com');
    assert.equal(opened.pathname,'/mail/u/');
    assert.deepEqual([...opened.searchParams],[['authuser',email.mailbox]]);
    assert.ok(opened.hash.startsWith('#drafts?'));
    const compose = new URLSearchParams(opened.hash.slice('#drafts?'.length)).get('compose');
    const target = /^#thread-f:(\d+)\+msg-a:(r-\d+)$/.exec(compose);
    assert.ok(target,'Gmail should receive both the thread and the individual draft selector');
    const threadDrafts = email.drafts.filter(d=>d.message.threadId===BigInt(target[1]).toString(16));
    assert.equal(threadDrafts.length,2,'The thread alone cannot identify the intended draft');
    const selected = threadDrafts.filter(d=>d.id===target[2]);
    assert.equal(selected.length,1,'The clicked destination selects exactly one stored draft');
    const [captured] = selected;
    assert.equal(captured.id,draftId);
    assert.notEqual(captured.id,email.otherDraftId);
    assert.deepEqual(captured.message.payload.headers.filter(h=>/^(?:to|cc|bcc)$/i.test(h.name)),
      [{name:'To',value:'alex@example.test'}]);
    assert.deepEqual(captured.message.labelIds,['DRAFT']);
    const attachments = captured.message.payload.parts.filter(part=>part.filename);
    assert.equal(attachments.length,1);
    assert.equal(attachments[0].filename,'Maya Rowan - Parent match report.pdf');
    assert.equal(attachments[0].mimeType,'application/pdf');
    assert.ok(Buffer.from(attachments[0].body.data,'base64url').equals(downloadedPDF),'The opened attachment matches Download PDF byte for byte');
    return captured;
  }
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
  async function downloadReport(pdfFile, expectedFile, expectedWording) {
    const expected = {
      brand: await preview.locator('header p').innerText(),
      title: await preview.getByRole('heading', { level: 3 }).innerText(),
      sections: []
    };
    assert.equal(expected.title, maya.name);
    assert.equal(expected.brand, 'Star Soccer · Player development');
    for (const section of await preview.locator('section').all()) {
      expected.sections.push({
        heading: await section.getByRole('heading', { level: 4 }).innerText(),
        text: await section.locator('p').innerText()
      });
    }
    assert.deepEqual(expected.sections, headings.map(heading => ({ heading, text: expectedWording[heading] })));
    const start = requests.length;
    const [download] = await Promise.all([
      page.waitForEvent('download'), button('Download PDF').click()
    ]);
    assert.equal(download.suggestedFilename(), 'Maya Rowan - Parent match report.pdf');
    assert.equal(new URL(download.url()).protocol, 'blob:', 'Report bytes are generated on this device');
    await download.saveAs(pdfFile);
    assert.equal(await download.failure(), null);
    const bytes = await fs.readFile(pdfFile);
    assert.ok(bytes.subarray(0, 5).equals(Buffer.from('%PDF-')), 'Downloaded file has a PDF signature');
    assert.match(bytes.subarray(-128).toString('latin1'), /%%EOF\s*$/);
    for (const req of requests.slice(start)) {
      const url = new URL(req.url);
      assert.ok(req.method === 'GET' && !req.body && url.origin === desk.origin
        && url.pathname.startsWith(assetDirectory) && !url.search,
        'Downloading may load static assets only. Unexpected request: ' + req.method + ' ' + req.path);
    }
    await fs.writeFile(expectedFile, JSON.stringify(expected, null, 2) + '\n', 'utf8');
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
    await page.setViewportSize({width:390,height:844});
    await checkSize('Download from the pending preview at 390px');
    await draftButton.click();
    await panel.getByText('Save this report in Coach Desk before drafting the parent email.',{exact:true}).waitFor();
    assert.equal(draftRequests().length,0,'An unsaved preview cannot create a draft or fall back to an older saved report');
    assert.equal(await draftLink.count(),0);
    await downloadReport(path.join(output,'pending-preview.pdf'),path.join(output,'pending-preview.expected.json'),{
      ...familyCopy,
      Strengths:pendingStrength,
      'Next-game progress':'Next-game progress is pending for this report.'
    });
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
    assert.equal(await panel.getByRole('button',{name:/\b(?:send|share)\b/i}).count(),0);
    assert.equal(await panel.locator('a[href^="mailto:"],a[href*="mail.google.com"]').count(),0);
    const saves = requests.filter(r=>r.path.endsWith('/match-analysis/report'));
    assert.equal(saves.length,0,'Opening, prefilling and previewing do not save a draft');
    const [saved,onSave] = await Promise.all([
      page.waitForResponse(res=>res.url().endsWith('/match-analysis/report')),lookupResponse(),button('Save draft').click()
    ]);
    assert.equal(saved.status(),200);
    assert.deepEqual(await onSave.json(),{draft:null});
    const {report} = await saved.json();
    assert.equal(report.playerId,maya.id);
    assert.equal(report.observationIds.length,2);
    assert.equal(report.checkId,later);

    const [firstLookup] = await Promise.all([lookupResponse(),reopenMayaReport()]);
    assert.deepEqual(await firstLookup.json(),{draft:null},'Opening a saved report that has no email does not draft one');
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
    await downloadReport(path.join(pdfOutput,'Maya Rowan - Parent match report.pdf'),
      path.join(pdfOutput,'maya-parent-report.expected.json'),familyCopy);
    for (const width of [320,390]) {
      await page.setViewportSize({width,height:844});
      await checkSize('Parent email controls at '+width);
      const [download,draft] = await Promise.all([button('Download PDF').boundingBox(),draftButton.boundingBox()]);
      assert.ok(Math.abs(download.y-draft.y)<2 && draft.x>=download.x+download.width-1,'The two report actions sit beside each other');
    }
    const draftResponse = () => page.waitForResponse(res=>res.url().endsWith('/match-analysis/report-email-draft'));
    assert.equal(await draftLink.count(),0,'No draft link before the saved report has a verified draft');
    const initialCount = email.drafts.length;
    assert.equal(initialCount,1,'A different family already has a draft in the mailbox');
    const existingCalls = email.gmailCalls.length;
    const releaseDraft = Promise.withResolvers();
    fixtureNetwork.emailDraftDelay = releaseDraft.promise;
    const creating = draftResponse();
    try {
      await Promise.all([
        page.waitForRequest(req=>req.url().endsWith('/match-analysis/report-email-draft')),
        draftButton.evaluate(el=>{el.click();el.click();})
      ]);
      assert.equal(await draftLink.count(),0,'The link is hidden while Gmail verification is pending');
    } finally {
      fixtureNetwork.emailDraftDelay=null;
      releaseDraft.resolve();
    }
    const created = await creating;
    assert.equal(created.status(),200);
    const {recipient,draftId,draftUrl} = await created.json();
    const success = 'Unsent Gmail draft for alex@example.test. Maya Rowan’s report is attached.';
    await panel.getByText(success,{exact:true}).waitFor();
    await draftLink.waitFor();
    for (const width of [320,390]) {
      await page.setViewportSize({width,height:844});
      await checkSize('Ready Gmail draft link at '+width);
      const bounds = await draftLink.boundingBox();
      assert.ok(bounds.width > 0 && bounds.x >= 0 && bounds.x + bounds.width <= width);
    }
    assert.equal(recipient,'alex@example.test');
    assert.equal(email.drafts.length,initialCount+1);
    assert.deepEqual(draftRequests().map(r=>JSON.parse(r.body)),[
      {playerId:maya.id,reportId:report.id,version:report.version}
    ],'Double-click makes a single versioned request with no client-provided recipient, note or attachment');
    const downloadedPDF = await fs.readFile(path.join(pdfOutput,'Maya Rowan - Parent match report.pdf'));
    const captured = await verifyMayaDestination(draftId,draftUrl,downloadedPDF);
    const other = email.drafts.find(d=>d.id===email.otherDraftId);
    assert.equal(other.message.payload.headers.find(h=>h.name==='To').value,'jordan@example.test');
    assert.equal(other.message.payload.parts.find(p=>p.filename).filename,'Quinn Reed - Parent match report.pdf');
    await fs.writeFile(path.join(emailOutput,'Maya Rowan - fictional unsent draft.eml'),captured.raw);
    await fs.copyFile(path.join(pdfOutput,'maya-parent-report.expected.json'),path.join(emailOutput,'family-preview.json'));
    // A later report saved by another session must not take over Maya's original selection.
    await seedNewerReport({...saved.request().postDataJSON(),id:'00000000-0000-4000-8000-000000000701',
      observationSummary:'A later observation with a different focus.'});
    const beforeRestore = email.gmailCalls.length;
    const [reopened] = await Promise.all([lookupResponse(),reopenMayaReport()]);
    assert.equal(reopened.status(),200);
    assert.deepEqual((await reopened.json()).draft,{draftId,recipient,draftUrl});
    await draftLink.waitFor();
    const selector = panel.getByRole('combobox',{name:'Saved reports',exact:true});
    assert.equal(await selector.locator('option').count(),2);
    assert.equal(await selector.inputValue(),report.id,'The selected report survives a reload even with a newer report available');
    await verifyMayaDestination(draftId,draftUrl,downloadedPDF);
    assert.ok(email.gmailCalls.slice(beforeRestore).some(call=>call.method==='GET' && call.resource==='drafts/'+draftId),
      'Reload checks the actual saved draft in Gmail');
    // A coach may switch siblings while the existing-draft read or PDF download is pending.
    const modulePath = '**' + assetDirectory + 'parent-report-pdf.js';
    const release = Promise.withResolvers();
    fixtureNetwork.emailStatusDelay = release.promise;
    fixtureNetwork.pdfModuleDelay = release.promise;
    const delayed = lookupResponse();
    await Promise.all([page.waitForRequest(req=>req.url().endsWith(statusPath)),reopenMayaReport()]);
    assert.equal(await draftLink.count(),0,'No stale link while Gmail verification is pending');
    const previousControl = await button('Download PDF').elementHandle();
    try {
      await Promise.all([page.waitForRequest(modulePath), button('Download PDF').click()]);
      await openOtherCard(milo);
    } finally {
      release.resolve();
      fixtureNetwork.pdfModuleDelay = null;
      fixtureNetwork.emailStatusDelay = null;
    }
    assert.equal((await delayed).status(),200);
    await page.waitForFunction(el => !el.hasAttribute('aria-busy'), previousControl);
    await openPanel();
    await panel.getByText(/no .*priorit|record .*priorit|add .*priority|create .*priority|needs .*priority|save .*priority/i).first().waitFor();
    assert.equal(await panel.getByRole('button',{name:'Edit report'}).count(),0);
    assert.equal(await button('Download PDF').count(),0,'A sibling with no report cannot download Maya’s file');
    assert.equal(await draftButton.count(),0,'A sibling with no report cannot draft an email about Maya');
    assert.equal(await draftLink.count(),0,'A delayed response must not expose Maya’s draft on her sibling’s card');
    assert.ok(!(await panel.innerText()).includes('Maya'));
    const returning = lookupResponse();
    await openOtherCard(maya);
    await page.waitForFunction(el=>el.open,await panel.elementHandle());
    assert.equal((await returning).status(),200);
    await draftLink.waitFor();
    assert.equal(await selector.inputValue(),report.id);
    await verifyMayaDestination(draftId,draftUrl,downloadedPDF);
    const lookupsBeforeClose = requests.filter(r=>r.path.endsWith(statusPath)).length;
    await panel.locator('summary').first().click();
    await reloadMayaCard();
    assert.equal(await panel.evaluate(el=>el.open),false,'Explicitly closing the report is respected after reload');
    assert.equal(requests.filter(r=>r.path.endsWith(statusPath)).length,lookupsBeforeClose,'A closed report does not check Gmail');
    assert.equal(draftRequests().length,1,'Reloading the page and returning from another player only look up the draft');
    assert.equal(email.drafts.length,initialCount+1);
    assert.ok(email.gmailCalls.slice(beforeRestore).every(call=>call.method==='GET'),'Restoration must not write to Gmail');
    assert.deepEqual(email.gmailCalls.slice(existingCalls).filter(call=>call.method!=='GET'),[{method:'POST',resource:'drafts'}]);
    assert.ok(!email.gmailCalls.some(call=>/send/i.test(call.resource)));
    assert.equal(requests.filter(r=>r.path.endsWith('/match-analysis/report')).length,1);
    assert.deepEqual(downloads, Array(2).fill('Maya Rowan - Parent match report.pdf'));
    assert.ok(!requests.some(r=>/\/(?:send|mail|reply|confirm|outbox)(?:\/|$)/i.test(r.path)),'No delivery operation was called');
    console.log('Downloaded PDFs from Maya’s pending preview and reopened measured report. No save, message or external request from either download; Milo has no download. See '+pdfOutput);
    console.log('After reloading and returning from Milo’s card, the restored Gmail link reopened Maya’s original draft to Alex Rowan. Its PDF matched Download PDF. Gmail received only reads during restoration. See '+emailOutput);
  } finally {
    page.off('request',logRequest);
    page.off('download',logDownload);
  }
}

module.exports = {runParentReport};

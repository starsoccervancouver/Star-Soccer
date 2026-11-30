/* Runs inside the Coach Desk browser fixture after the player’s two inquiries have been linked. */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { openDestination } = require('./coach-fixture-navigation.cjs');

const clip = {
  matchDate: '2027-01-03', matchLabel: 'Video fixture', clipReference: 'Corner practice recording',
  moment: '03:15', observed: 'A corner from the left landed beyond the six-yard area.'
};
const live = {
  matchDate: '2027-01-10', matchLabel: 'Practice match A',
  moment: '18th minute, left corner', observed: 'Of the first three corners, one landed in the six-yard area and two carried beyond it.'
};
const priority = {
  title: 'Deliver corners into the six-yard area',
  practice: 'Place a target in the six-yard area. Take three corners from each side and adjust the weight of the kick after each attempt.',
  measure: 'Count how many of the first three corner kicks land in the six-yard area.'
};
const nextGame = {
  matchDate: '2027-01-17', matchLabel: 'Practice match B', moment: 'First three corners',
  result: 'Two of the first three corners landed in the six-yard area. The third went beyond the target.',
  nextStep: 'Compare the landing spots from the left and right in the next practice match.'
};

async function runObservationLog({page, card, testPlayer, sibling, cases, openOtherCard, output}) {
  await fs.mkdir(output, { recursive: true });
  const log = card.locator('#profile-observation-log');
  async function openLog() {
    if (!await log.evaluate(element => element.open)) await log.locator('summary').first().click();
  }
  async function capture(name, element) {
    const bounds = await element.boundingBox();
    await page.setViewportSize({ width: 1120, height: Math.ceil(bounds.height) + 260 });
    await element.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await element.screenshot({ path: path.join(output, name + '.png'), animations: 'disabled' });
    await page.setViewportSize({ width: 1120, height: 850 });
  }
  async function checkWidths(label) {
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 });
      const fits = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
      assert.ok(fits, label + ' should fit ' + width + 'px');
    }
    await page.setViewportSize({ width: 1120, height: 850 });
  }
  async function save(action, label) {
    const [response] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith('/match-analysis/' + action)),
      log.getByRole('button', { name: label, exact: true }).click()
    ]);
    assert.ok(response.ok(), action + ' response should succeed');
    return response.json();
  }
  async function enterMatch(match, locator = log) {
    await locator.getByLabel('Match date', { exact: true }).fill(match.matchDate);
    await locator.getByLabel('Opponent or fixture', { exact: true }).fill(match.matchLabel);
  }
  async function addObservation(example, source, momentLabel, screenshot) {
    if (source) {
      const inquiry = card.locator('#profile-match-analysis article').filter({hasText: cases[0].subject});
      await inquiry.getByRole('button', {name:'Log a match moment'}).click();
    } else {
      await log.getByRole('button', { name: 'Add observation' }).click();
    }
    const related = log.getByRole('combobox', { name: /^Related inquiry/ });
    if (source) {
      assert.equal(await related.inputValue(),source,'Clip shortcut selects the exact linked inquiry');
    } else {
      assert.equal(await related.inputValue(),'','Direct match moments start with no inquiry selected');
      await log.getByRole('combobox', { name: /^Observation type/ }).selectOption('observation');
    }
    const reference = log.getByLabel(/^Clip name or link/i);
    if(example.clipReference) await reference.fill(example.clipReference);
    else assert.equal(await reference.isVisible(),false,'Live moments do not need a clip reference');
    await enterMatch(example);
    await log.getByLabel(momentLabel, { exact: true }).fill(example.moment);
    await log.getByLabel('What happened?', { exact: true }).fill(example.observed);
    await checkWidths(momentLabel);
    await capture(screenshot, log.locator('form:visible'));
    const { observation } = await save('observation', 'Save observation');
    assert.equal(observation.messageId || null, source);
    assert.equal(observation.moment, example.moment);
    await log.getByText(example.observed, { exact: true }).first().waitFor();
    return observation.id;
  }

  await openOtherCard(testPlayer);
  await openLog();
  const clipId = await addObservation(clip, cases[0].messageId, 'Clip timestamp', 'clip-timestamp');
  const liveId = await addObservation(live, null, 'Live-game moment', 'live-game-moment');
  await log.getByRole('button', { name: 'Set training priority' }).click();
  for (const sample of [clip, live])
    await log.getByRole('checkbox', { name: new RegExp(sample.matchLabel) }).check();
  await log.getByLabel('Training priority', { exact: true }).fill(priority.title);
  await log.getByLabel('Practice plan', { exact: true }).fill(priority.practice);
  await log.getByLabel('What will you check in the next game?', { exact: true }).fill(priority.measure);
  await checkWidths('Training priority');
  await capture('training-priority', log.locator('form:visible'));
  const { priority: savedPriority } = await save('priority', 'Save priority');
  assert.deepEqual(new Set(savedPriority.observationIds), new Set([clipId, liveId]));
  assert.equal(savedPriority.measure, priority.measure);
  await log.getByRole('button', { name: 'Check next game' }).click();
  await enterMatch(nextGame);
  await log.getByLabel('Game moment', {exact:true}).fill(nextGame.moment);
  await log.getByLabel('What happened this time?', {exact:true}).fill(nextGame.result);
  await log.getByLabel('Next step (optional)', {exact:true}).fill(nextGame.nextStep);
  assert.ok((await log.locator('form:visible').innerText()).includes(priority.measure), 'Coach sees the original measure during reassessment');
  await checkWidths('Next-game check');
  await capture('next-game-check', log.locator('form:visible'));
  const { check } = await save('check', 'Save next-game check');
  assert.equal(check.priorityId, savedPriority.id);
  await log.getByText(nextGame.result, {exact:true}).first().waitFor();

  await page.reload();
  await openDestination(page, 'profiles');
  if (!await card.getByRole('heading', { name: testPlayer.name, exact: true }).isVisible())
    await page.locator('[data-profile-id="' + testPlayer.id + '"]').click();
  await openLog();
  await log.getByText(nextGame.result, {exact:true}).first().waitFor();
  const screen = await log.innerText();
  for (const id of [clipId,liveId,savedPriority.id,check.id])
    assert.equal(await log.locator('[data-record-id="' + id + '"]').count(),1, 'Each saved entry appears once');
  for (const text of [clip.moment,clip.clipReference,live.moment,priority.title,priority.measure,nextGame.matchLabel,nextGame.nextStep])
    assert.ok(screen.includes(text), 'The player’s saved log should include ' + text);
  await checkWidths('Saved log');
  await capture('test-player-match-log',card);
  await openOtherCard(sibling);
  await openLog();
  await log.getByRole('button', {name:'Add observation'}).waitFor();
  assert.equal(await log.locator('[data-record-id]').count(),0,'The sibling’s loaded card has no match evidence, priorities or checks');
  console.log('The player’s two observations support one training priority. The next-game check kept the same measure (1 of 3 to 2 of 3). Saved log survived reload; the sibling has no entries. See ' + output);
}

module.exports = { runObservationLog };

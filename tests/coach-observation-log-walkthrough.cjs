/* Runs inside the Coach Desk browser fixture after Maya's two inquiries have been linked. */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { openDestination } = require('./coach-fixture-navigation.cjs');

const clip = {
  matchDate: '2026-11-29', matchLabel: 'Harbour Juniors', clipReference: 'First-half sideline video',
  moment: '08:40', observed: 'At 0–0, Maya watched the pass arrive without looking over her right shoulder. Her first touch went toward the defender, who won the ball.'
};
const live = {
  matchDate: '2026-12-06', matchLabel: 'Cedar Rovers',
  moment: '24th minute, 1–1', observed: 'Near the right touchline, Maya turned into the defender on her inside shoulder. Across the first five pressured receptions, she looked over her shoulder before the ball arrived on 2 of 5.'
};
const priority = {
  title: 'Check the far shoulder before receiving under pressure',
  practice: 'Use a passer, a receiver, a defender and two gates. As the pass travels, the defender closes one gate. Maya checks her shoulder and takes her first touch through the open gate. Rotate after five passes.',
  measure: 'On the first five receptions with a defender within one stride, count how often Maya looks over her shoulder before the ball arrives.'
};
const nextGame = {
  matchDate: '2026-12-13', matchLabel: 'Northside United', moment: 'First half, minutes 6–29',
  result: 'Maya checked before the ball arrived on 4 of 5 pressured receptions. On the fifth she watched the pass and missed the defender coming from her right.',
  nextStep: 'Repeat the same count in the next match and keep the drill on both shoulders.'
};

async function runObservationLog({page, card, maya, milo, cases, openOtherCard, output}) {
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

  await openOtherCard(maya);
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
  if (!await card.getByRole('heading', { name: maya.name, exact: true }).isVisible())
    await page.locator('[data-profile-id="' + maya.id + '"]').click();
  await openLog();
  await log.getByText(nextGame.result, {exact:true}).first().waitFor();
  const screen = await log.innerText();
  for (const id of [clipId,liveId,savedPriority.id,check.id])
    assert.equal(await log.locator('[data-record-id="' + id + '"]').count(),1, 'Each saved entry appears once');
  for (const text of [clip.moment,clip.clipReference,live.moment,priority.title,priority.measure,nextGame.matchLabel,nextGame.nextStep])
    assert.ok(screen.includes(text), 'Maya’s saved log should include ' + text);
  await checkWidths('Saved log');
  await capture('maya-match-log',card);
  await openOtherCard(milo);
  await openLog();
  await log.getByRole('button', {name:'Add observation'}).waitFor();
  assert.equal(await log.locator('[data-record-id]').count(),0,'Milo’s loaded card has no match evidence, priorities or checks');
  console.log('Maya’s two observations support one training priority. The next-game check kept the same measure (2 of 5 to 4 of 5). Saved log survived reload; Milo has no entries. See ' + output);
}

module.exports = { runObservationLog };

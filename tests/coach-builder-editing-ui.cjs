/* Standalone drill editing regression. Fictional data and intercepted local assets only. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright');

(async () => {
  const {validateDiagram}=await import('../private-attendance/tactics-validation.mjs');
  const origin = 'https://builder.example.test';
  const profile = { email: 'builder@example.test', name: 'Fictional Builder', role: 'owner', sessionVersion: 1 };
  const standalone = { profile, tab: 'library', session: null, selected: '', sessions: [], notes: [], busy: false, planReady: false };
  const assets = {};
  const sheets = ['workspace', 'workspace-session', 'workspace-tactics', 'workspace-library'];
  for (const name of sheets) assets['/' + name + '.css'] = { type: 'text/css', body: fs.readFileSync('private-attendance/web/' + name + '.css', 'utf8') };
  for (const name of ['workspace-tactics', 'workspace-library']) assets['/' + name + '.js'] = { type: 'text/javascript', body: fs.readFileSync('private-attendance/web/' + name + '.js', 'utf8') };
  for (const [name, file] of [['manrope', 'manrope-normal-latin'], ['instrument-serif', 'instrument-serif-italic-latin']]) assets['/workspace/assets/' + name + '.woff2'] = { type: 'font/woff2', body: fs.readFileSync('fonts/' + file + '.woff2') };
  assets['/workspace'] = { type: 'text/html', body: '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' + sheets.map(name => '<link rel="stylesheet" href="/' + name + '.css">').join('') + '<script defer src="/workspace-tactics.js"></script><script defer src="/workspace-library.js"></script></head><body><main style="max-width:1200px;margin:auto"><section id="session-home"><details id="tactics-disclosure"><summary>Tactics</summary><section id="tactics-board-tools"></section></details><section id="coach-drill-library"></section></section><section id="standalone-drill-library"></section></main></body></html>' };
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1400, height: 1100 } });
    await context.exposeFunction('validateBuilderDiagram', diagram => diagram === null ? null : validateDiagram(diagram));
    await context.addInitScript(profile => {
      window.CoachClub = { name: 'Fictional Club', timeZone: 'America/Vancouver' };
      window.builderConfirm = true; window.builderPrompts = [];
      window.confirm = message => { builderPrompts.push(message); return builderConfirm; };
      window.builderCalls = []; window.builderRecords = []; window.builderTacticsCalls = [];
      window.addEventListener('coach:library-request', async event => {
        const { operation, payload, resolve, reject } = event.detail;
        builderCalls.push({ operation, payload: structuredClone(payload) });
        if (operation === 'list') return resolve({ drills: structuredClone(builderRecords) });
        if (operation !== 'save') return reject(new Error('Unexpected fictional operation: ' + operation));
        const drill = { ...structuredClone(payload), id: payload.id || 'fictional-drill-1', version: payload.expectedVersion + 1, request_id: payload.requestId || builderRecords[0]?.request_id, author_email: profile.email, updated_by: profile.email, created_at: '2026-10-30T18:00:00Z', updated_at: '2026-10-30T18:00:00Z' };
        try { drill.diagram = await validateBuilderDiagram(drill.diagram); } catch (error) { reject(error); return; }
        builderRecords = [drill, ...builderRecords.filter(row => row.id !== drill.id)]; resolve({ drill: structuredClone(drill) });
      });
      window.addEventListener('coach:tactics-request', event => {
        builderTacticsCalls.push(event.detail.operation);
        if (event.detail.operation === 'list') setTimeout(() => event.detail.resolve({ diagrams: [] }), 30);
        else event.detail.reject(new Error('Standalone drill must use its unified save'));
      });
    }, profile);
    const networkErrors = [];
    await context.route('**/*', route => {
      const url = new URL(route.request().url()), asset = assets[url.pathname];
      if (url.origin !== origin || !asset) { networkErrors.push(url.href); return route.abort(); }
      return route.fulfill({ status: 200, contentType: asset.type, body: asset.body });
    });
    const page = await context.newPage(), errors = [];
    const draft = () => page.evaluate(() => CoachTactics.libraryDiagram());
    page.setDefaultTimeout(7000); page.on('pageerror', error => errors.push(error.message));
    const publish = value => page.evaluate(detail => window.dispatchEvent(new CustomEvent('coach:context', { detail })), value);
    const reveal = async selector => { const target = page.locator(selector).first(); if (await target.evaluate(n => !!n.closest('#tactics-phase-popover')) && await page.locator('#tactics-phase-popover').isHidden()) await page.locator('#tactics-phases-toggle').click(); const closed = target.locator('xpath=ancestor::details[not(@open)]'); while (await closed.count()) await closed.first().locator(':scope > summary').click(); };
    const phaseClick = async selector => { await reveal(selector); await page.locator(selector).click(); if (/^#tactics-frame-\d+$/.test(selector)) assert(await page.locator('#tactics-phase-popover').isHidden(), 'Choosing a phase closes the dropdown'); };
    const fill = async (selector, value) => { await reveal(selector); await page.locator(selector).fill(value); await page.locator(selector).dispatchEvent('change'); };
    const addPlayer = async color => { await page.locator(await page.locator('#tactics-new-player').isVisible() ? '#tactics-new-player' : '#tactics-add-player').click(); await page.locator('[data-player-color="' + color + '"]').click(); };
    const save = async () => {
      const previous = await page.evaluate(() => builderCalls.filter(row => row.operation === 'save').length);
      await page.locator('#library-save').click();
      await page.waitForFunction(previous => builderCalls.filter(row => row.operation === 'save').length === previous + 1 && !CoachLibrary.isBusy(), previous);
      assert.equal(await page.evaluate(() => CoachLibrary.isDirty()), false, 'Verified save establishes a clean combined draft');
      assert.doesNotMatch(await page.locator('#tactics-status').textContent(), /Unsaved changes/, 'Canvas shares the saved drill status');
      assert.equal(await page.locator('.library-editor-header #library-status').count(), 1, 'Save feedback stays with the primary action');
      return page.evaluate(() => builderCalls.filter(row => row.operation === 'save').at(-1).payload);
    };
    await page.goto(origin + '/workspace'); await publish(standalone);
    await page.waitForFunction(() => !document.getElementById('library-new').disabled);
    assert.equal(await page.locator('#library-form').isVisible(), false, 'Initial library view does not open a blank editor');
    assert.equal(await page.locator('#library-diagram-editor #tactics-pitch-board').count(), 0);
    await page.locator('#library-new').click();
    await page.locator('#library-diagram-editor #tactics-pitch-board').waitFor();
    assert.equal(await page.locator('#tactics-mode-place').getAttribute('aria-pressed'), 'true', 'A new drill starts in Layout mode');
    assert(await page.locator('body').evaluate(n => n.classList.contains('drill-creator-focus')), 'Opening a drill enters the focused creator');
    assert.equal(await page.locator('#library-list').isVisible(), false, 'Library results are hidden during drill creation');
    assert.equal(await page.locator('#library-new').isVisible(), false, 'The library toolbar is outside the focused creator');
    assert.equal(await page.locator('#library-drill-details').evaluate(n => n.open), false);
    const initialLayout = await page.evaluate(() => ({ fieldTop: document.getElementById('tactics-pitch-board').getBoundingClientRect().top, detailsTop: document.getElementById('library-drill-details').getBoundingClientRect().top }));
    assert(initialLayout.fieldTop < 550, 'New drill opens directly on the builder');
    assert(initialLayout.detailsTop > initialLayout.fieldTop, 'Written details are below the builder');
    assert.equal(await page.locator('#tactics-equipment, #tactics-add-box, #tactics-curve, #tactics-detach-ball').count(), 0, 'Duplicate controls are removed');
    assert(await page.locator('#tactics-add-goal').isVisible(), 'Goal is a direct piece tool');
    assert.equal(await page.locator('#tactics-view-menu').evaluate(n => n.open), false, 'Less frequent view options start closed');
    assert.equal(await page.locator('#tactics-save').isVisible(), false, 'One visible Save drill action');
    assert.equal(await page.locator('.tactics-edit-history #tactics-undo,.tactics-edit-history #tactics-redo').count(), 2, 'Undo and redo stay beside field editing');
    assert.equal(await page.locator('.tactics-sequence-actions #tactics-play,.tactics-sequence-actions #tactics-reset,.tactics-sequence-actions #tactics-add-frame').count(), 3, 'Playback and phase creation share the sequence controls');
    assert(await page.locator('#tactics-phase-popover').isHidden(), 'Phase dropdown starts closed'); assert.equal(await page.locator('#tactics-phase-popover #tactics-reset').count(), 1, 'Reset remains available inside the phase dropdown');
    assert.equal(await page.locator('#tactics-add-frame').count(), 1, 'Exactly one phase creation action in the right-side toolbar');
    assert.equal(await page.locator('.library-editor-header > #library-cancel').count(), 1, 'Back is separate from the save actions');
    const sizeField = async height => {
      await page.setViewportSize({ width: 1614, height });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      return page.evaluate(() => {
        const field = document.getElementById('tactics-pitch-board').getBoundingClientRect();
        const tools = document.querySelector('.tactics-edit-tools').getBoundingClientRect();
        const phases = document.querySelector('.tactics-sequence-actions').getBoundingClientRect();
        const details = document.getElementById('library-drill-details').getBoundingClientRect();
        return { height: field.height, bottom: field.bottom, right: field.right, toolsLeft: tools.left, phasesLeft: phases.left, detailsTop: details.top };
      });
    };
    const shortScreen = await sizeField(723);
    assert(shortScreen.bottom <= 723, 'The complete pitch fits a short laptop viewport');
    assert(shortScreen.height > 480, 'Desktop tools free vertical space for the pitch');
    assert(shortScreen.toolsLeft >= shortScreen.right && shortScreen.phasesLeft >= shortScreen.right, 'Desktop editing and playback sit beside the pitch');
    assert(shortScreen.detailsTop >= shortScreen.bottom, 'Written details never overlap the pitch');
    await page.screenshot({ path: 'outputs/coach-builder-sizing-laptop.png' });
    const tallScreen = await sizeField(1000);
    assert(tallScreen.height > shortScreen.height + 100, 'Height-only window resizing enlarges the pitch instead of retaining its old cap');
    assert(tallScreen.bottom <= 1000, 'The resized pitch remains within the viewport');
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      await page.locator('#library-cancel').click();
      assert.equal(await page.locator('body').evaluate(n => n.classList.contains('drill-creator-focus')), false, 'Back restores the library');
      await page.locator('#library-new').click();
      assert(await page.locator('#tactics-pitch-board').evaluate(n => n.getBoundingClientRect().top < 600), 'New drill shows the field near the top at ' + width + 'px');
      if (width <= 600) {
        assert(await page.getByLabel('Field view', { exact: true }).isHidden());
        await page.locator('#tactics-view-menu > summary').click();
      }
      assert(await page.getByLabel('Field view', { exact: true }).isVisible());
      if (width <= 600) await page.locator('#tactics-view-menu > summary').click();
      assert(await page.locator('#tactics-add-frame').isVisible(), 'Next phase remains available for a blank drill');
      const header = await page.evaluate(() => { const back = document.getElementById('library-cancel').getBoundingClientRect(), save = document.getElementById('library-save').getBoundingClientRect(); return { back:back.x, save:save.x }; });
      assert(header.back < header.save, 'Back is left of Save at ' + width + 'px');
    }
    await fill('#library-title', 'Fictional draft retained by Back');
    const promptCount = await page.evaluate(() => builderPrompts.length);
    await page.evaluate(() => { builderConfirm = false; }); await page.locator('#library-cancel').click();
    assert.equal(await page.evaluate(() => builderPrompts.length), promptCount + 1, 'Back asks before discarding a changed drill');
    assert.equal(await page.locator('#library-title').inputValue(), 'Fictional draft retained by Back');
    assert(await page.locator('body').evaluate(n => n.classList.contains('drill-creator-focus')), 'Declining discard keeps the creator open');
    await page.evaluate(() => { builderConfirm = true; }); await page.locator('#library-cancel').click();
    assert.equal(await page.locator('#library-form').isVisible(), false);
    assert.equal(await page.locator('body').evaluate(n => n.classList.contains('drill-creator-focus')), false, 'Confirmed discard releases fullscreen');
    await page.locator('#library-new').click();
    await fill('#library-title', 'Fictional passing and finish');
    await fill('#library-setup', 'Pass through the gate and finish into the small goal.');
    await fill('#tactics-phase-notes', 'Starting cue before placing pieces.');
    assert.equal(await page.evaluate(() => CoachTactics.libraryDiagram().frames[0].notes), 'Starting cue before placing pieces.', 'Phase notes survive even before pieces are added');
    await fill('#tactics-phase-notes', '');
    await addPlayer('blue'); await addPlayer('gold');
    for (const kind of ['ball', 'goal']) { await reveal('#tactics-add-' + kind); await page.locator('#tactics-add-' + kind).click(); }
    assert.equal(await page.getByLabel('Piece label', { exact: true }).count(), 1);
    assert(await page.getByLabel('Field view', { exact: true }).isVisible(), 'Field choice is visible without opening export settings');
    assert.equal(await page.locator('#tactics-pitch').evaluate(n => !!n.closest('.tactics-compact-details')), false);
    const positionsBeforeView = await page.evaluate(() => CoachTactics.libraryDiagram().frames[0].positions);
    for (const view of ['full', 'half', 'facing-goal', 'away-from-goal', 'blank']) {
      await page.locator('#tactics-pitch').selectOption(view);
      assert.equal(await page.locator('#tactics-pitch-board [data-field-view]').getAttribute('data-field-view'), view);
      assert.deepEqual(await page.evaluate(() => CoachTactics.libraryDiagram().frames[0].positions), positionsBeforeView, 'Changing the field preserves placed pieces');
      if (view.includes('goal')) assert.equal(await page.locator('#tactics-pitch-board [data-field-goal]').getAttribute('data-field-goal'), view === 'facing-goal' ? 'top' : 'bottom');
    }
    await page.locator('#tactics-pitch').selectOption('facing-goal');
    await page.getByRole('button', {name:'Rotate left 15 degrees'}).click();
    assert.equal(await page.locator('#tactics-rotation').inputValue(),'345');
    await page.getByRole('button', {name:'Rotate right 15 degrees'}).click();
    assert.equal(await page.locator('#tactics-rotation').inputValue(),'0');
    await fill('#tactics-rotation', '90');
    const startingLayout=await draft();await reveal('#tactics-paths');await page.locator('#tactics-paths').uncheck();
    await page.locator('#tactics-mode-record').click();
    assert.equal((await draft()).frames.length,2,'Movement prepares a second phase from starting positions');
    assert.deepEqual((await draft()).frames[0],startingLayout.frames[0],'Starting positions are preserved');
    assert.equal(await page.locator('#tactics-paths').isChecked(),true,'Movement restores hidden movement paths');
    await page.locator('#tactics-mode-record').click();assert.equal((await draft()).frames.length,2,'Selecting Movement again does not duplicate the phase');
    assert.equal(await page.locator('#tactics-mode-record').getAttribute('aria-pressed'), 'true', 'Movement mode is ready to record');
    await fill('#tactics-frame-title', 'Finish');
    await fill('#tactics-phase-notes', 'Look up before the final pass.');
    assert.equal(await page.evaluate(() => CoachLibrary.isDirty()), true);
    const first = await save();
    assert.equal(first.title, 'Fictional passing and finish');
    assert.equal(first.setup, 'Pass through the gate and finish into the small goal.');
    assert.equal(first.diagram.schemaVersion, 1);
    assert.equal(first.diagram.pitch, 'facing-goal', 'Field orientation saves with the drill');
    assert.deepEqual(first.diagram.items.map(item => item.kind), ['home', 'away', 'ball', 'goal']);
    assert.equal(first.diagram.frames.length, 2);
    assert.equal(first.diagram.frames[1].notes, 'Look up before the final pass.');
    const goal = first.diagram.items.find(item => item.kind === 'goal');
    assert.equal(first.diagram.frames[0].positions.find(position => position.id === goal.id).rotation, 90);
    assert.equal(await page.locator('#library-form').isVisible(), true, 'Saved editor remains available');
    assert.equal(await page.locator('#tactics-frame-1').getAttribute('aria-pressed'), 'true', 'Save preserves the active phase');
    assert.deepEqual(await page.evaluate(() => builderTacticsCalls), [], 'Standalone editing never saves or loads session diagrams');

    await page.locator('#library-cancel').click();
    await page.locator('#library-list').getByRole('button', { name: 'Edit drill', exact: true }).click();
    await phaseClick('#tactics-frame-1');
    await fill('#tactics-phase-notes', 'Receive on the half turn, then finish.');
    const second = await save();
    assert.equal(second.id, 'fictional-drill-1'); assert.equal(second.expectedVersion, 1);
    assert.equal(second.diagram.frames[1].notes, 'Receive on the half turn, then finish.');
    assert.deepEqual(second.diagram.frames[0], first.diagram.frames[0], 'Editing later notes preserves starting positions');

    // Exercise actual pointer routes, possession and group editing on fictional pieces.
    const home = first.diagram.items.find(i => i.kind === 'home').id, away = first.diagram.items.find(i => i.kind === 'away').id, ball = first.diagram.items.find(i => i.kind === 'ball').id;
    const at = async (id, phase = 1) => (await draft()).frames[phase].positions.find(p => p.id === id);
    const pitchSize = pitch => pitch === 'half' ? [500,650] : ['facing-goal','away-from-goal'].includes(pitch) ? [650,500] : [1000,650];
    const screen = async point => page.locator('#tactics-pitch-board').evaluate((board, {point,size}) => { const p = board.createSVGPoint(); p.x = point.x * size[0]/100; p.y = point.y * size[1]/100; const next = p.matrixTransform(board.querySelector('[data-camera-scene]').getScreenCTM()); return { x: next.x, y: next.y }; }, {point,size:pitchSize((await draft()).pitch)});
    const drag = async (start, points) => { await page.locator('#tactics-pitch-board').scrollIntoViewIfNeeded(); const p = await screen(start); await page.mouse.move(p.x, p.y); await page.mouse.down(); for (const point of points) { const q = await screen(point); await page.mouse.move(q.x, q.y, { steps: 6 }); } await page.mouse.up(); };
    await page.locator('#tactics-mode-place').click();await page.locator('#tactics-item').selectOption(home);
    await drag(await at(home),[{x:20,y:30}]);
    const beforeSmallMoves=await draft();
    await page.locator('#tactics-mode-place').click();await page.locator('#tactics-item').selectOption(ball);
    await drag(await at(ball),[await at(home)]);
    const placedBall=await at(ball),startingBall=await at(ball,0);
    assert.equal(placedBall.attachedTo,home);assert.equal(placedBall.trail,undefined);assert.equal(startingBall.trail,undefined);
    assert(Math.abs(placedBall.x-startingBall.x)<.1&&Math.abs(placedBall.y-startingBall.y)<.1,'Place-mode possession snap applies the same adjustment across phases');
    assert.equal(await page.locator('[data-tactics-path="'+ball+'"]').count(),0,'Placing the ball on a player creates no route');
    const attachedLayout=await draft();await drag(await at(ball),[await at(home)]);
    assert.deepEqual(await draft(),attachedLayout,'Dropping an attached ball back on its carrier preserves the layout');
    await page.locator('#tactics-mode-record').click();const attachedStart=await at(ball);
    await drag(attachedStart,[{x:attachedStart.x+.5,y:attachedStart.y+.5}]);
    assert.deepEqual(await draft(),attachedLayout,'Tiny Record drag on the current carrier creates no accidental pass');
    await page.locator('#tactics-undo').click();assert.deepEqual(await draft(),beforeSmallMoves,'Same-carrier no-op gestures do not consume attachment undo history');
    await page.locator('#tactics-mode-record').click();await page.locator('#tactics-item').selectOption(home);
    const tinyStart=await at(home);await drag(tinyStart,[{x:tinyStart.x+1,y:tinyStart.y+1}]);
    const tinyEnd=await at(home),tinyFirst=await at(home,0);
    assert(Math.abs(tinyEnd.x-tinyStart.x-1)<.3&&Math.abs(tinyEnd.y-tinyStart.y-1)<.3,'Tiny record drag still adjusts the layout');
    assert.equal(tinyEnd.trail,undefined);assert.equal(tinyFirst.trail,undefined);
    assert(Math.abs(tinyEnd.x-tinyFirst.x)<.1&&Math.abs(tinyEnd.y-tinyFirst.y)<.1);
    assert.equal(await page.locator('[data-tactics-path="'+home+'"]').count(),0,'Tiny record drag creates no accidental route');
    await page.locator('#tactics-undo').click();assert.deepEqual(await draft(),beforeSmallMoves);
    await page.locator('#tactics-item').selectOption(home);
    assert.equal(await page.getByLabel('Shirt label', { exact: true }).count(), 1);
    await drag(await at(home), [{ x: 40, y: 25 }, { x: 60, y: 18 }, { x: 78, y: 34 }]);
    const recorded = await at(home); assert(recorded.trail?.length >= 2, 'Curved drag retains intermediate trajectory');
    await page.locator('#tactics-pitch-board').screenshot({path:'outputs/movement-paths-recording.png'});
    assert.equal(await page.locator('[data-tactics-path="' + home + '"]').getAttribute('stroke'), await page.locator('[data-tactics-item="' + home + '"] [data-symbol] path').first().getAttribute('fill'), 'The route uses its player colour');
    assert(await page.locator('[data-route-handle]').count() > 0);
    const beforeHandle = await draft(), handle = await page.locator('[data-route-handle="0"]').boundingBox();
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2); await page.mouse.down(); await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2 + 35, { steps: 5 }); await page.mouse.up();
    assert.notDeepEqual((await at(home)).trail, recorded.trail, 'Dragging route handle bends existing movement');
    await page.locator('#tactics-undo').click(); assert.deepEqual(await draft(), beforeHandle, 'Handle edit is a single undo');
    await page.locator('#tactics-mode-place').click(); const beforePlace = await draft();
    await drag(await at(home), [{ x: recorded.x - 8, y: recorded.y + 8 }]);
    const placed = await draft(); for (let phase = 0; phase < 2; phase++) { const before = beforePlace.frames[phase].positions.find(p => p.id === home), after = placed.frames[phase].positions.find(p => p.id === home); assert(Math.abs(after.x - before.x + 8) < .3); assert(Math.abs(after.y - before.y - 8) < .3); }
    assert.equal(placed.frames[1].positions.find(p => p.id === home).trail.length, recorded.trail.length, 'Placement shifts the layout without recording a new route');
    await page.locator('#tactics-undo').click(); assert.deepEqual(await draft(), beforePlace);
    await page.locator('#tactics-mode-record').click();
    await page.locator('#tactics-item').selectOption(away); await drag(await at(away), [{ x: 25, y: 65 }]);
    assert.equal(await page.locator('[data-tactics-path="' + away + '"]').getAttribute('stroke'), await page.locator('[data-tactics-item="' + away + '"] [data-symbol] path').first().getAttribute('fill'), 'The route uses its player colour');
    await page.locator('#tactics-item').selectOption(home);
    const beforeNudge = await draft();
    await page.locator('[data-tactics-item="' + away + '"]').press('ArrowRight');
    assert.deepEqual(await at(home),beforeNudge.frames[1].positions.find(p=>p.id===home),'Nudging a keyboard-focused player leaves the previously selected player in place');
    assert.notDeepEqual(await at(away),beforeNudge.frames[1].positions.find(p=>p.id===away));
    await page.locator('#tactics-undo').click();
    await page.locator('#tactics-item').selectOption(home);
    await page.locator('[data-tactics-item="' + away + '"]').press('Delete');
    assert.deepEqual((await draft()).items.map(i=>i.id),beforeNudge.items.map(i=>i.id).filter(id=>id!==away),'Delete removes only the focused player');
    await page.locator('#tactics-undo').click();
    assert.deepEqual(await draft(),beforeNudge);
    await page.locator('#tactics-item').selectOption(home);
    await page.locator('[data-tactics-item="' + away + '"]').click({ modifiers: ['Shift'] });
    assert.match(await page.locator('#tactics-selection-count').textContent(), /2 selected/);
    await page.locator('#tactics-item').selectOption(home);
    await reveal('#tactics-multiselect'); await page.locator('#tactics-multiselect').check();
    await page.locator('[data-tactics-item="' + away + '"]').click();
    await page.locator('#tactics-multiselect').uncheck();
    assert.match(await page.locator('#tactics-selection-count').textContent(), /2 selected/, 'Group selection also works without a Shift key');
    const beforeGroupNudge = await draft();
    await page.locator('[data-tactics-item="' + home + '"]').press('ArrowRight');
    for (const id of [home,away]) assert.notDeepEqual(await at(id),beforeGroupNudge.frames[1].positions.find(p=>p.id===id),'Explicit multi-selection still nudges both players');
    await page.locator('#tactics-undo').click();
    const beforeCopy = await draft(); await page.locator('#tactics-duplicate-item').click(); assert.equal((await draft()).items.length, beforeCopy.items.length + 2);
    await page.locator('#tactics-undo').click(); assert.deepEqual(await draft(), beforeCopy);
    await page.locator('#tactics-item').selectOption(ball); await drag(await at(ball), [await at(home)]);
    assert.equal((await at(ball)).attachedTo, home, 'Drop ball on player attaches possession');
    assert.equal(await page.locator('[data-possession="' + home + '"]').count(), 1);
    await drag(await at(ball), [{ x: 30, y: 85 }]); assert.equal((await at(ball)).attachedTo, undefined, 'Drag ball away releases possession');
    assert.equal(await page.locator('[data-tactics-path="' + ball + '"]').getAttribute('stroke'), '#303b42');
    const diagramBeforeView = await draft(), view = () => page.locator('#tactics-pitch-board').evaluate(n => { const v = n.viewBox.baseVal; return { x:v.x,y:v.y,width:v.width,height:v.height }; });
    const fittedView = await view();
    assert(await page.locator('#tactics-zoom-out').isDisabled()); assert.equal(await page.locator('#tactics-zoom-fit').isVisible(), false);
    assert.equal(await page.locator('.tactics-pan-controls').isVisible(), false, 'No dead arrow controls when the whole field is visible');
    assert.equal(await page.locator('#tactics-zoom-value').textContent(), '100%');
    await page.locator('#tactics-zoom-in').click(); const zoomed = await view(); assert(zoomed.width < fittedView.width);
    assert(await page.locator('.tactics-pan-controls').isVisible()); assert.equal(await page.locator('#tactics-zoom-value').textContent(), '125%');
    await page.locator('#tactics-pan-left').click(); assert((await view()).x < zoomed.x, 'Pan actually moves the visible field');
    for (let step = 0; step < 5; step++) await page.locator('#tactics-zoom-in').click();
    assert(await page.locator('#tactics-zoom-in').isDisabled()); assert.equal(await page.locator('#tactics-zoom-value').textContent(), '250%');
    for (const direction of ['left','up','right','down']) {
      const control = page.locator('#tactics-pan-' + direction); for (let step = 0; step < 20 && await control.isEnabled(); step++) await control.click();
      assert(await control.isDisabled(), direction + ' disables at the field edge'); const bounds = await view();
      assert(bounds.x >= fittedView.x-.001 && bounds.y >= fittedView.y-.001 && bounds.x + bounds.width <= fittedView.x+fittedView.width+.001 && bounds.y + bounds.height <= fittedView.y+fittedView.height+.001, 'Panning stays inside the complete field view');
    }
    await page.locator('#tactics-zoom-out').click(); const wider = await view();
    assert(wider.x >= fittedView.x-.001 && wider.y >= fittedView.y-.001 && wider.x + wider.width <= fittedView.x+fittedView.width+.001 && wider.y + wider.height <= fittedView.y+fittedView.height+.001, 'Zooming out reclamps a panned viewport');
    await page.locator('#tactics-zoom-fit').click(); assert.deepEqual(await view(), fittedView);
    assert(await page.locator('#tactics-zoom-out').isDisabled()); assert.equal(await page.locator('.tactics-pan-controls').isVisible(), false);
    assert.deepEqual(await draft(), diagramBeforeView, 'View controls never edit a drill or its recorded movement');
    // Body shape and cover shadows remain independent of recorded movement.
    await page.locator('#tactics-purpose').selectOption('team-pattern');
    await page.locator('#tactics-item').selectOption(home);
    const movementOnly = content => content.frames.map(frame => frame.positions.map(({ facing, shadow, ...position }) => position));
    const movementBeforeTurning = movementOnly(await draft());
    await reveal('#tactics-body-direction'); await page.locator('#tactics-body-direction').check();
    await reveal('#tactics-player-color'); await page.locator('#tactics-player-color').selectOption('red');
    assert.deepEqual(await page.evaluate(home => { const content=CoachTactics.libraryDiagram(),preview=CoachTactics.previewAt(content,content.frames[0].duration).image; return [document.querySelector('[data-tactics-item="'+home+'"] [data-facing] > path:first-child').getAttribute('fill'),preview.querySelector('[data-preview-piece="'+home+'"] [data-facing] > path:first-child').getAttribute('fill')]; },home),['#b64d49','#b64d49'],'Body direction preserves explicit red player colour on the field and in previews');
    const turnTo=async angle=>{await page.locator('#tactics-pitch-board').scrollIntoViewIfNeeded();const h=await page.locator('[data-facing-handle][role="slider"]').boundingBox(),[width,height]=pitchSize((await draft()).pitch),p=await page.locator('[data-tactics-item="'+home+'"]').evaluate((el,size)=>{const m=el.transform.baseVal.getItem(0).matrix;return {x:m.e*100/size[0],y:m.f*100/size[1]};},[width,height]);const a=angle*Math.PI/180,q=await screen({x:p.x+Math.sin(a)*8000/width,y:p.y-Math.cos(a)*8000/height});await page.mouse.move(h.x+h.width/2,h.y+h.height/2);await page.mouse.down();await page.mouse.move(q.x,q.y,{steps:5});await page.mouse.up();};
    for (const angle of [0,90,180,270]) { await turnTo(angle); assert.equal((await at(home)).facing, angle); }
    const beforeTurn = await draft();
    await turnTo(90);
    await page.locator('#tactics-undo').click(); assert.deepEqual(await draft(), beforeTurn, 'Turning is one undo action');
    await page.locator('#tactics-redo').click(); assert.equal((await at(home)).facing,90);
    const turnHandle = page.locator('[data-facing-handle][role="slider"]');
    await turnHandle.focus(); await page.keyboard.press('ArrowRight'); assert.equal((await at(home)).facing,105,'On-field keyboard turns the player');
    await page.locator('#tactics-pitch-board').scrollIntoViewIfNeeded();
    const turnBox = await turnHandle.boundingBox(), turnCenter = await screen(await at(home));
    await page.mouse.move(turnBox.x+turnBox.width/2,turnBox.y+turnBox.height/2);await page.mouse.down();
    await page.mouse.move(turnCenter.x,turnCenter.y-65,{steps:6});await page.mouse.up();
    assert.equal((await at(home)).facing,0,'Dragging the body handle upward turns toward the top');
    await turnTo(10);
    await page.locator('#tactics-cover-shadow').check();
    for(let i=0;i<10;i++)await page.locator('[data-overlay-handle=shadow][role=slider]').press('ArrowUp');
    assert.deepEqual((await at(home)).shadow,{length:35,width:20});
    assert.equal(await page.locator('#tactics-pitch-board [data-cover-shadow="'+home+'"]').count(),1);
    await phaseClick('#tactics-frame-0');
    assert.equal((await at(home,0)).facing,undefined,'Later phase body settings do not change the starting phase');
    await page.locator('#tactics-body-direction').check();await turnTo(350);
    await page.locator('#tactics-cover-shadow').check();for(let i=0;i<10;i++)await page.locator('[data-overlay-handle=shadow][role=slider]').press('ArrowUp');
    assert.equal((await at(home)).facing,10);
    await phaseClick('#tactics-frame-1');
    assert.deepEqual(movementOnly(await draft()),movementBeforeTurning,'Turning and shadow controls preserve every coordinate and recorded trail');
    const previewBefore = await draft();
    const midpoint = await page.evaluate(home => {
      const content=CoachTactics.libraryDiagram(),result=CoachTactics.previewAt(content,content.frames[0].duration/2),image=result.image;
      return {facing:Number(image.querySelector('[data-preview-piece="'+home+'"] [data-facing]').getAttribute('data-facing')),shadows:image.querySelectorAll('[data-cover-shadow="'+home+'"]').length};
    },home);
    assert(Math.min(midpoint.facing,360-midpoint.facing)<.001,'350 to 10 degrees follows the shortest turn through zero');
    assert.equal(midpoint.shadows,1,'Playback previews include cover shadows');assert.deepEqual(await draft(),previewBefore,'Preview leaves editor data unchanged');
    const ballPreviews = await page.evaluate(() => {
      const content = {schemaVersion:1,pitch:'blank',items:[{id:'p',kind:'home',label:'1'},{id:'b',kind:'ball',label:''}],frames:[{id:'a',title:'Start',duration:2,positions:[{id:'p',x:20,y:20,facing:0},{id:'b',x:22,y:22,attachedTo:'p'}]},{id:'z',title:'Pass',duration:2,positions:[{id:'p',x:20,y:20,facing:90},{id:'b',x:80,y:22}]}]};
      const transform=seconds=>CoachTactics.previewAt(content,seconds).image.querySelector('[data-preview-piece="b"]').getAttribute('transform');
      const released=transform(1);content.frames[1].positions[1].trail=[{x:40,y:60},{x:65,y:60}];
      const releasedCurve=transform(1);delete content.frames[0].positions[1].attachedTo;
      const freeCurve=transform(1);content.frames[0].positions[1].attachedTo='p';
      content.frames[1].positions=[{id:'p',x:60,y:40},{id:'b',x:62,y:42,attachedTo:'p'}];
      return {released,releasedCurve,freeCurve,attachedStart:transform(0),attachedMidpoint:transform(1),attachedEnd:transform(2)};
    });
    assert.match(ballPreviews.released,/translate\(510 143\)/,'Released ball starts its pass at the closer two-unit carrier offset');
    assert.equal(ballPreviews.releasedCurve,ballPreviews.freeCurve,'Releasing possession retains the free curved pass');
    assert.notEqual(ballPreviews.releasedCurve,ballPreviews.released,'Recorded curve is not flattened on release');
    assert.match(ballPreviews.attachedStart,/translate\(220 143\)/);assert.match(ballPreviews.attachedMidpoint,/translate\(420 208\)/);assert.match(ballPreviews.attachedEnd,/translate\(620 273\)/,'Attached playback keeps the two-unit offset throughout movement');
    for(const selector of ['#tactics-body-direction','#tactics-cover-shadow']){
      await page.locator('#tactics-item').selectOption(home);
      const before=await draft();await reveal(selector);await page.locator(selector).click();
      const after=await draft();
      assert.equal(after.items.length,before.items.length,'Body and shadow edit the selected player without creating pieces');
      assert.notDeepEqual(after.frames,before.frames,'Selected player settings change this phase');
      await page.locator('#tactics-undo').click();assert.deepEqual(await draft(),before,'Player settings are one undo');
    }
    // Give the player a third, unconfigured step alongside two hand-tuned poses.
    await phaseClick('#tactics-frame-0');
    await page.locator('[data-overlay-handle=shadow][role=slider]').press('ArrowRight');
    await phaseClick('#tactics-frame-1');
    await page.locator('#tactics-add-frame').click();
    await page.locator('#tactics-body-direction').uncheck();
    await page.locator('#tactics-cover-shadow').uncheck();
    await phaseClick('#tactics-frame-1');
    const allSteps = page.getByRole('combobox', {name:'All steps',exact:true});
    const thisStep = page.getByRole('combobox', {name:'This step',exact:true});
    const chooseSteps = page.locator('#tactics-addons-choose-steps');
    const stepDialog = page.locator('#tactics-addons-step-dialog');
    const stepAction = stepDialog.locator('#tactics-addons-step-action');
    const applySteps = stepDialog.locator('#tactics-addons-apply');
    const stepChoice = frame => stepDialog.locator('input[data-addon-step="'+frame.id+'"]');
    async function editChosenSteps(action, frames) {
      await chooseSteps.click();
      for (const frame of frames) await stepChoice(frame).check();
      await stepAction.selectOption(action);
      await applySteps.click();
      assert(await stepDialog.isHidden());
    }
    assert(await thisStep.isHidden(), 'A single player has direct controls for the current step');
    await page.locator('#tactics-vision').check();
    await addPlayer('green');
    const otherPlayer = await page.locator('#tactics-item').inputValue();
    await allSteps.selectOption('both');
    await page.locator('#tactics-item').selectOption(away);
    await allSteps.selectOption('both');
    await page.locator('#tactics-body-direction').uncheck();
    await page.locator('#tactics-cover-shadow').uncheck();
    await page.locator('#tactics-item').selectOption(home);
    const beforeAll = await draft(), sourcePose = await at(home,1);
    assert.notEqual((await at(home,0)).facing, sourcePose.facing);
    assert.notDeepEqual((await at(home,0)).shadow, sourcePose.shadow);
    const extendSelection = id => page.locator('[data-tactics-item="'+id+'"]').press('Shift+Enter');
    await extendSelection(away);
    await extendSelection(ball);
    assert(await allSteps.isVisible(), 'A mixed group can edit its players with equipment selected last');
    for (const selector of ['#tactics-body-direction','#tactics-cover-shadow','#tactics-vision']) {
      assert(await page.locator(selector).isHidden(), 'Single-player step controls are hidden for a group');
    }
    for (const control of [thisStep, chooseSteps, allSteps]) {
      const chosenFrames = [beforeAll.frames[0], beforeAll.frames[2]];
      const applyAction = action => control === chooseSteps ? editChosenSteps(action, chosenFrames) : control.selectOption(action);
      for (const action of ['body','shadow','both','remove-body','remove-shadow','remove-both']) {
        const expected = structuredClone(beforeAll);
        const remove = action.startsWith('remove-'), setting = action.replace('remove-', '');
        const frames = control === chooseSteps ? [expected.frames[0], expected.frames[2]]
          : control === thisStep ? [expected.frames[1]] : expected.frames;
        for (const frame of frames) {
          for (const pose of frame.positions.filter(p => p.id === home || p.id === away)) {
            if (setting !== 'shadow') {
              if (remove) delete pose.facing;
              else pose.facing ??= pose.id === home ? sourcePose.facing : 0;
            }
            if (setting !== 'body') {
              if (remove) delete pose.shadow;
              else pose.shadow ??= pose.id === home ? structuredClone(sourcePose.shadow) : {length:25,width:20};
            }
          }
        }
        await applyAction(action);
        assert.deepEqual(await draft(), expected, action+' affects only the selected players and steps');
        await applyAction(action);
        await page.locator('#tactics-undo').click();
        assert.deepEqual(await draft(), beforeAll, 'A repeated group action adds no undo step');
        await page.locator('#tactics-redo').click();
        assert.deepEqual(await draft(), expected, 'One redo reapplies the entire group action');
        await page.locator('#tactics-undo').click();
      }
    }
    await page.locator('#tactics-item').selectOption(home);
    for (const option of ['remove-body','remove-shadow','remove-both']) {
      const expected = structuredClone(beforeAll);
      for (const frame of expected.frames) {
        const pose = frame.positions.find(p => p.id === home);
        if (option !== 'remove-shadow') delete pose.facing;
        if (option !== 'remove-body') delete pose.shadow;
      }
      await allSteps.selectOption(option);
      assert.deepEqual(await draft(), expected, option + ' preserves every other player, visual aid and recorded movement');
      await allSteps.selectOption(option);
      await page.locator('#tactics-undo').click();
      assert.deepEqual(await draft(), beforeAll, 'One undo restores the original custom settings and leaves missing ones absent');
      await page.locator('#tactics-redo').click();
      assert.deepEqual(await draft(), expected);
      await page.locator('#tactics-undo').click();
    }
    for (const option of ['body','shadow','both']) {
      const expected = structuredClone(beforeAll);
      const missing = expected.frames[2].positions.find(p => p.id === home);
      if (option !== 'shadow') missing.facing = sourcePose.facing;
      if (option !== 'body') missing.shadow = structuredClone(sourcePose.shadow);
      await allSteps.selectOption(option);
      assert.deepEqual(await draft(),expected,'Only missing '+option+' settings change for the selected player');
      if (option === 'both') {
        await phaseClick('#tactics-frame-2');
        await page.locator('[data-overlay-handle=shadow][role=slider]').press('ArrowRight');
        assert.equal((await at(home,2)).shadow.width,sourcePose.shadow.width + 1);
        assert.deepEqual((await at(home,1)).shadow,sourcePose.shadow,'Bulk-enabled shadows can still be sized independently');
        await page.locator('#tactics-undo').click();
        await phaseClick('#tactics-frame-1');
      }
      if (await allSteps.locator('option[value="'+option+'"]').isEnabled() && await allSteps.isEnabled()) {
        await allSteps.selectOption(option);
      }
      await page.locator('#tactics-undo').click();
      assert.deepEqual(await draft(),beforeAll,'One undo restores the whole drill after '+option);
    }
    await page.locator('#tactics-redo').click();
    await phaseClick('#tactics-frame-2');
    await page.locator('#tactics-add-frame').click();
    const copiedPose = await at(home,3);
    assert.equal(copiedPose.facing,sourcePose.facing);
    assert.deepEqual(copiedPose.shadow,sourcePose.shadow,'A new step inherits the whole-drill add-ons');
    await phaseClick('#tactics-frame-1');
    const bodySaved=await save();
    assert.equal(bodySaved.diagram.purpose,'team-pattern');assert.deepEqual(validateDiagram(bodySaved.diagram),bodySaved.diagram);
    assert.notEqual(JSON.stringify(bodySaved.diagram),JSON.stringify(await page.evaluate(()=>builderRecords[0].diagram)),'Fixture verifies a real server-normalized property order');
    for (const selector of ['#library-drill-details', '#tactics-phase-options', '#tactics-playback-options']) { const details = page.locator(selector); if (await details.evaluate(n => n.open)) await details.locator(':scope > summary').click(); }
    fs.mkdirSync('outputs', { recursive: true });
    const addOns = page.getByRole('group', {name:'Player add-ons',exact:true});
    assert(await addOns.getByRole('checkbox', {name:'Body shape',exact:true}).isChecked());
    assert(await addOns.getByRole('checkbox', {name:'Cover shadow',exact:true}).isChecked());
    assert(await addOns.getByRole('checkbox', {name:'Field of view',exact:true}).isVisible());
    await page.evaluate(() => { window.scrollTo(0,0); document.getElementById('library-form').scrollTop=0; });
    await page.screenshot({ path: 'outputs/coach-player-tools-desktop.png', fullPage: true });
    await page.evaluate(() => window.scrollTo(0,0));
    await page.locator('#library-form').screenshot({ path: 'outputs/coach-builder-simplified-desktop.png' });
    await page.setViewportSize({ width: 390, height: 844 });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await reveal('#tactics-phase-notes'); await page.locator('#tactics-phase-notes').scrollIntoViewIfNeeded();
    const pinned = await page.locator('.library-editor-header').evaluate(el => { const r = el.getBoundingClientRect(), save = document.getElementById('library-save').getBoundingClientRect(); return {top:r.top,saveBottom:save.bottom,sticky:getComputedStyle(el).position}; });
    assert.equal(pinned.sticky, 'sticky'); assert(pinned.top >= 0 && pinned.saveBottom < 844, 'Save stays available while editing notes on mobile');
    await page.locator('#library-form').screenshot({ path: 'outputs/coach-builder-simplified-mobile.png' });
    await page.setViewportSize({ width: 1280, height: 1050 });

    const session = { id: 'rec00000000000001', status: 'Scheduled', players: [] };
    await chooseSteps.click();
    await stepChoice(bodySaved.diagram.frames[0]).check();
    await stepAction.selectOption('remove-both');
    await publish({ ...standalone, tab: 'plan', session, selected: session.id, sessions: [session], planReady: true });
    assert(await stepDialog.isHidden(), 'Leaving a drill dismisses its pending player edit');
    assert.equal(await page.locator('body').evaluate(n => n.classList.contains('drill-creator-focus')), false, 'Leaving the library releases fullscreen');
    assert.equal(await page.locator('#library-diagram-editor #tactics-pitch-board').count(), 0, 'Leaving library releases its editor');
    assert.equal(await page.locator('#tactics-disclosure #tactics-pitch-board').count(), 1, 'Session editor returns to its own mount');
    await publish(standalone);
    await page.locator('#library-list').getByRole('button', { name: 'Edit team pattern', exact: true }).click();
    await phaseClick('#tactics-frame-1');
    assert.equal(await page.locator('#tactics-phase-notes').inputValue(), second.diagram.frames[1].notes);
    assert.deepEqual(await page.evaluate(() => CoachTactics.libraryDiagram()), await page.evaluate(() => builderRecords[0].diagram));
    assert.equal(await page.evaluate(() => CoachLibrary.isDirty()), false);
    assert.equal(await page.locator('#tactics-pitch').inputValue(), 'facing-goal', 'Reopened drill restores the field orientation');
    assert.equal(await page.locator('#tactics-purpose').inputValue(),'team-pattern','Reopening preserves the activity purpose');
    assert.deepEqual(await draft(),bodySaved.diagram,'Body direction and cover shadows survive saving and reopening');
    await page.locator('#tactics-item').selectOption(home);
    for (const dismiss of ['Escape', 'Cancel']) {
      await chooseSteps.click();
      assert(await stepDialog.isVisible(), 'One selected player can choose steps');
      assert.equal(await stepDialog.locator('input:checked').count(),0,'Each edit starts without selected steps');
      assert.equal(await stepAction.inputValue(),'');
      assert(await applySteps.isDisabled());
      await stepChoice(bodySaved.diagram.frames[0]).check();
      assert(await applySteps.isDisabled(),'The coach must choose an action');
      await stepAction.selectOption('remove-both');
      await stepChoice(bodySaved.diagram.frames[0]).uncheck();
      assert(await applySteps.isDisabled(),'The coach must choose at least one step');
      await stepChoice(bodySaved.diagram.frames[2]).check();
      assert(await applySteps.isEnabled());
      if (dismiss === 'Escape') await page.keyboard.press('Escape');
      else await stepDialog.getByRole('button',{name:'Cancel'}).click();
      assert(await stepDialog.isHidden());
      assert(await chooseSteps.evaluate(el => document.activeElement === el));
      assert.deepEqual(await draft(),bodySaved.diagram);
      assert.equal(await page.evaluate(() => CoachLibrary.isDirty()),false);
      assert(await page.locator('#tactics-undo').isDisabled(),'Closing the chooser without applying creates no undo step');
    }
    await page.locator('#tactics-show-players').click();
    const editorSetup = page.locator('.presentation-setup');
    await editorSetup.locator('summary').click();
    assert.equal(await editorSetup.locator('div').innerText(),await page.locator('#library-setup').inputValue());
    await editorSetup.locator('summary').click();
    await page.locator('#presentation-next').click();
    const pitchView = page.locator('#tactics-presentation .presentation-stage');
    assert.equal(await pitchView.locator('[data-preview-piece="'+home+'"] [data-facing]').getAttribute('data-facing'),'10');
    assert.equal(await pitchView.locator('[data-cover-shadow="'+home+'"]').count(),1);
    await page.locator('#presentation-step-picker').selectOption('3');
    assert.equal(await pitchView.locator('[data-preview-piece="'+home+'"] [data-facing]').getAttribute('data-facing'),String(sourcePose.facing));
    assert.equal(await pitchView.locator('[data-cover-shadow="'+home+'"]').count(),1,'The copied step shows both saved add-ons in player view');
    await page.locator('#presentation-done').click();
    await page.locator('#tactics-item').selectOption(home);
    const nextPlayer = page.locator('[data-tactics-item="'+away+'"]');
    await nextPlayer.focus();
    const beforeResize = await nextPlayer.elementHandle();
    await page.setViewportSize({width:1270,height:1040});
    await page.waitForFunction(original => !original.isConnected,beforeResize);
    assert(await nextPlayer.evaluate(el => document.activeElement === el),'The focused player keeps keyboard focus through a pitch redraw');
    await page.keyboard.press('Shift+Enter');
    assert(await addOns.getByText('2 players selected',{exact:true}).isVisible(), 'The two players are selected for removal before saving');
    await allSteps.selectOption('remove-both');
    await page.locator('#tactics-add-frame').click();
    const cleared = await save();
    for (const frame of cleared.diagram.frames) {
      for (const id of [home,away]) {
        const pose = frame.positions.find(p => p.id === id);
        assert(!Object.hasOwn(pose,'facing') && !Object.hasOwn(pose,'shadow'), 'Player '+id+' on '+frame.label+' saved with unexpected add-ons: '+JSON.stringify(pose));
      }
    }
    await page.locator('#library-cancel').click();
    await page.locator('#library-list').getByRole('button',{name:'Edit team pattern',exact:true}).click();
    assert.deepEqual(await draft(), cleared.diagram);
    await page.locator('#tactics-show-players').click();
    await page.locator('#presentation-step-picker').selectOption('2');
    for (const id of [home,away]) {
      assert.equal(await pitchView.locator('[data-preview-piece="'+id+'"] [data-body-direction], [data-cover-shadow="'+id+'"]').count(),0);
    }
    assert.equal(await pitchView.locator('[data-cover-shadow="'+otherPlayer+'"]').count(),1,'The unselected player retains their shadow in player view');
    await page.locator('#presentation-done').click();
    await page.locator('#tactics-item').selectOption(home);
    await extendSelection(away);
    await phaseClick('#tactics-frame-2');
    await thisStep.selectOption('both');
    const enabledStep = await save();
    const expectedStep = structuredClone(cleared.diagram);
    for (const pose of expectedStep.frames[2].positions.filter(p => p.id === home || p.id === away)) {
      pose.facing = 0;
      pose.shadow = {length:25,width:20};
    }
    assert.deepEqual(enabledStep.diagram, expectedStep, 'Changing steps before applying uses the newly selected step');
    await page.locator('#library-cancel').click();
    await page.locator('#library-list').getByRole('button',{name:'Edit team pattern',exact:true}).click();
    assert.deepEqual(await draft(), expectedStep, 'Current-step group settings survive saving and reopening');
    await page.locator('#tactics-item').selectOption(home);
    await extendSelection(away);
    await editChosenSteps('shadow',[expectedStep.frames[0],expectedStep.frames[3]]);
    const expectedSubset = structuredClone(expectedStep);
    for (const index of [0,3]) {
      for (const pose of expectedSubset.frames[index].positions.filter(p => p.id === home || p.id === away)) pose.shadow = {length:25,width:20};
    }
    assert.deepEqual((await save()).diagram,expectedSubset);
    await page.locator('#library-cancel').click();
    await page.locator('#library-list').getByRole('button',{name:'Edit team pattern',exact:true}).click();
    assert.deepEqual(await draft(),expectedSubset, 'Add-ons for nonconsecutive steps survive saving and reopening');
    await page.locator('#tactics-show-players').click();
    for (const step of [0, 1, 2, 3]) {
      await page.locator('#presentation-step-picker').selectOption(String(step));
      for (const id of [home,away]) {
        assert.equal(await pitchView.locator('[data-preview-piece="'+id+'"] [data-body-direction]').count(),step === 2 ? 1 : 0);
        assert.equal(await pitchView.locator('[data-cover-shadow="'+id+'"]').count(),step === 1 ? 0 : 1);
      }
    }
    await page.locator('#presentation-done').click();
    // Choosing a saved drill must wait for the selected session and never write a session automatically.
    await publish({ ...standalone, sessions: [session, { ...session, id: 'cancelled-session', status: 'Cancelled' }] });
    await page.evaluate(({ profile, session }) => {
      window.builderInsertions = [];
      window.addEventListener('coach:open-session', event => {
        window.dispatchEvent(new CustomEvent('coach:context', { detail: { profile, session, selected: session.id, sessions: [session], tab: 'plan', busy: false, planReady: false } }));
        event.detail.resolve(true);
        setTimeout(() => window.dispatchEvent(new CustomEvent('coach:context', { detail: { profile, session, selected: session.id, sessions: [session], tab: 'plan', busy: false, planReady: true } })), 10);
      });
      window.addEventListener('coach:insert-plan', event => {
        const value = event.detail;
        value.inserted = true; builderInsertions.push({ title: value.title, text: value.text, diagram: value.diagram });
      });
    }, { profile, session });
    await page.locator('#library-cancel').click();
    await page.locator('#library-list [data-use-session]').click();
    assert.equal(await page.locator('#library-session-grid [data-session-group]').count(), 1, 'Cancelled session is excluded');
    await page.locator('#library-session-grid [data-session-group]').click();
    assert.equal(await page.locator('[data-session-id="cancelled-session"]').count(), 0);
    await page.locator('[data-session-id="' + session.id + '"]').click();
    await page.waitForFunction(() => builderInsertions.length === 1);
    assert.equal(await page.evaluate(() => builderInsertions[0].title), first.title);
    assert.match(await page.evaluate(() => builderInsertions[0].text), /Pass through the gate/);
    assert.deepEqual(await page.evaluate(() => builderInsertions[0].diagram), await page.evaluate(() => builderRecords[0].diagram));
    assert.equal(await page.locator('#tactics-disclosure').evaluate(el => el.open), false, 'Adding a drill needs no separate tactics drawer');
    assert((await page.evaluate(() => builderTacticsCalls)).every(operation => operation === 'list'), 'Add to session makes no automatic writes');
    assert.deepEqual(errors, []); assert.deepEqual(networkErrors, []);
    await context.close();
    console.log('Drill workspace: unified saves, editable routes, place/record modes, mouse/touch group selection, duplication, possession, rotation, zoom, session insertion and draft safety passed. Fictional data only.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });

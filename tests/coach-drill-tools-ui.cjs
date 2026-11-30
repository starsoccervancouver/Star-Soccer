/* Focused creator tools. Only fictional records and intercepted local assets are used. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright');

(async () => {
  const origin = 'https://drill-tools.example.test';
  const profile = { email: 'tools@example.test', name: 'Fictional Tools Coach', role: 'owner', sessionVersion: 1 };
  const fixture = { profile, tab: 'library', session: null, selected: '', sessions: [], notes: [], busy: false, planReady: false };
  const assets = {};
  const styles = ['workspace', 'workspace-session', 'workspace-tactics', 'workspace-library'];
  for (const name of styles) assets['/' + name + '.css'] = { type: 'text/css', body: fs.readFileSync('private-attendance/web/' + name + '.css', 'utf8') };
  for (const name of ['workspace-tactics', 'workspace-library']) assets['/' + name + '.js'] = { type: 'text/javascript', body: fs.readFileSync('private-attendance/web/' + name + '.js', 'utf8') };
  for (const [name, file] of [['manrope', 'manrope-normal-latin'], ['instrument-serif', 'instrument-serif-italic-latin']]) assets['/workspace/assets/' + name + '.woff2'] = { type: 'font/woff2', body: fs.readFileSync('fonts/' + file + '.woff2') };
  assets['/workspace'] = { type: 'text/html', body: '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' + styles.map(name => '<link rel="stylesheet" href="/' + name + '.css">').join('') + '<script defer src="/workspace-tactics.js"></script><script defer src="/workspace-library.js"></script></head><body><main><section><details id="tactics-disclosure"><summary>Tactics</summary><section id="tactics-board-tools"></section></details><section id="coach-drill-library"></section></section><section id="standalone-drill-library"></section></main></body></html>' };
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, hasTouch: true });
    await context.addInitScript(profile => {
      window.CoachClub = { name: 'Fictional Club', timeZone: 'America/Vancouver' };
      window.confirm = () => true;
      window.toolCalls = []; window.toolRecords = [];
      window.addEventListener('coach:library-request', event => {
        const { operation, payload, resolve, reject } = event.detail;
        toolCalls.push({ operation, payload: structuredClone(payload) });
        if (operation === 'list') return resolve({ drills: structuredClone(toolRecords) });
        if (operation !== 'save') return reject(new Error('Unexpected fictional operation: ' + operation));
        const drill = { ...structuredClone(payload), id: payload.id || 'fictional-tool-drill', version: payload.expectedVersion + 1, request_id: payload.requestId || toolRecords[0]?.request_id, author_email: profile.email, updated_by: profile.email, created_at: '2026-10-30T18:00:00Z', updated_at: '2026-10-30T18:00:00Z' };
        toolRecords = [drill]; resolve({ drill: structuredClone(drill) });
      });
      window.addEventListener('coach:tactics-request', event => event.detail.reject(new Error('Standalone tools must use the combined drill save')));
    }, profile);
    const networkErrors = [], errors = [];
    await context.route('**/*', route => {
      const url = new URL(route.request().url()), asset = assets[url.pathname];
      if (url.origin !== origin || !asset) { networkErrors.push(url.href); return route.abort(); }
      return route.fulfill({ status: 200, contentType: asset.type, body: asset.body });
    });
    const page = await context.newPage(); page.setDefaultTimeout(7000);
    page.on('pageerror', error => errors.push(error.message));
    const draft = () => page.evaluate(() => CoachTactics.libraryDiagram());
    const reveal = async selector => { const closed = page.locator(selector).locator('xpath=ancestor::details[not(@open)]'); while (await closed.count()) await closed.first().locator(':scope > summary').click(); };
    const screen = point => page.locator('#tactics-pitch-board').evaluate((board, point) => { const p = board.createSVGPoint(); p.x = point.x * 10; p.y = point.y * 6.5; const s = p.matrixTransform((board.querySelector('[data-camera-scene]') || board).getScreenCTM()); return { x: s.x, y: s.y }; }, point);
    const drag = async (from, to) => {
      await page.locator('#tactics-pitch-board').scrollIntoViewIfNeeded();
      const a = await screen(from), b = await screen(to);
      await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 8 }); await page.mouse.up();
    };
    const draw = async (from, to) => {
      if (await page.locator('#tactics-draw-arrow').getAttribute('aria-pressed') !== 'true') await page.locator('#tactics-draw-arrow').click();
      await drag(from, to);
      if (await page.locator('#tactics-draw-arrow').getAttribute('aria-pressed') === 'true') await page.locator('#tactics-draw-arrow').click();
    };
    const closeTo = (actual, expected, message) => assert(Math.abs(actual - expected) < .35, message + ': ' + actual);
    const arrow = async (phase = 0) => (await draft()).frames[phase].arrows?.[0];

    await page.goto(origin + '/workspace');
    const inactiveControls = page.locator('#library-new,#library-viewer,#tactics-pitch-board');
    assert.equal(await inactiveControls.count(), 0, 'Signed-out startup leaves the drill tools unbuilt');
    await page.evaluate(detail => window.dispatchEvent(new CustomEvent('coach:context', { detail })), { ...fixture, tab: 'home' });
    assert.equal(await inactiveControls.count(), 0, 'Overview leaves the drill tools unbuilt');
    await page.evaluate(detail => window.dispatchEvent(new CustomEvent('coach:context', { detail })), fixture);
    await page.waitForFunction(() => !document.getElementById('library-new').disabled);
    await page.locator('#library-new').click();
    assert.equal(await draft(), null);
    assert.equal(await page.locator('#tactics-add-home,#tactics-add-away').count(), 0, 'The toolbar has one player tool instead of team-specific buttons');
    assert.equal(await page.locator('#tactics-new-player').isVisible(), false, 'An empty drill shows Add player without the unused New colour tool');
    assert.equal(await page.locator('#tactics-phase-popover').isVisible(), false, 'Movement phases start collapsed');
    assert.equal(await page.locator('#tactics-frames').isVisible(), false, 'Phase thumbnails are unavailable until the phase dropdown opens');
    assert.equal(await page.locator('#tactics-progress').isVisible(), false, 'The playback scrubber stays inside the closed phase dropdown');
    assert.equal(await page.locator('.tactics-compact-details').isVisible(), false, 'Templates and export are absent from the library creator');

    // Use real touch input to distinguish a placement tap from scrolling across the pitch.
    await page.setViewportSize({width:360,height:800});
    const phoneInput=await context.newCDPSession(page);
    const touchDrag=async(from,to)=>{
      await phoneInput.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{...from,id:1}]});
      for(let step=1;step<=6;step++)await phoneInput.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:from.x+(to.x-from.x)*step/6,y:from.y+(to.y-from.y)*step/6,id:1}]});
      await phoneInput.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    };
    const phoneBoard=page.locator('#tactics-pitch-board');
    await page.waitForFunction(()=>document.getElementById('tactics-pitch-board').dataset.orientation==='tall'&&document.getElementById('tactics-view-menu').contains(document.getElementById('tactics-device-view')));
    const fieldSpace=await phoneBoard.evaluate(el=>Math.min(innerHeight,document.querySelector('.tactics-sequence-actions').getBoundingClientRect().top,el.getBoundingClientRect().bottom)-el.getBoundingClientRect().top);
    assert(fieldSpace>235,'The phone editor opens with a usable pitch area: '+fieldSpace);
    await page.locator('#tactics-add-cone').tap();
    await phoneBoard.evaluate(el=>el.scrollIntoView({block:'center'}));
    const coneSpot=await screen({x:55,y:65});await page.touchscreen.tap(coneSpot.x,coneSpot.y);
    closeTo((await draft()).frames[0].positions[0].x,55,'Tap places the cone at the intended pitch position');
    const dragEnd=await screen({x:63,y:77});await touchDrag(coneSpot,dragEnd);
    closeTo((await draft()).frames[0].positions[0].x,63,'Dragging a piece on a phone moves it');
    const turn=await phoneBoard.locator('[data-facing-handle][role="slider"]').boundingBox();
    const handle={x:turn.x+turn.width/2,y:turn.y+turn.height/2};
    await touchDrag(handle,{x:dragEnd.x-(handle.y-dragEnd.y),y:dragEnd.y+(handle.x-dragEnd.x)});
    assert(Math.abs((await draft()).frames[0].positions[0].rotation-90)<3,'The on-field handle turns the piece by touch');
    const settled=await draft(),scrollBefore=await page.locator('#library-form').evaluate(el=>el.scrollTop);
    const grass=await screen({x:60,y:20});await touchDrag(grass,{x:grass.x,y:grass.y-70});
    await page.waitForFunction(top=>document.getElementById('library-form').scrollTop>top+15,scrollBefore);
    assert.deepEqual(await draft(),settled,'Swiping empty grass scrolls without moving the selected piece');
    await phoneInput.detach();
    for(let step=0;step<4;step++)await page.locator('#tactics-undo').click();
    assert.equal(await draft(),null);
    await page.setViewportSize({width:320,height:700});
    const addOns = page.getByRole('group',{name:'Player add-ons',exact:true});
    assert(await addOns.isHidden(),'Empty pitch has no player add-ons');
    await page.locator('#tactics-add-player').click(); await page.locator('[data-player-color="blue"]').click();
    await page.locator('#tactics-add-frame').click();
    await page.locator('#tactics-item').selectOption('');
    assert(await addOns.isHidden(),'Deselecting a player hides their controls');
    await phoneBoard.locator('[data-tactics-item]').first().tap();
    for (const name of ['Body shape','Cover shadow','Field of view']) {
      const choice = addOns.getByRole('checkbox',{name,exact:true});
      assert(await choice.evaluate(input=>{
        const label=input.labels[0], r=label.getBoundingClientRect(), hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
        return r.height>=44 && r.top>=0 && r.bottom<=innerHeight && label.contains(hit);
      }), name+' is immediately within reach on a phone after tapping a player');
    }
    const allSteps = addOns.getByRole('combobox',{name:'All steps',exact:true});
    await allSteps.tap();
    assert(await allSteps.evaluate(select=>select.matches(':open')),'The whole-drill picker opens with a tap');
    await page.keyboard.press('Escape');
    await allSteps.tap();
    await allSteps.getByRole('option',{name:'Turn on both',exact:true}).tap();
    for (const frame of (await draft()).frames) {
      assert.equal(frame.positions[0].facing,0,'A player without a body angle starts facing forward on each step');
      assert.deepEqual(frame.positions[0].shadow,{length:25,width:20},'Each step receives the standard cover shadow');
      assert.equal(frame.positions[0].vision,undefined);
    }
    const enabled = await draft();
    await allSteps.tap();
    await allSteps.getByRole('option',{name:'Turn off cover shadow',exact:true}).tap();
    for (const frame of (await draft()).frames) {
      assert.equal(frame.positions[0].facing,0);
      assert(!Object.hasOwn(frame.positions[0],'shadow'),'A single phone action clears cover shadow across the drill');
    }
    await page.locator('#tactics-undo').click(); assert.deepEqual(await draft(),enabled);
    await page.locator('#tactics-undo').click();
    await page.locator('#tactics-undo').click();
    assert.equal((await draft()).frames.length,1);
    await addOns.locator('label[for="tactics-body-direction"]').tap();
    await addOns.locator('label[for="tactics-cover-shadow"]').tap();
    assert.equal((await draft()).frames[0].positions[0].facing,0);
    assert.deepEqual((await draft()).frames[0].positions[0].shadow,{length:25,width:20});
    for (const label of ['Body shape','Cover shadow']) {
      const choice = addOns.getByRole('checkbox',{name:label,exact:true}), name = choice.locator('..');
      await name.tap(); assert.equal(await choice.isChecked(),false);
      await name.tap(); assert.equal(await choice.isChecked(),true);
    }
    await page.locator('#tactics-add-cone').tap(); assert(await addOns.isHidden(),'Equipment has no player add-ons');
    for(let step=0;step<8;step++) await page.locator('#tactics-undo').click();
    assert.equal(await draft(),null);
    const phonePlayers = [];
    for (const direction of ['ArrowLeft','ArrowRight','']) {
      await page.locator('#tactics-add-player').click();
      phonePlayers.push(await page.locator('#tactics-item').inputValue());
      if (direction) {
        for (let i=0;i<3;i++) await phoneBoard.press('Shift+'+direction);
      }
    }
    await page.locator('#tactics-add-frame').click();
    await page.locator('#tactics-add-frame').click();
    await page.locator('#tactics-item').selectOption('');
    const beforeGroup = await draft();
    const selectMultiple = page.getByRole('checkbox',{name:'Select multiple',exact:true});
    assert(await selectMultiple.isVisible(), 'Group selection is available directly on the phone editor');
    await page.locator('label[for=tactics-multiselect]').tap();
    assert(await selectMultiple.isChecked());
    const phonePlayer = index => phoneBoard.locator('[data-tactics-item="'+phonePlayers[index]+'"]');
    await phonePlayer(0).tap();
    await phonePlayer(1).tap();
    assert(await addOns.getByText('2 players selected',{exact:true}).isVisible());
    await phoneBoard.evaluate(el=>el.scrollIntoView({block:'center'}));
    const emptyGrass = await screen({x:60,y:75});
    assert(await page.evaluate(({x,y})=>{
      const hit=document.elementFromPoint(x,y);
      return !!hit?.closest('#tactics-pitch-board') && !hit.closest('[data-tactics-item]');
    },emptyGrass), 'The touch lands on empty grass');
    await page.touchscreen.tap(emptyGrass.x,emptyGrass.y);
    assert.deepEqual(await draft(),beforeGroup,'Tapping empty grass while selecting players preserves the layout');
    assert(await addOns.getByText('2 players selected',{exact:true}).isVisible());
    await phonePlayer(0).tap();
    assert(await addOns.getByRole('checkbox',{name:'Body shape',exact:true}).isVisible(),'Tapping a selected player removes them from the group');
    await phonePlayer(0).tap();
    assert(await addOns.getByText('2 players selected',{exact:true}).isVisible());
    const thisStep = addOns.getByRole('combobox',{name:'This step',exact:true});
    for (const control of [thisStep, allSteps]) {
      assert(await control.evaluate(select => {
        const box = select.getBoundingClientRect();
        return box.width >= 44 && box.height >= 44 && box.left >= 0 && box.right <= innerWidth &&
          select.contains(document.elementFromPoint(box.x + box.width/2, box.y + box.height/2));
      }), 'Both scopes have reachable touch targets after selecting players');
    }
    await thisStep.tap();
    assert(await thisStep.evaluate(select=>select.matches(':open')),'A tap opens the current-step picker on the phone');
    await thisStep.getByRole('option',{name:'Turn on cover shadow',exact:true}).tap();
    const expectedStep = structuredClone(beforeGroup);
    for (const pose of expectedStep.frames[2].positions.filter(p=>phonePlayers.slice(0,2).includes(p.id))) {
      pose.shadow = {length:25,width:20};
    }
    assert.deepEqual(await draft(),expectedStep,'A phone tap changes shadows on the selected step for both picked players');
    await page.locator('#tactics-undo').tap();
    assert.deepEqual(await draft(),beforeGroup);
    await page.locator('#tactics-addons-choose-steps').tap();
    const stepDialog = page.locator('#tactics-addons-step-dialog');
    const chosenFrames = [0, 2];
    const expectedSubset = structuredClone(beforeGroup);
    for (const index of chosenFrames) {
      const frame = expectedSubset.frames[index];
      await stepDialog.locator('input[data-addon-step="'+frame.id+'"]').tap();
      for (const pose of frame.positions.filter(p => phonePlayers.slice(0,2).includes(p.id))) pose.facing = 0;
    }
    const action = stepDialog.locator('#tactics-addons-step-action');
    await action.tap();
    await action.getByRole('option',{name:'Turn on body shape',exact:true}).tap();
    await stepDialog.locator('#tactics-addons-apply').tap();
    assert(await stepDialog.isHidden());
    assert.deepEqual(await draft(),expectedSubset,'Phone taps change just the selected players in steps 1 and 3');
    await page.locator('#tactics-undo').tap();
    assert.deepEqual(await draft(),beforeGroup);
    await allSteps.tap();
    await allSteps.getByRole('option',{name:'Turn on both',exact:true}).tap();
    const expectedGroup = structuredClone(beforeGroup);
    for (const frame of expectedGroup.frames) {
      for (const pose of frame.positions.filter(p=>phonePlayers.slice(0,2).includes(p.id))) {
        pose.facing=0;
        pose.shadow={length:25,width:20};
      }
    }
    assert.deepEqual(await draft(),expectedGroup,'One phone action applies both add-ons to the two picked players on each step');
    await page.locator('#tactics-undo').click();
    assert.deepEqual(await draft(),beforeGroup);
    await page.locator('label[for=tactics-multiselect]').tap();
    await page.setViewportSize({width:1440,height:1000});
    await page.locator('#library-cancel').click(); await page.locator('#library-new').click();

    await page.evaluate(() => {
      window.pieceDragPreviews=[];const native=DataTransfer.prototype.setDragImage;
      DataTransfer.prototype.setDragImage=function(icon,x,y){const r=icon.getBoundingClientRect();pieceDragPreviews.push({tag:icon.tagName.toLowerCase(),text:icon.textContent,width:r.width,height:r.height,x,y});return native.call(this,icon,x,y);};
    });
    for(const kind of ['ball','cone','goal']){
      await page.locator('#tactics-add-'+kind).dragTo(page.locator('#tactics-pitch-board'));
      const placed=await draft();assert.equal(placed.items.length,1);assert.equal(placed.items[0].kind,kind);
      closeTo(placed.frames[0].positions[0].x,50,'Dropped '+kind+' lands under the pointer');
      closeTo(placed.frames[0].positions[0].y,50,'Dropped '+kind+' lands under the pointer');
      const preview=await page.evaluate(()=>pieceDragPreviews.at(-1));
      assert.equal(preview.tag,'svg');assert.equal(preview.text,'');assert(preview.width<=32&&preview.height<=32,'Drag preview contains only the compact icon');
      assert.equal(preview.x,preview.width/2);assert.equal(preview.y,preview.height/2);
      await page.locator('#tactics-undo').click();assert.equal(await draft(),null,'Undo removes the dropped item');
    }

    // A drawn arrow is useful even before players are placed, and must count as draft content.
    await draw({ x: 15, y: 20 }, { x: 70, y: 20 });
    const originalArrow = await arrow();
    assert(originalArrow?.id, 'Dragging creates a persisted arrow');
    assert.equal(originalArrow.color, 'charcoal');
    closeTo(originalArrow.x1, 15, 'Arrow begins at the chosen field point'); closeTo(originalArrow.y1, 20, 'Arrow start y');
    closeTo(originalArrow.x2, 70, 'Arrow ends at the chosen field point'); closeTo(originalArrow.y2, 20, 'Arrow end y');
    assert.equal((await draft()).items.length, 0, 'Arrows are independent of player routes');
    assert(await page.locator('[data-tactics-arrow="' + originalArrow.id + '"]').count());
    assert.equal(await page.evaluate(() => CoachLibrary.isDirty()), true, 'An arrow-only drill is dirty');
    await page.locator('#tactics-undo').click(); assert.equal(await draft(), null, 'Undo removes the initial arrow');
    await page.locator('#tactics-redo').click(); assert.deepEqual(await arrow(), originalArrow, 'Redo restores the exact arrow');

    // Browser-generated touch cancellation must discard both an unfinished tap and a dragged arrow.
    const beforeCancel = await draft(), touch = await context.newCDPSession(page);
    await page.locator('#tactics-draw-arrow').click(); await page.locator('#tactics-pitch-board').scrollIntoViewIfNeeded();
    const touchStart = await screen({ x: 10, y: 65 }), touchEnd = await screen({ x: 90, y: 65 });
    for (const moved of [false, true]) {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...touchStart, id: 1 }] });
      if (moved) {
        await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...touchEnd, id: 1 }] });
        assert.equal((await draft()).frames[0].arrows.length, 2, 'The touch drag has created a pending arrow before cancellation');
      }
      await touch.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
      assert.deepEqual(await draft(), beforeCancel, (moved ? 'Cancelled touch drag' : 'Cancelled touch tap') + ' restores the full previous diagram');
      assert.equal(await page.locator('#tactics-pitch-board [data-tactics-arrow]').count(), 1, 'Cancellation leaves no zero-length or unfinished arrow on the field');
    }
    await touch.detach();
    await page.locator('#tactics-undo').click(); assert.equal(await draft(), null, 'Cancelled touch gestures do not consume an undo step');
    await page.locator('#tactics-redo').click(); assert.deepEqual(await draft(), beforeCancel);

    // Keyboard users can add, delete and recover an arrow without pointer interaction.
    await page.locator('#tactics-pitch-board').focus(); await page.keyboard.press('Enter');
    const keyboardDraft = await draft(), keyboardArrow = keyboardDraft.frames[0].arrows.at(-1);
    assert.equal(keyboardDraft.frames[0].arrows.length, 2, 'Enter adds an arrow when the drawing tool is active');
    assert.notEqual(keyboardArrow.id, originalArrow.id);
    assert(Math.hypot(keyboardArrow.x2 - keyboardArrow.x1, keyboardArrow.y2 - keyboardArrow.y1) > 0, 'Keyboard-created arrow has a visible length');
    await page.keyboard.press('Delete'); assert.deepEqual(await draft(), beforeCancel, 'Delete removes the selected keyboard arrow');
    await page.keyboard.press('Control+z'); assert.deepEqual(await draft(), keyboardDraft, 'Keyboard undo restores the deleted arrow');
    await page.keyboard.press('Control+z'); assert.deepEqual(await draft(), beforeCancel, 'A second undo removes the keyboard creation');
    await page.locator('#tactics-draw-arrow').click();

    // Select the shaft, then drag an endpoint and move the whole arrow.
    const middle = await screen({ x: 42.5, y: 20 }); await page.mouse.click(middle.x, middle.y);
    assert.equal(await page.locator('[data-arrow-end]').count(), 2, 'Selected arrows expose two endpoint handles');
    await drag({ x: 70, y: 20 }, { x: 78, y: 29 });
    const editedArrow = await arrow(); closeTo(editedArrow.x2, 78, 'Endpoint edit changes arrow end'); closeTo(editedArrow.y2, 29, 'Endpoint edit changes arrow angle');
    assert.equal(editedArrow.x1, originalArrow.x1); assert.equal(editedArrow.y1, originalArrow.y1);
    await page.locator('#tactics-undo').click(); assert.deepEqual(await arrow(), originalArrow, 'Endpoint edit is one undo');
    await page.locator('#tactics-redo').click(); assert.deepEqual(await arrow(), editedArrow);
    await drag({ x: (editedArrow.x1 + editedArrow.x2) / 2, y: (editedArrow.y1 + editedArrow.y2) / 2 }, { x: (editedArrow.x1 + editedArrow.x2) / 2 + 6, y: (editedArrow.y1 + editedArrow.y2) / 2 + 8 });
    const movedArrow = await arrow(); closeTo(movedArrow.x1 - editedArrow.x1, 6, 'Moving an arrow translates its start'); closeTo(movedArrow.x2 - editedArrow.x2, 6, 'Moving an arrow translates its end'); closeTo(movedArrow.y1 - editedArrow.y1, 8, 'Moving an arrow translates vertically');
    await page.locator('#tactics-remove-arrow').click(); assert.equal((await draft())?.frames[0].arrows?.length || 0, 0, 'Selected arrow can be deleted');
    await page.locator('#tactics-undo').click(); assert.deepEqual(await arrow(), movedArrow, 'Delete is undoable');
    await page.locator('#tactics-redo').click(); assert.equal((await draft())?.frames[0].arrows?.length || 0, 0);
    await page.locator('#tactics-undo').click();

    // The first player asks for a colour. Further clicks repeat it; New colour changes it.
    assert.equal(await page.locator('#tactics-player-colors').isVisible(), false);
    assert.equal(await page.locator('#tactics-new-player').isVisible(), false, 'Drawn arrows alone do not reveal New colour');
    await page.locator('#tactics-add-player').click();
    assert(await page.locator('#tactics-player-colors').isVisible());
    const palette = ['blue', 'gold', 'red', 'green', 'purple', 'white'];
    assert.deepEqual(await page.locator('[data-player-color]').evaluateAll(nodes => nodes.map(n => n.dataset.playerColor)), palette, 'Exactly six player colours are offered');
    assert.equal((await draft()).items.length, 0, 'Opening the palette does not add a player');
    const beforeFirstColour = await draft();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#tactics-player-colors').isVisible(), false, 'Escape closes the first colour palette');
    assert(await page.locator('#tactics-add-player').evaluate(el => el === document.activeElement), 'Escape returns focus to Add player when New colour is hidden');
    assert.deepEqual(await draft(), beforeFirstColour, 'Cancelling the first palette does not alter the diagram');
    await page.locator('#tactics-add-player').click();
    await page.locator('[data-player-color="blue"]').click();
    assert.equal((await draft()).items.length, 1); assert.equal((await draft()).items[0].color, 'blue');
    assert.equal(await page.locator('#tactics-player-colors').isVisible(), false, 'Choosing a colour closes the palette');
    assert(await page.locator('#tactics-new-player').isVisible(), 'New colour appears once the first player exists');
    const firstColourDraft = await draft(); await page.locator('#tactics-undo').click();
    assert.equal(await page.locator('#tactics-new-player').isVisible(), false, 'Undoing the only player hides New colour again');
    await page.locator('#tactics-redo').click(); assert.deepEqual(await draft(), firstColourDraft);
    assert(await page.locator('#tactics-new-player').isVisible(), 'Redo restores New colour with the player');
    await page.locator('#tactics-add-player').click();
    assert.deepEqual((await draft()).items.map(i => i.color), ['blue', 'blue'], 'Add player remembers the current colour');
    assert.equal(await page.locator('#tactics-player-colors').isVisible(), false);
    for (const color of palette.slice(1)) { await page.locator('#tactics-new-player').click(); await page.locator('[data-player-color="' + color + '"]').click(); }
    assert.deepEqual((await draft()).items.map(i => i.color), ['blue', ...palette], 'Each swatch adds a player of the chosen colour');
    const shirts = await page.locator('#tactics-pitch-board [data-tactics-item] [data-symbol] path:first-child').evaluateAll(nodes => nodes.map(n => n.getAttribute('fill')));
    assert.equal(new Set(shirts).size, 6, 'All six colours render as distinct shirts on the field');
    await page.locator('#tactics-add-player').click(); assert.equal((await draft()).items.at(-1).color, 'white', 'The latest colour is remembered');
    const firstPlayer = (await draft()).items[0].id;
    await page.locator('#tactics-item').selectOption(firstPlayer); await reveal('#tactics-player-color'); await page.locator('#tactics-player-color').selectOption('red');
    assert.equal((await draft()).items.find(i => i.id === firstPlayer).color, 'red', 'An existing player can change colour');
    await page.locator('#tactics-undo').click(); assert.equal((await draft()).items.find(i => i.id === firstPlayer).color, 'blue', 'Colour changes are undoable');
    await page.locator('#tactics-redo').click(); assert.equal((await draft()).items.find(i => i.id === firstPlayer).color, 'red');
    const beforeArrow = await draft();
    await draw({ x: 15, y: 80 }, { x: 75, y: 80 });
    assert.equal((await draft()).frames[0].arrows.length, 2);
    assert.deepEqual((await draft()).frames[0].positions, beforeArrow.frames[0].positions, 'Drawing an arrow never moves the selected player');

    await reveal('#library-title'); await page.locator('#library-title').fill('Fictional six-colour drill'); await page.locator('#library-title').dispatchEvent('change');
    await reveal('#library-setup'); await page.locator('#library-setup').fill('Pass between players and follow the drawn arrows.'); await page.locator('#library-setup').dispatchEvent('change');
    await page.locator('#library-drill-details > summary').click();
    const playerIds = (await draft()).items.map(item => item.id);
    for (const [index, id] of playerIds.entries()) {
      await page.locator('#tactics-item').selectOption(id);
      await drag((await draft()).frames[0].positions.find(p => p.id === id), { x: 22 + index % 4 * 18, y: index < 4 ? 47 : 64 });
    }
    for (const [kind, point] of [['ball', {x:30,y:48}], ['cone', {x:45,y:75}], ['goal', {x:90,y:62}]]) {
      await reveal('#tactics-add-' + kind); await page.locator('#tactics-add-' + kind).click();
      const id = (await draft()).items.at(-1).id; await drag((await draft()).frames[0].positions.find(p => p.id === id), point);
    }
    fs.mkdirSync('outputs', { recursive: true });
    const rect = selector => page.locator(selector).evaluate(el => { const r = el.getBoundingClientRect(); return { x:r.x, y:r.y, width:r.width, height:r.height, right:r.right, bottom:r.bottom }; });
    const inViewport = async (selector, label) => {
      const r = await rect(selector), viewport = page.viewportSize();
      assert(r.width > 0 && r.height > 0 && r.x >= -.5 && r.y >= -.5 && r.right <= viewport.width + .5 && r.bottom <= viewport.height + .5, label + ' stays entirely inside ' + viewport.width + '×' + viewport.height + ': ' + JSON.stringify(r));
      return r;
    };
    const fieldWithinCanvas = async label => {
      const field = await rect('#tactics-pitch-board');
      assert(field.x >= -.5 && field.right <= page.viewportSize().width + .5, label + ' fits horizontally');
      assert(await page.locator('#tactics-pitch-board').evaluate(el => { const r=el.getBoundingClientRect(), parent=el.parentElement.getBoundingClientRect(), v=el.viewBox.baseVal; return r.left>=parent.left-1 && r.right<=parent.right+1 && r.top>=parent.top-1 && r.bottom<=parent.bottom+1 && Math.abs(r.width/r.height-v.width/v.height)<.02; }), label + ' fits its canvas without clipping or distorting the pitch');
      return field;
    };
    const resetScroll = () => page.evaluate(() => { window.scrollTo(0, 0); for (const el of document.querySelectorAll('#library-form,.tactics-inspector')) el.scrollTop = 0; });
    const openPhases = async () => { if (!await page.locator('#tactics-phase-popover').isVisible()) await page.locator('#tactics-phases-toggle').click(); };
    // A real drill's phase dropdown must fit too, not just an empty one-phase board.
    for (let phase = 1; phase < 5; phase++) await page.locator('#tactics-add-frame').click();
    assert.equal(await page.locator('#tactics-phase-popover').isVisible(), false, 'Adding phases leaves the dropdown closed');
    await reveal('#tactics-phase-notes'); await page.locator('#tactics-phase-notes').fill('Keep the passing lane open.'); await page.locator('#tactics-notes-menu > summary').click();
    const layoutDraft = await draft();
    const surfaceBeforeCamera = await page.locator('#tactics-pitch').inputValue(), cameras = ['full', 'left-half', 'right-half', 'facing-goal', 'away-from-goal'], cameraViews = [];
    assert.deepEqual(await page.locator('#tactics-camera option').evaluateAll(nodes => nodes.map(el => el.value)), cameras, 'The camera offers all five views');
    await reveal('#tactics-camera');
    for (const camera of cameras) {
      await page.locator('#tactics-camera').selectOption(camera);
      cameraViews.push(await page.locator('#tactics-pitch-board').evaluate(el => el.outerHTML));
      assert.deepEqual(await draft(), layoutDraft, camera + ' camera preserves every phase, position and arrow');
      assert.equal(await page.locator('#tactics-pitch').inputValue(), surfaceBeforeCamera, 'Camera changes preserve the actual field surface');
    }
    assert.equal(new Set(cameraViews).size, cameras.length, 'Each camera renders a distinct view');
    const rotatedPlayerId = playerIds[3];
    await page.locator('#tactics-camera').selectOption('facing-goal'); await page.locator('#tactics-item').selectOption(rotatedPlayerId);
    await drag(layoutDraft.frames[4].positions.find(p => p.id === rotatedPlayerId), { x:68, y:55 });
    const rotatedPlayer = (await draft()).frames[4].positions.find(p => p.id === rotatedPlayerId);
    closeTo(rotatedPlayer.x, 68, 'Rotated camera drag maps back to model x'); closeTo(rotatedPlayer.y, 55, 'Rotated camera drag maps back to model y');
    await page.locator('#tactics-undo').click(); assert.deepEqual(await draft(), layoutDraft, 'Undo restores a drag made in a rotated camera');
    const beforeNudge = layoutDraft.frames[4].positions.find(p => p.id === rotatedPlayerId);
    await page.locator('#tactics-pitch-board').press('ArrowRight');
    let nudged = (await draft()).frames[4].positions.find(p => p.id === rotatedPlayerId);
    closeTo(nudged.x, beforeNudge.x, 'Rotated keyboard right preserves model x'); assert(nudged.y > beforeNudge.y, 'Keyboard right follows the visible camera');
    await page.locator('#tactics-undo').click();
    await page.locator('#tactics-pitch-board').press('ArrowUp');
    nudged = (await draft()).frames[4].positions.find(p => p.id === rotatedPlayerId);
    assert(nudged.x > beforeNudge.x, 'Inspector nudge follows the visible camera'); closeTo(nudged.y, beforeNudge.y, 'Rotated nudge preserves model y');
    await page.locator('#tactics-undo').click(); assert.deepEqual(await draft(), layoutDraft);
    await page.locator('#tactics-camera').selectOption('away-from-goal');
    await draw({x:60,y:20}, {x:85,y:35});
    const rotatedArrow = (await draft()).frames[4].arrows.at(-1);
    assert.equal((await draft()).frames[4].arrows.length, layoutDraft.frames[4].arrows.length + 1);
    closeTo(rotatedArrow.x1, 60, 'Rotated drawing maps its start x'); closeTo(rotatedArrow.y1, 20, 'Rotated drawing maps its start y');
    closeTo(rotatedArrow.x2, 85, 'Rotated drawing maps its end x'); closeTo(rotatedArrow.y2, 35, 'Rotated drawing maps its end y');
    await page.locator('#tactics-undo').click(); assert.deepEqual(await draft(), layoutDraft, 'Undo restores a drawing made in a rotated camera');
    await page.locator('#tactics-camera').selectOption('full');
    for (const surface of ['half', 'facing-goal', 'away-from-goal', 'blank']) {
      await page.locator('#tactics-camera').selectOption('facing-goal');
      await page.locator('#tactics-pitch').selectOption(surface);
      assert.equal(await page.locator('#tactics-camera').isVisible(), false, surface + ' hides the full-field camera control');
      assert.equal(await page.locator('#tactics-camera').inputValue(), 'full', surface + ' resets a previously rotated camera');
      assert.equal(await page.locator('#tactics-zoom-in').isVisible(), true, surface + ' retains zoom controls');
      assert.equal(await page.locator('#tactics-grid').isVisible(), true, surface + ' retains the grid control');
      await page.locator('#tactics-pitch').selectOption('full');
      assert.equal(await page.locator('#tactics-camera').isVisible(), true, 'Returning to the full field restores camera choices');
    }
    assert.deepEqual(await draft(), layoutDraft, 'Changing field surfaces and returning to full preserves diagram content');
    for (const surface of ['full', 'half', 'facing-goal', 'away-from-goal', 'blank']) {
      await page.locator('#tactics-pitch').selectOption(surface);
      const beforeLanes = await draft();
      assert.equal(await page.locator('#tactics-lanes').isVisible(), true);
      await page.locator('#tactics-lanes').click();
      assert.equal(await page.locator('#tactics-pitch-board [data-tactics-lanes] [data-lane]').count(), 5);
      assert.deepEqual(await page.locator('#tactics-pitch-board [data-tactics-lanes] text').allTextContents(), ['Wide', 'Half-space', 'Middle', 'Half-space', 'Wide']);
      assert.deepEqual(await draft(), beforeLanes, 'Lane guides do not alter ' + surface + ' diagram content');
      await page.locator('#tactics-lanes').click();
      assert.equal(await page.locator('#tactics-pitch-board [data-tactics-lanes]').count(), 0);
    }
    await page.locator('#tactics-lanes').click();
    await page.locator('#tactics-pitch').selectOption('blank');
    assert.equal(await page.locator('#tactics-lanes').isVisible(), true);
    assert.equal(await page.locator('#tactics-pitch-board [data-tactics-lanes]').count(), 1, 'Training field preserves an enabled lane overlay');
    const trainingDraft = await draft();
    for (const width of [1280,390]) {
      await page.setViewportSize({width,height:900});
      for (const orientation of ['wide','tall']) {
        await page.locator('#tactics-device-view').selectOption(orientation);
        for (const [control,overlay] of [['#tactics-grid','[data-tactics-grid]'],['#tactics-lanes','[data-tactics-lanes]']]) {
          for (let toggle=0;toggle<2;toggle++) {
            const enabled=await page.locator(control).getAttribute('aria-pressed')!=='true';
            await reveal(control);await page.locator(control).click();
            assert.equal(await page.locator(control).getAttribute('aria-pressed'),String(enabled),'Training field guide state: '+control);
            assert.equal(await page.locator('#tactics-pitch-board '+overlay).count(),Number(enabled),'Training field guide overlay: '+control);
            if (enabled) {
              await page.mouse.move(0,0);
              const colors=()=>page.locator(control).evaluate(async n=>{await Promise.all(n.getAnimations().map(a=>a.finished));const s=getComputedStyle(n);return [s.backgroundColor,s.color];});
              const selectedColors=await colors();await page.locator(control).hover();
              assert.deepEqual(await colors(),selectedColors,'Selected guide stays legible while hovered: '+control);
            }
          }
        }
        assert(await page.evaluate(()=>{const r=document.querySelector('.tactics-view-menu-body').getBoundingClientRect();return r.left>=0&&r.right<=innerWidth;}),'Training field view choices stay on screen');
        assert.deepEqual(await draft(),trainingDraft,'Training field view choices preserve the drill');
      }
    }
    await page.screenshot({path:'outputs/training-field-guides-mobile.png'});
    await page.setViewportSize({width:1440,height:1000});
    await page.locator('#tactics-device-view').selectOption('auto');
    await page.locator('#tactics-pitch').selectOption('full');
    if (await page.locator('#tactics-lanes').getAttribute('aria-pressed') === 'true') await page.locator('#tactics-lanes').click();
    const beforeGrid = await page.locator('#tactics-pitch-board').innerHTML();
    await page.locator('#tactics-grid').click();
    assert.notEqual(await page.locator('#tactics-pitch-board').innerHTML(), beforeGrid, 'The thirds guide changes the visible field');
    assert.deepEqual(await draft(), layoutDraft, 'The thirds guide is visual only');
    await page.locator('#tactics-grid').click();
    assert.equal(await page.locator('#tactics-pitch-board').innerHTML(), beforeGrid, 'Turning the guide off restores the field');
    const beforeArrange = await draft();
    await page.locator('#tactics-pitch-board').press('Escape');
    assert.equal(await page.locator('#tactics-item').inputValue(), '', 'Arrange starts with no selected piece');
    assert(await page.locator('.tactics-arrange > summary').isVisible(), 'Arrange remains available without a selection');
    await reveal('#tactics-select-players'); await page.locator('#tactics-select-players').click();
    await page.locator('#tactics-align-row').click();
    const aligned = await draft(), arrangedIds = aligned.items.filter(i=>['home','away'].includes(i.kind)).map(i=>i.id);
    assert(new Set(aligned.frames[4].positions.filter(p=>arrangedIds.includes(p.id)).map(p=>p.y)).size===1,'Align across lines up selected players');
    await page.locator('#tactics-undo').click(); assert.deepEqual(await draft(),beforeArrange,'Alignment is fully undoable');
    await page.locator('#tactics-clear-selection').click(); await page.locator('.tactics-arrange > summary').click();
    await page.locator('#tactics-view-menu > summary').click();
    const viewports = [{width:1280,height:720}, {width:1280,height:800}, {width:1440,height:1000}, {width:1920,height:1080}, {width:1024,height:768}, {width:390,height:844}, {width:320,height:700}, {width:844,height:390}];
    for (const viewport of viewports) {
      const size = viewport.width + 'x' + viewport.height;
      await page.setViewportSize(viewport); await resetScroll();
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'No document horizontal overflow at ' + size);
      await inViewport('#library-cancel', 'Back'); await inViewport('#library-save', 'Save');
      assert.equal(await page.locator('#tactics-phase-popover').isVisible(), false, 'Phase dropdown remains closed at ' + size);
      assert.equal(await page.locator('#tactics-frames').isVisible(), false, 'Closed thumbnails stay unavailable at ' + size);
      assert.equal(await page.locator('#tactics-progress').isVisible(), false, 'Closed scrubber stays unavailable at ' + size);
      assert(await page.locator('#tactics-play').isVisible(), 'Play remains on the toolbar at ' + size);
      assert(await page.locator('#tactics-add-frame').isVisible(), 'Next phase remains on the toolbar at ' + size);
      if (viewport.width >= 1000) {
        const field = await fieldWithinCanvas('The complete field');
        const rail = await rect('.tactics-inspector'), column = await rect('.tactics-field-column');
        assert(rail.width <= 340, 'The desktop rail stays compact at ' + size + ': ' + rail.width);
        assert(column.width > rail.width && field.width <= column.width + 1, 'The field fits the available main column at ' + size + ': ' + JSON.stringify({field,column,rail}));
        assert(field.width >= 500 && field.height >= 300, 'The normal desktop field remains a useful size at ' + size + ': ' + field.width + '×' + field.height);
        for (const selector of ['#tactics-phases-toggle','#tactics-add-frame','#tactics-play']) { await page.locator(selector).scrollIntoViewIfNeeded(); await inViewport(selector, 'Reachable playback control'); }
        await resetScroll();
        assert((await rect('#tactics-item')).width >= 180, 'The desktop inspector keeps a readable full-width piece selector at ' + size);
        for (const selector of ['#tactics-purpose', '#tactics-pitch']) assert((await rect(selector)).width >= 100, 'Inspector view choices remain readable at ' + size + ': ' + selector);
      }
      if(viewport.width<1000){
        const paletteBox = await rect('.tactics-main-toolbar'), pitchBox = await rect('#tactics-pitch-board');
        assert(paletteBox.bottom <= pitchBox.y, 'Mobile piece tools precede the pitch at ' + size);
        await page.locator('#tactics-notes-menu > summary').click();
        await page.waitForFunction(()=>{const r=document.getElementById('tactics-phase-notes').getBoundingClientRect();return r.width>0 && r.left>=0 && r.right<=innerWidth;});
        await page.locator('#tactics-phase-notes').scrollIntoViewIfNeeded();
        await inViewport('#tactics-phase-notes', 'Notes after the shortcut');
        await page.locator('#tactics-phase-notes').press('Escape');
        await page.locator('#tactics-back-field').click();
        assert(await page.locator('#tactics-pitch-board').evaluate(el => el === document.activeElement && el.getBoundingClientRect().top >= 0 && el.getBoundingClientRect().top < innerHeight), 'Back returns focus and scroll to the field at ' + size);
        await resetScroll();
        const inputs=await page.locator('#library-form select:visible,#library-form textarea:visible,#library-form input:visible:not([type=checkbox])').evaluateAll(nodes=>nodes.map(n=>{const r=n.getBoundingClientRect();return {id:n.id,width:r.width,height:r.height,left:r.left,right:r.right,font:parseFloat(getComputedStyle(n).fontSize)};}));
        for(const c of inputs){assert(c.width>=43.5&&c.height>=43.5&&c.font>=16,'Readable touch-sized library input '+c.id+': '+JSON.stringify(c));assert(c.left>=-1&&c.right<=viewport.width+1,'Library input not clipped: '+c.id);}
      }
      for (const target of await page.locator('#library-form button:visible,#library-form summary:visible').evaluateAll(elements => elements.map(el => { const r = el.getBoundingClientRect(); return { name:el.id || el.textContent.trim(), width:r.width, height:r.height }; }))) {
        assert(target.width >= 43.5 && target.height >= 43.5, size + ': ' + target.name + ' keeps a 44px touch target (' + target.width + '×' + target.height + ')');
      }
      await page.locator('#tactics-new-player').click();
      for (const color of palette) await inViewport('[data-player-color="' + color + '"]', color + ' palette choice');
      for (const target of await page.locator('[data-player-color]').evaluateAll(elements => elements.map(el => { const r = el.getBoundingClientRect(); return { color:el.dataset.playerColor, width:r.width, height:r.height }; }))) {
        assert(target.width >= 43.5 && target.height >= 43.5, size + ': ' + target.color + ' swatch keeps a 44px touch target');
      }
      await page.locator('#tactics-new-player').click(); await resetScroll();
      const screenshot = 'outputs/drill-creator-' + size + '.png'; await page.screenshot({ path: screenshot });
      if (size === '1280x800') fs.copyFileSync(screenshot, 'outputs/drill-creator-desktop.png');
      if (size === '390x844') fs.copyFileSync(screenshot, 'outputs/drill-creator-mobile.png');

      const fieldBeforeFocus = await rect('#tactics-pitch-board');
      await reveal('#tactics-focus-field');
      await page.locator('#tactics-focus-field').click();
      assert.equal(await page.locator('.tactics-inspector').isVisible(), false, 'Field focus hides the inspector at ' + size);
      await reveal('#tactics-focus-field');
      await page.locator('#tactics-focus-field').scrollIntoViewIfNeeded();
      await inViewport('#tactics-focus-field', 'The control to restore the inspector');
      if (viewport.width >= 1000) {
        const focusedField = await fieldWithinCanvas('The focused field');
        assert(focusedField.width >= fieldBeforeFocus.width - 1, 'Field focus preserves usable field size at ' + size);
        await inViewport('#tactics-pitch-board', 'The complete focused field');
        for (const selector of ['.tactics-edit-tools','.tactics-sequence-actions']) assert((await rect(selector)).x >= focusedField.right, 'Focused controls stay beside the field: ' + selector);
        for (const selector of ['#tactics-mode-place','#tactics-play','#tactics-add-frame']) await inViewport(selector, 'Focused control');
        if (size === '1280x720') await page.screenshot({ path: 'outputs/drill-creator-focus-desktop.png' });
      }
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'Focused field has no horizontal overflow at ' + size);
      assert.deepEqual(await draft(), layoutDraft, 'Field focus does not alter the drill at ' + size);
      await page.locator('#tactics-focus-field').click();
      assert(await page.locator('.tactics-inspector').isVisible(), 'The inspector returns at ' + size);
      await resetScroll();

      await openPhases();
      assert.equal(await page.locator('#tactics-phases-toggle').getAttribute('aria-expanded'), 'true');
      await inViewport('#tactics-phase-popover', 'The open phase dropdown');
      assert(await page.locator('#tactics-frames').isVisible(), 'Opening the dropdown reveals phase thumbnails at ' + size);
      assert(await page.locator('#tactics-progress').isVisible(), 'Opening the dropdown reveals the scrubber at ' + size);
      await page.locator('#tactics-progress').scrollIntoViewIfNeeded(); await inViewport('#tactics-progress', 'The open playback scrubber');
      await page.locator('#tactics-phases-toggle').click();
      assert.equal(await page.locator('#tactics-phase-popover').isVisible(), false, 'The phase toggle closes its dropdown at ' + size);
      await openPhases(); await page.locator('#tactics-frame-0').click();
      assert.equal(await page.locator('#tactics-frame-0').getAttribute('aria-pressed'), 'true', 'The first thumbnail remains selectable in the dropdown');
      await openPhases(); await page.locator('#tactics-frame-4').click();
      assert.equal(await page.locator('#tactics-frame-4').getAttribute('aria-pressed'), 'true', 'The final thumbnail remains selectable in the dropdown');
      await openPhases(); await page.keyboard.press('Escape');
      assert.equal(await page.locator('#tactics-phase-popover').isVisible(), false, 'Escape closes the phase dropdown at ' + size);
      assert.equal(await page.locator('#tactics-phases-toggle').getAttribute('aria-expanded'), 'false');
      assert(await page.locator('#tactics-phases-toggle').evaluate(el => el === document.activeElement), 'Escape restores phase-toggle focus');
      assert.deepEqual(await draft(), layoutDraft, 'Opening, selecting and closing phases never changes the diagram at ' + size);
      await resetScroll();

      assert(await page.locator('.tactics-written').evaluate(el => el.contains(document.getElementById('library-drill-details')) && !document.querySelector('.tactics-inspector').contains(document.getElementById('tactics-phase-notes'))), 'Written drill details remain below the workspace while phase notes use their toolbar menu');
      const written = await rect('.tactics-written'), canvas = await rect('.tactics-field-column');
      assert(written.y >= canvas.bottom - 1, 'Written drill details follow the field at ' + size);
      await reveal('#tactics-phase-notes');
      assert(await page.locator('#tactics-phase-notes').isEditable(), 'The phase notes menu opens for editing at ' + size);
      await page.locator('#tactics-phase-notes').scrollIntoViewIfNeeded();
      await inViewport('#tactics-phase-notes', 'Open phase notes');
      assert.equal(await page.locator('#tactics-phase-notes').inputValue(), 'Keep the passing lane open.', 'Phase note text survives layout changes');
      await page.locator('#tactics-notes-menu > summary').press('Escape');
      assert.equal(await page.locator('#tactics-phase-notes').isVisible(), false, 'Escape closes phase notes');
      assert(await page.locator('#tactics-notes-menu > summary').evaluate(el => document.activeElement === el), 'Escape restores notes-toggle focus');
      await reveal('#tactics-phase-notes');
      await page.locator('#library-title').click();
      assert.equal(await page.locator('#tactics-phase-notes').isVisible(), false, 'Clicking outside closes phase notes');
      await reveal('#tactics-phase-notes');
      assert.equal(await page.locator('#tactics-phase-notes').inputValue(), 'Keep the passing lane open.', 'Closing and reopening retains phase note text');
      assert(await page.locator('#tactics-notes-menu > summary').evaluate(el => { const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)); }), 'The phase notes toggle remains unobscured at ' + size);
      await page.locator('#tactics-notes-menu > summary').click(); await resetScroll();

      // Written details remain reachable and editable after the space-saving layout closes them.
      await page.locator('#library-drill-details > summary').click(); await page.locator('#library-setup').click();
      const setup = await inViewport('#library-setup', 'The focused setup field'), header = await rect('.library-editor-header');
      assert(setup.y >= header.bottom - 1, 'The reopened setup field clears the sticky header at ' + size);
      assert(await page.locator('#library-setup').evaluate(el => document.activeElement === el), 'Reopened details can receive focus at ' + size);
      await inViewport('#library-cancel', 'Back with details open'); await inViewport('#library-save', 'Save with details open');
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'Open details do not cause horizontal overflow at ' + size);
      await page.locator('#library-drill-details > summary').click(); await resetScroll();
    }
    assert.deepEqual(await draft(), layoutDraft, 'Viewport, palette, inspector and written-details checks never change the diagram');
    await page.setViewportSize({ width: 1440, height: 1000 });
    // A curved gesture retains intermediate points and moves as one annotation.
    const beforeCurve=await draft();
    await page.locator('#tactics-draw-arrow').click();
    assert.equal(await page.locator('#tactics-draw-arrow').getAttribute('aria-label'),'Draw curved arrow');
    await page.locator('#tactics-pitch-board').scrollIntoViewIfNeeded();
    const curveStart=await screen({x:15,y:35});await page.mouse.move(curveStart.x,curveStart.y);await page.mouse.down();
    for(const point of [{x:30,y:12},{x:50,y:10},{x:68,y:25},{x:78,y:38}]){const at=await screen(point);await page.mouse.move(at.x,at.y,{steps:6});}
    await page.mouse.up();await page.locator('#tactics-draw-arrow').click();
    const curved=(await draft()).frames[4].arrows.at(-1),curveId=curved.id;
    assert(curved.points?.length>1&&curved.points.length<=32,'Freehand gesture stores bounded intermediate points');
    const curveGroup=page.locator('[data-tactics-arrow="'+curveId+'"]'),curvePath=curveGroup.locator('path[stroke]:not([stroke="transparent"])');
    assert.match(await curvePath.getAttribute('d'),/ Q/,'Freehand route is visibly curved');
    assert.equal(await curveGroup.locator('polygon').count(),1,'Curve ends in an arrowhead');
    await page.locator('#tactics-undo').click();assert.deepEqual(await draft(),beforeCurve,'Entire freehand stroke is one undo');
    await page.locator('#tactics-redo').click();assert.deepEqual((await draft()).frames[4].arrows.at(-1),curved,'Redo restores the exact curve');
    const middleCurve=await curvePath.evaluate(path=>{const point=path.getPointAtLength(path.getTotalLength()/2);return {x:point.x/10,y:point.y/6.5};});
    await drag(middleCurve,{x:middleCurve.x+4,y:middleCurve.y+3});
    await page.locator('#tactics-pitch-board').focus();await page.keyboard.press('ArrowRight');
    const translatedCurve=(await draft()).frames[4].arrows.find(value=>value.id===curveId);
    closeTo(translatedCurve.x1-curved.x1,5,'Pointer and keyboard translate the curve start');closeTo(translatedCurve.y2-curved.y2,3,'Translation preserves curve end offset');
    assert.equal(translatedCurve.points.length,curved.points.length);
    translatedCurve.points.forEach((point,index)=>{closeTo(point.x-curved.points[index].x,5,'Each curve point moves horizontally');closeTo(point.y-curved.points[index].y,3,'Each curve point moves vertically');});
    await resetScroll();await page.screenshot({path:'outputs/curved-draw-builder.png'});
    await reveal('#tactics-shape-add-rect'); await page.locator('#tactics-shape-add-rect').click();
    const box = (await draft()).items.at(-1), boxId = box.id, beforeResize = await draft();
    assert.equal(box.kind, 'zone'); assert.equal(box.zone.shape, 'rect'); assert.equal(box.zone.outline, true);
    const boxPosition = beforeResize.frames[4].positions.find(p => p.id === boxId);
    const corner = { x: boxPosition.x + box.zone.width / 2, y: boxPosition.y + box.zone.height / 2 };
    await drag(corner, { x: corner.x + 6, y: corner.y + 4 });
    const resizedBox = (await draft()).items.find(item => item.id === boxId);
    assert(resizedBox.zone.width > box.zone.width && resizedBox.zone.height > box.zone.height, 'Dragging a box corner resizes both dimensions');
    await page.locator('#tactics-undo').click(); assert.deepEqual(await draft(), beforeResize, 'Box corner resize is one undo');
    await page.locator('[data-box-resize="' + boxId + '"][role="button"]').focus(); await page.keyboard.press('ArrowRight');
    assert.equal((await draft()).items.find(item => item.id === boxId).zone.width, box.zone.width + 2, 'Keyboard handle resizes the box');
    await page.getByRole('button', {name:'Rotate right 15 degrees'}).click();
    assert.equal((await draft()).frames[4].positions.find(p=>p.id===boxId).rotation,15);
    assert.equal(await page.locator('[data-zone="'+boxId+'"] rect').first().getAttribute('transform'),'rotate(15)');
    const previewAngle=await page.evaluate(id=>{
      const drill=CoachTactics.libraryDiagram();
      const end=drill.frames.slice(0,4).reduce((n,f)=>n+f.duration,0);
      const time=end-drill.frames[3].duration/2;
      return CoachTactics.previewAt(drill,time).image.querySelector('[data-zone="'+id+'"] rect').getAttribute('transform');
    },boxId);
    assert.equal(previewAngle,'rotate(7.5)','The viewer turns the zone between saved phases');
    const playerBeforeTools = (await draft()).frames[4].positions.find(p => p.id === firstPlayer), countBeforeTools = (await draft()).items.length;
    await page.locator('#tactics-item').selectOption(firstPlayer);
    for (const control of ['#tactics-body-direction','#tactics-cover-shadow']) { await reveal(control); await page.locator(control).check(); }
    assert.equal((await draft()).items.length, countBeforeTools, 'Player settings never create another player');
    assert.equal(await page.locator('#tactics-add-body,#tactics-add-shadow').count(),0,'Body and shadow are player settings, not add-piece tools');
    assert.equal(await page.locator('#tactics-equipment').count(), 0, 'One-click Goal replaces the one-item equipment menu');
    assert(await page.locator('#tactics-add-goal').isVisible());
    assert(await page.locator('#tactics-pitch-board [data-body-direction]').count()>0,'Body direction stays visible on the field');
    assert.equal((await draft()).frames[4].positions.find(p => p.id === firstPlayer).facing, 0);
    const shadow = page.locator('#tactics-pitch-board [data-cover-shadow="' + firstPlayer + '"] path'), shadowBefore = await shadow.getAttribute('transform');
    await drag(playerBeforeTools, { x: playerBeforeTools.x + 4, y: playerBeforeTools.y + 3 });
    const movedWithShadow = (await draft()).frames[4].positions.find(p => p.id === firstPlayer);
    closeTo(movedWithShadow.x, playerBeforeTools.x + 4, 'Player with attached shadow moves');
    assert.deepEqual(movedWithShadow.shadow, { length: 25, width: 20 });
    assert.notEqual(await shadow.getAttribute('transform'), shadowBefore, 'Cover shadow follows its player');
    await reveal('#tactics-vision'); await page.locator('#tactics-vision').check();
    for(let i=0;i<15;i++)await page.locator('[data-overlay-handle=vision][role=slider]').press('ArrowUp');
    assert.equal(await page.locator('#tactics-facing,#tactics-face-ball,#tactics-facing-compass,#tactics-vision-angle,#tactics-shadow-width').count(),0,'Overlay adjustment stays on the diagram');
    const beforeOverlayDrag=await draft(),vh=page.locator('[data-overlay-handle=vision][role=slider]');
    await vh.scrollIntoViewIfNeeded();const hb=await vh.boundingBox();await page.mouse.move(hb.x+hb.width/2,hb.y+hb.height/2);await page.mouse.down();await page.mouse.move(hb.x+hb.width/2+35,hb.y+hb.height/2+25,{steps:5});await page.mouse.up();
    assert.notDeepEqual(await draft(),beforeOverlayDrag,'On-field distance handle changes the player overlay');
    await page.locator('#tactics-undo').click();assert.deepEqual(await draft(),beforeOverlayDrag,'Overlay drag is one undo operation');

    assert.deepEqual((await draft()).frames[4].positions.find(p => p.id === firstPlayer).vision, { angle:150, length:35 });
    assert.equal(await page.locator('#tactics-pitch-board [data-player-vision]').count(), 1);
    await reveal('#tactics-item'); await page.locator('#tactics-item').selectOption(boxId);
    for (const shape of ['triangle','diamond']) { await reveal('#tactics-zone-shape'); await page.locator('#tactics-zone-shape').selectOption(shape); assert.equal(await page.locator('#tactics-pitch-board [data-zone="' + boxId + '"] polygon').count(),1); }
    const layers = await page.locator('#tactics-pitch-board [data-tactics-item]').evaluateAll(nodes => nodes.map(n => n.dataset.tacticsItem));
    const pieces = (await draft()).items;
    for (const cone of pieces.filter(i => i.kind === 'cone')) for (const player of pieces.filter(i => ['home','away'].includes(i.kind))) assert(layers.indexOf(player.id) > layers.indexOf(cone.id), 'Players render above cones');
    await reveal('#tactics-pitch'); await page.locator('#tactics-pitch').selectOption('blank');
    assert.equal(await page.locator('#tactics-pitch-board [data-field-boundary]').count(), 1, 'Blank training field retains its boundary');
    assert.equal(await page.locator('#tactics-pitch-board [data-field-view="blank"] > rect').first().getAttribute('fill'), '#abc69d', 'Blank training field retains green turf');
    const beforeSave = await draft();
    await page.locator('#library-save').click();
    await page.waitForFunction(() => !CoachLibrary.isBusy() && !CoachLibrary.isDirty());
    const saved = await page.evaluate(() => toolCalls.filter(c => c.operation === 'save').at(-1).payload.diagram);
    assert.deepEqual(saved, beforeSave, 'One drill save contains every colour and drawn arrow');
    const { validateDiagram } = await import('../private-attendance/tactics-validation.mjs');
    assert.deepEqual(validateDiagram(saved), saved, 'The persisted tools pass production validation unchanged');
    await page.locator('#library-cancel').click(); await page.locator('#library-list').getByRole('button', { name: 'Edit drill', exact: true }).click();
    assert.deepEqual(await draft(), saved, 'Reopening restores colours and arrows exactly');
    assert.equal((await draft()).items.find(item => item.id === boxId).zone.outline, true, 'Saving and reopening preserves the outlined box');
    assert.equal(await page.locator('[data-tactics-arrow]').count() >= 2, true, 'Saved arrows render when reopened');
    assert.deepEqual((await draft()).frames[4].arrows.find(value=>value.id===curveId),translatedCurve,'Saving and reopening retain the freehand points exactly');
    await page.locator('#library-form').screenshot({ path: 'outputs/coach-drill-tools-desktop.png' });
    await page.setViewportSize({ width: 390, height: 844 });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'Focused creator fits a phone');
    await page.waitForFunction(() => document.getElementById('tactics-pitch-board').dataset.orientation === 'tall');
    await reveal('#tactics-device-view');
    await page.locator('#tactics-device-view').selectOption('wide');
    assert.equal(await page.locator('#tactics-pitch-board').getAttribute('data-orientation'), 'wide');
    await page.locator('#tactics-device-view').selectOption('auto');
    assert.deepEqual(await draft(), saved, 'Mobile orientation preserves every saved piece and phase');
    await page.locator('#tactics-device-view').press('Escape');

    await page.locator('#tactics-new-player').click();
    assert(await page.locator('[data-player-color="white"]').isVisible(), 'All colours remain available on a phone');
    await page.locator('#library-form').screenshot({ path: 'outputs/coach-drill-tools-mobile.png' });
    assert.deepEqual(errors, []); assert.deepEqual(networkErrors, []);
    assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0, 'Private drill data remains out of browser storage');
    await context.close();
    console.log('Focused drill tools: six colours, remembered colour, recolouring, arrow drawing/editing/moving/deletion, touch cancellation, keyboard arrows, undo/redo and saved round-trip passed. Mock data only.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });

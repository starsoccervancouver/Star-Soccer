/* Pitch geometry and input checks use only fictional records and intercepted local assets. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright');

async function checkStepLoop(context, origin) {
  const page = await context.newPage();
  try {
    await page.clock.install({time:new Date('2026-01-01T12:00:00Z')});
    await page.clock.pauseAt(new Date('2026-01-01T12:00:01Z'));
    await page.goto(origin + '/workspace');
    const diagram = {
      schemaVersion:1, pitch:'full', items:[{id:'ball',kind:'ball',label:''},{id:'defender',kind:'away',label:'4'}],
      frames:[10,35,75,95].map((x,index) => ({
        id:'step' + index, title:['Set up','Pass across','Finish','Reset'][index],
        notes:index === 1 ? 'Keep the pass on the ground.' : '', duration:.8,
        positions:[{id:'ball', x, y:50},{id:'defender',x:55,y:35,facing:index*40,shadow:{length:25,width:20}}]
      }))
    };
    assert(await page.evaluate(diagram => {
      window.dispatchEvent(new CustomEvent('coach:context', {detail:{
        profile:{email:'loop@example.test',role:'owner',sessionVersion:1}, tab:'library', selected:'', sessions:[]
      }}));
      return CoachTactics.showDiagram(diagram, 'Pass and finish');
    }, diagram));
    const view = page.locator('#tactics-presentation'), loop = view.locator('#presentation-loop-step');
    const pick = view.getByRole('combobox',{name:'Choose a step'});
    const slider = view.getByRole('slider', {name:'Playback position', exact:true});
    const speed = view.getByRole('combobox', {name:'Playback speed', exact:true});
    assert.equal(await speed.inputValue(), '1');
    assert.match(await speed.locator('option:checked').innerText(), /^1(?:\.0)?× \(default\)$/);
    assert.deepEqual(await speed.locator('option').evaluateAll(options => options.map(option => Number(option.value))), [.5,.75,1,1.25,1.5,2]);
    const play = view.getByRole('button', {name:'Play', exact:true});
    const pause = view.getByRole('button', {name:'Pause', exact:true});
    const ballX = () => view.locator('[data-preview-piece="ball"]').evaluate(ball => ball.transform.baseVal.consolidate().matrix.e);
    const click = control => control.evaluate(button => button.click());
    const samplePositions = async () => {
      const positions = [await ballX()];
      for (let i = 0; i < 36; i++) {
        await page.clock.runFor(80);
        positions.push(await ballX());
      }
      return positions;
    };
    assert(await play.isEnabled() && await pause.isDisabled());
    await play.focus();
    await page.keyboard.press('Enter');
    assert(await play.isDisabled() && await pause.isEnabled());
    assert(await pause.evaluate(el => el === document.activeElement));
    await page.clock.runFor(400);
    await page.keyboard.press('Space');
    const paused = await ballX();
    const pausedTime = Number(await slider.inputValue());
    assert(pausedTime >= .44 && pausedTime <= .51, 'The default advances about 0.50 drill seconds in 0.40 real seconds: ' + pausedTime);
    assert(paused > 100 && paused < 350);
    assert(await play.evaluate(el => el === document.activeElement));
    await speed.selectOption('0.5');
    await page.clock.runFor(900);
    assert.equal(await ballX(), paused, 'Pause holds the exact pose');
    assert(await pause.isDisabled() && Number(await slider.inputValue()) === pausedTime, 'Selecting a slower rate while paused keeps the same time');
    await play.focus();
    await page.keyboard.press('Enter');
    await page.clock.runFor(320);
    assert(await ballX() > paused, 'Play continues from the paused pose');
    const slowTime = Number(await slider.inputValue()), slowPose = await ballX();
    assert(Math.abs(slowTime - pausedTime - .20) < .03, 'Half of normal speed advances about 0.20 drill seconds in 0.32 real seconds');
    await speed.selectOption('2');
    assert.equal(await ballX(), slowPose);
    assert(await pause.isEnabled() && Number(await slider.inputValue()) === slowTime, 'A speed change mid-pass preserves playback and the current time');
    const pitch = await view.locator('.presentation-stage').boundingBox();
    await page.mouse.move(pitch.x + pitch.width / 2, pitch.y + pitch.height / 2);
    await page.mouse.down();
    const mouseDownPose = await ballX();
    await page.clock.runFor(480);
    const fastTime = Number(await slider.inputValue());
    assert(Math.abs(fastTime - slowTime - 1.2) < .12, 'Double normal speed advances about 1.2 drill seconds in 0.48 real seconds: ' + (fastTime - slowTime));
    assert(await ballX() > mouseDownPose, 'A new frame is drawn while the pointer is held');
    await page.mouse.up();
    assert(await pause.isDisabled(), 'Releasing on the animated pitch pauses playback');
    const pitchPause = await ballX();
    await page.clock.runFor(1000);
    assert.equal(await ballX(), pitchPause);
    const clickPitch = () => page.mouse.click(pitch.x + pitch.width / 2, pitch.y + pitch.height / 2);
    await clickPitch();
    assert(await pause.isEnabled(), 'A second pitch click resumes playback');
    assert.equal(await ballX(), pitchPause, 'The first resumed pose matches the held pose exactly');
    await page.clock.runFor(100);
    assert(await ballX() > pitchPause, 'The ball continues along the same pass');
    await pick.selectOption('1');
    await speed.selectOption('1');
    await click(loop);
    assert.equal(await loop.getAttribute('aria-pressed'),'true');
    assert.equal(await loop.textContent(),'Stop loop');
    const positions = await samplePositions();
    const defender = view.locator('[data-preview-piece="defender"]');
    const facing = Number(await defender.locator('[data-facing]').getAttribute('data-facing'));
    assert(facing > 40 && facing <= 80, 'Body shape follows the selected movement');
    assert(await defender.locator('[data-body-direction]').isVisible());
    assert(await view.locator('[data-cover-shadow="defender"] path').isVisible());
    assert.equal(positions[0],350);
    assert(positions.every(x => x >= 350 && x <= 750), 'Only the selected pass is shown');
    assert(Math.abs(positions[4] - 550) < 40, 'At normal speed a looping 0.8-second pass is halfway across after 0.32 real seconds');
    assert.equal(positions[9],750,'The ball reaches the destination before the movement repeats');
    assert(positions.filter((x,i) => i && positions[i-1] - x > 150).length >= 2, 'The selected movement starts again at least twice');
    assert.equal(await pick.inputValue(),'1');
    assert.equal(await view.locator('.presentation-phase strong').innerText(),'Pass across');
    assert.equal(await view.locator('.presentation-phase p').innerText(),'Keep the pass on the ground.');
    await clickPitch();
    const pausedLoop = await ballX();
    await page.clock.runFor(1200);
    assert.equal(await ballX(), pausedLoop);
    await clickPitch();
    assert.equal(await loop.getAttribute('aria-pressed'),'true', 'A second pitch click resumes the selected step loop');
    assert.equal(await ballX(), pausedLoop, 'The loop continues from its exact held position');
    await page.clock.runFor(1200);
    assert.equal(await pick.inputValue(), '1', 'Resuming the loop keeps it on the same step');
    const stopped = await ballX();
    await click(loop);
    assert.equal(await loop.getAttribute('aria-pressed'),'false');
    await page.clock.runFor(1200);
    assert.equal(await ballX(),stopped,'Stopping the loop holds the displayed position');
    await click(view.getByRole('button',{name:'Play',exact:true}));
    await page.clock.runFor(900);
    assert.notEqual(await pick.inputValue(),'1','Ordinary playback advances beyond the selected step');

    await pick.selectOption('1');
    await click(loop);
    await page.clock.runFor(768); // 0.96s of drill time, partway through the 0.25s end hold.
    assert.equal(await ballX(), 750);
    await speed.selectOption('0.5');
    assert.equal(await ballX(), 750);
    assert.equal(await loop.getAttribute('aria-pressed'), 'true');
    await page.clock.runFor(288);
    assert(await ballX() < 450, 'Changing speed during a loop hold preserves the elapsed part of the hold');
    assert.equal(await pick.inputValue(), '1');
    await speed.selectOption('1');

    // Scrub backward out of a running step loop and continue from the selected pose.
    await pick.selectOption('2');
    await click(loop);
    const track = await slider.boundingBox();
    const trackY = track.y + track.height / 2;
    await page.mouse.move(track.x + track.width * 2 / 3, trackY);
    await page.mouse.down();
    await page.mouse.move(track.x + track.width / 2, trackY, {steps:6});
    await page.mouse.up();
    const selectedTime = Number(await slider.inputValue()), selectedX = await ballX();
    assert(Math.abs(selectedTime - 1.2) < .07, 'The drag selects a moment near the midpoint: ' + selectedTime);
    const expectedX = 350 + (750 - 350) * (selectedTime - .8) / .8;
    assert(Math.abs(selectedX - expectedX) < 1, 'The ball matches the selected time within the second step');
    assert.equal(await pick.inputValue(), '1');
    assert.equal(await loop.getAttribute('aria-pressed'), 'false');
    assert(await pause.isDisabled());
    await page.clock.runFor(600);
    assert.equal(Number(await slider.inputValue()), selectedTime);
    assert.equal(await ballX(), selectedX, 'The chosen moment stays paused after releasing the slider');
    await clickPitch();
    assert.equal(await ballX(), selectedX, 'Tapping the field begins on the scrubbed pose');
    await page.clock.runFor(500);
    assert(Number(await slider.inputValue()) > 1.6 && await ballX() > 750);
    assert.equal(await pick.inputValue(), '2', 'Resumed playback continues beyond the scrubbed step');
    await slider.press('Home');
    assert(await pause.isDisabled() && Number(await slider.inputValue()) === 0);
    assert.equal(await ballX(), 100);
    await slider.press('ArrowRight');
    assert.equal(Number(await slider.inputValue()), .01, 'Arrow keys on the slider seek by hundredths of a second');
    assert.equal(await pick.inputValue(), '0');
    await slider.press('ArrowLeft');
    assert.equal(Number(await slider.inputValue()), 0);
    await slider.press('End');
    assert(Math.abs(Number(await slider.inputValue()) - 2.4) < .001);
    assert.equal(await ballX(), 950);
    assert.equal(await pick.inputValue(), '3', 'The end of the slider selects the finishing pose');

    await pick.selectOption('1');
    await page.emulateMedia({reducedMotion:'reduce'});
    await click(loop);
    await page.clock.runFor(240);
    await clickPitch();
    await page.clock.runFor(900);
    assert.equal(await ballX(), 350);
    await clickPitch();
    await page.clock.runFor(240);
    assert.equal(await ballX(), 750, 'Reduced motion resumes the time already spent in the held step');
    await pick.selectOption('1');
    await click(loop);
    const stills = [...new Set(await samplePositions())].sort((a,b) => a-b);
    assert.deepEqual(stills,[350,750],'Reduced motion alternates the two saved poses');
    await slider.evaluate(input => { input.value = '1.35'; input.dispatchEvent(new Event('input', {bubbles:true})); });
    assert.equal(await ballX(), 350, 'With reduced motion, seeking holds the step pose');
    await clickPitch();
    await page.clock.runFor(120);
    assert.equal(await ballX(), 350);
    assert(Number(await slider.inputValue()) > 1.4, 'Reduced motion advances the timeline while the pose stays still');
    await page.clock.runFor(200);
    assert.equal(await ballX(), 750, 'Reduced motion advances at the next step after the selected time');
    await pick.selectOption('0');
    assert.equal(await loop.getAttribute('aria-pressed'),'false');
    await click(loop);
    await click(view.locator('#presentation-next'));
    assert.equal(await pick.inputValue(),'1');
    assert.equal(await loop.getAttribute('aria-pressed'),'false','Next step exits the loop');
    await click(loop);
    await click(view.getByRole('button',{name:'Play drill',exact:true}));
    assert.equal(await loop.getAttribute('aria-pressed'),'false');
    await page.clock.runFor(900);
    assert.notEqual(await pick.inputValue(),'1','Play drill exits the loop and advances');
    await pick.selectOption('1');
    await click(loop);
    await page.evaluate(() => {
      Object.defineProperty(document,'hidden',{configurable:true,value:true});
      document.dispatchEvent(new Event('visibilitychange'));
      delete document.hidden;
    });
    assert.equal(await loop.getAttribute('aria-pressed'),'false','Leaving player view in the background stops the loop');
    await pick.selectOption('3');
    assert(await loop.isDisabled(),'The final pose has no outgoing movement');
  } finally { await page.close(); }
}

(async () => {
  const origin = 'https://pitch-geometry.example.test', assets = {};
  const styles = ['workspace', 'workspace-session', 'workspace-tactics', 'workspace-library'];
  for (const name of styles) assets['/' + name + '.css'] = { type: 'text/css', body: fs.readFileSync('private-attendance/web/' + name + '.css', 'utf8') };
  for (const name of ['workspace-tactics', 'workspace-library']) assets['/' + name + '.js'] = { type: 'text/javascript', body: fs.readFileSync('private-attendance/web/' + name + '.js', 'utf8') };
  for (const [name, file] of [['manrope', 'manrope-normal-latin'], ['instrument-serif', 'instrument-serif-italic-latin']]) assets['/workspace/assets/' + name + '.woff2'] = { type: 'font/woff2', body: fs.readFileSync('fonts/' + file + '.woff2') };
  assets['/workspace'] = { type: 'text/html', body: '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' + styles.map(name => '<link rel="stylesheet" href="/' + name + '.css">').join('') + '<script defer src="/workspace-tactics.js"></script><script defer src="/workspace-library.js"></script></head><body><main><details id="tactics-disclosure"><summary>Tactics</summary><section id="tactics-board-tools"></section></details><section id="coach-drill-library"></section><section id="standalone-drill-library"></section></main></body></html>' };
  const source = {
    schemaVersion: 1, pitch: 'half',
    items: [{ id: 'player', kind: 'home', label: '1' }, { id: 'ball', kind: 'ball', label: '' }, { id: 'zone', kind: 'zone', label: '', zone: { shape: 'rect', width: 20, height: 15, color: 'blue' } }],
    frames: [
      { id: 'start', title: 'Start', duration: 3, positions: [{ id: 'player', x: 20, y: 25, facing: 90, vision: { length: 20, angle: 90 }, shadow: { length: 25, width: 20 }, curve: 15 }, { id: 'ball', x: 30, y: 60 }, { id: 'zone', x: 75, y: 80 }], arrows: [{ id: 'arrow', x1: 15, y1: 85, x2: 45, y2: 85, color: 'charcoal' }] },
      { id: 'end', title: 'End', duration: 3, positions: [{ id: 'player', x: 70, y: 70, facing: 120, vision: { length: 20, angle: 90 }, shadow: { length: 25, width: 20 } }, { id: 'ball', x: 50, y: 30 }, { id: 'zone', x: 75, y: 80 }] }
    ]
  };
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } }), errors = [], requests = [];
    await context.route('**/*', route => {
      const url = new URL(route.request().url()), asset = assets[url.pathname];
      if (url.origin !== origin || !asset) { requests.push(url.href); return route.abort(); }
      return route.fulfill({ status: 200, contentType: asset.type, body: asset.body });
    });
    await context.addInitScript(() => {
      window.CoachClub = { name: 'Fictional Club', timeZone: 'America/Vancouver' };
      window.addEventListener('coach:library-request', event => { if (event.detail.operation === 'list') event.detail.resolve({ drills: [] }); else event.detail.reject(Error('Unexpected write')); });
    });
    const page = await context.newPage(); page.setDefaultTimeout(7000); page.on('pageerror', error => errors.push(error.message));
    const board = page.locator('#tactics-pitch-board');
    const draft = () => page.evaluate(() => CoachTactics.libraryDiagram());
    const open = diagram => page.evaluate(diagram => CoachTactics.openLibrary({ host: document.getElementById('library-diagram-editor'), title: 'Fictional geometry drill', diagram }), diagram);
    const screen = point => board.evaluate((board, point) => {
      const surface = board.querySelector('[data-field-view] > rect'), p = board.createSVGPoint();
      p.x = point.x * Number(surface.getAttribute('width')) / 100; p.y = point.y * Number(surface.getAttribute('height')) / 100;
      const result = p.matrixTransform(board.querySelector('[data-camera-scene]').getScreenCTM()); return { x: result.x, y: result.y };
    }, point);
    const drag = async (from, to) => { await board.scrollIntoViewIfNeeded(); const a = await screen(from), b = await screen(to); await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 8 }); await page.mouse.up(); };
    const close = (actual, expected, message) => assert(Math.abs(actual - expected) < .35, message + ': ' + actual);
    await page.goto(origin + '/workspace');
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('coach:context', { detail: { profile: { email: 'geometry@example.test', name: 'Fictional Coach', role: 'owner', sessionVersion: 1 }, tab: 'library', session: null, selected: '', sessions: [], notes: [], busy: false } })));
    await page.locator('#library-new').click();
    await open(source);
    assert.deepEqual(await draft(), source, 'Opening a saved half field retains its normalized content exactly');
    const dimensions = { full: [1000, 650], half: [500, 650], 'facing-goal': [650, 500], 'away-from-goal': [650, 500], blank: [1000, 650] };
    for (const [pitch, [width, height]] of Object.entries(dimensions)) {
      await page.locator('#tactics-pitch').selectOption(pitch);
      for (const orientation of ['auto', 'wide', 'tall']) {
        await page.locator('#tactics-device-view').selectOption(orientation);
        const geometry = await board.evaluate(board => {
          const surface = board.querySelector('[data-field-view] > rect'), boundary = board.querySelector('[data-field-boundary]'), player = board.querySelector('[data-tactics-item="player"]').transform.baseVal.consolidate().matrix;
          const zone = board.querySelector('[data-zone="zone"] rect'), arrow = board.querySelector('[data-tactics-arrow="arrow"] line'), box = board.viewBox.baseVal;
          return { surface: [Number(surface.getAttribute('width')), Number(surface.getAttribute('height'))], boundary: [Number(boundary.getAttribute('width')), Number(boundary.getAttribute('height'))], view: [box.width, box.height], player: [player.e, player.f], zone: [Number(zone.getAttribute('width')), Number(zone.getAttribute('height'))], arrow: [Number(arrow.getAttribute('x1')), Number(arrow.getAttribute('y1')), Number(arrow.getAttribute('x2')), Number(arrow.getAttribute('y2'))], overlays: [...board.querySelectorAll('[data-player-vision],[data-cover-shadow]')].map(el => el.getAttribute('viewBox')) };
        });
        assert.deepEqual(geometry.surface, [width, height], pitch + ' logical dimensions');
        assert.deepEqual(geometry.boundary, [width - 50, height - 50], pitch + ' boundary follows the surface');
        const rotated = orientation === 'wide' && width < height || orientation === 'tall' && width > height;
        close(geometry.view[0], (rotated ? height : width) + 44, pitch + ' orientation width'); close(geometry.view[1], (rotated ? width : height) + 44, pitch + ' orientation height');
        assert.deepEqual(geometry.player, [width * .2, height * .25]);
        assert.deepEqual(geometry.zone, [width * .2, height * .15]);
        assert.deepEqual(geometry.arrow, [width * .15, height * .85, width * .45, height * .85]);
        assert.deepEqual(geometry.overlays, ['0 0 ' + width + ' ' + height, '0 0 ' + width + ' ' + height]);
        assert.deepEqual(await draft(), { ...source, pitch }, 'Orientation and pitch selection preserve every normalized item, phase and route');
      }
      const preview = await page.evaluate(content => {
        const image = CoachTactics.preview(content), p = image.querySelector('[data-preview-piece="player"]').transform.baseVal.consolidate().matrix;
        return { viewBox: image.getAttribute('viewBox'), player: [p.e, p.f], overlays: [...image.querySelectorAll('[data-player-vision],[data-cover-shadow]')].map(el => el.getAttribute('viewBox')) };
      }, { ...source, pitch });
      assert.equal(preview.viewBox, '0 0 ' + width + ' ' + height);
      assert.deepEqual(preview.player, [width * .2, height * .25]);
      assert.deepEqual(preview.overlays, ['0 0 ' + width + ' ' + height, '0 0 ' + width + ' ' + height]);
    }
    // Preview playback uses the saved pitch even while another type is being edited.
    const previewWhileBlank = await page.evaluate(content => CoachTactics.previewAt(content, 1.25).image.outerHTML, source);
    await open(source);
    assert.equal(await page.evaluate(content => CoachTactics.previewAt(content, 1.25).image.outerHTML, source), previewWhileBlank);
    for (const [pitch, orientation] of [['half', 'wide'], ['half', 'tall'], ['facing-goal', 'wide'], ['away-from-goal', 'tall']]) {
      await open({ ...source, pitch }); await page.locator('#tactics-device-view').selectOption(orientation);
      await drag({ x: 20, y: 25 }, { x: 32, y: 40 });
      const moved = (await draft()).frames[0].positions[0]; close(moved.x, 32, pitch + ' drag x'); close(moved.y, 40, pitch + ' drag y');
      await page.locator('#tactics-undo').click(); assert.deepEqual(await draft(), { ...source, pitch });
      await page.locator('#tactics-item').selectOption('player');
      const before = await screen({ x: 20, y: 25 }); await board.press('ArrowRight');
      const movedByKey = (await draft()).frames[0].positions[0], after = await screen(movedByKey);
      assert(after.x > before.x, pitch + ' keyboard right moves right in the displayed orientation'); close(after.y, before.y, pitch + ' keyboard right preserves screen height');
    }
    await open(source); await page.locator('#tactics-device-view').selectOption('tall'); await page.locator('#tactics-item').selectOption('player');
    await drag({ x: 40, y: 25 }, { x: 50, y: 25 });
    assert.equal((await draft()).frames[0].positions[0].vision.length, 30, 'Half-field overlay drag matches the rendered normalized radius');
    await page.locator('#tactics-undo').click(); assert.deepEqual(await draft(), source);
    await page.locator('#tactics-view-menu > summary').click(); await page.locator('#tactics-grid').click(); await page.locator('#tactics-lanes').click();
    const guides = await board.evaluate(board => [...board.querySelectorAll('[data-tactics-grid],[data-tactics-lanes]')].map(el => { const box = el.getBBox(); return { x: box.x, y: box.y, right: box.x + box.width, bottom: box.y + box.height }; }));
    for (const guide of guides) assert(guide.x >= 25 && guide.y >= 25 && guide.right <= 475 && guide.bottom <= 625, 'Half-field guides stay within its shortened boundary');
    // Full-field camera modes remain views of unchanged full-field coordinates.
    await open({ ...source, pitch: 'full' }); await page.locator('#tactics-device-view').selectOption('wide');
    for (const mode of ['left-half', 'right-half', 'facing-goal', 'away-from-goal']) {
      await page.locator('#tactics-camera').selectOption(mode);
      const result = await board.evaluate(board => { const box = board.viewBox.baseVal, p = board.querySelector('[data-tactics-item="player"]').transform.baseVal.consolidate().matrix; return { width: box.width, height: box.height, player: [p.e, p.f] }; });
      const end = mode.endsWith('goal'); close(result.width, end ? 694 : 544, 'Full-field camera width'); close(result.height, end ? 544 : 694, 'Full-field camera height'); assert.deepEqual(result.player, [200, 162.5]);
      assert.deepEqual(await draft(), { ...source, pitch: 'full' });
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await open(source);
    if (!await page.locator('#tactics-device-view').isVisible()) await page.locator('#tactics-view-menu > summary').click();
    await page.locator('#tactics-device-view').selectOption('auto');
    assert.equal(await board.getAttribute('data-orientation'), 'tall', 'Native half field stays upright on mobile');
    await page.locator('#tactics-device-view').selectOption('wide'); assert.equal(await board.getAttribute('data-orientation'), 'wide');
    await page.locator('#tactics-view-menu > summary').click();
    const show = page.getByRole('button', {name:'Show players', exact:true}), screenView = page.locator('#tactics-presentation');
    await page.locator('#tactics-item').selectOption('player');
    await show.click();
    assert(await screenView.getByRole('button', {name:'Next drill', exact:true}).isHidden(), 'A standalone diagram only has step navigation');
    assert(await screenView.getByRole('button', {name:'Previous drill', exact:true}).isHidden());
    assert(await screenView.getByRole('combobox', {name:'Choose a drill', exact:true}).isHidden());
    const stepPicker = screenView.getByRole('combobox', {name:'Choose a step', exact:true});
    assert.deepEqual(await stepPicker.locator('option').allTextContents(), ['1. Start','2. End']);
    await screenView.getByRole('button', {name:'Next', exact:true}).click();
    await screenView.getByText('Step 2 of 2').waitFor();
    assert.equal(await stepPicker.inputValue(), '1');
    assert(await screenView.getByRole('button',{name:'Replay'}).isVisible());
    await page.keyboard.press('ArrowLeft'); await screenView.getByText('Step 1 of 2').waitFor();
    for (const [width,height] of [[320,568],[390,844],[844,390],[1365,768]]) {
      await page.setViewportSize({width,height});
      await page.waitForFunction(() => {
        const s=document.querySelector('.presentation-stage'), svg=s.firstElementChild.viewBox.baseVal;
        return (svg.width>svg.height)===(s.clientWidth>s.clientHeight);
      });
      const box = await screenView.boundingBox();
      const layoutWidth = await page.evaluate(() => document.documentElement.getBoundingClientRect().width);
      assert(box.x===0 && box.y===0 && box.width===layoutWidth && box.height===height, 'Presentation fills the viewport area beside the reserved scrollbar');
      const [pitchBounds,stageBounds]=await screenView.locator('.presentation-stage').evaluate(el=>
        [el.querySelector('[data-field-view]'),el].map(n=>n.getBoundingClientRect().toJSON()));
      assert(pitchBounds.width<=stageBounds.width+1 && pitchBounds.height<=stageBounds.height+1);
      assert(pitchBounds.width>=stageBounds.width-1 || pitchBounds.height>=stageBounds.height-1,'The whole pitch fits edge to edge on one axis');
      for(const b of await screenView.getByRole('button').all()){
        const rect=await b.boundingBox();
        assert(rect.width>=44 && rect.height>=44 && rect.x>=0 && rect.y>=0 && rect.x+rect.width<=width+1 && rect.y+rect.height<=height+1);
      }
    }
    // Reduced-motion playback holds the phase in place until the next step.
    await page.emulateMedia({reducedMotion:'reduce'});
    const physicalPosition=()=>screenView.locator('[data-preview-piece="player"]').getAttribute('transform');
    const initialPosition=await physicalPosition(); await screenView.getByRole('button',{name:'Play',exact:true}).click();
    await page.waitForTimeout(150); assert.equal(await physicalPosition(),initialPosition);
    await screenView.getByRole('button',{name:'Pause',exact:true}).click();
    await page.emulateMedia({reducedMotion:'no-preference'});
    await screenView.getByRole('button',{name:'Play',exact:true}).click();
    await page.waitForFunction(initial=>document.querySelector('#tactics-presentation [data-preview-piece="player"]').getAttribute('transform')!==initial,initialPosition);
    await page.keyboard.press('Escape'); assert.equal(await screenView.count(),0);
    assert(await show.evaluate(b=>b===document.activeElement)); assert.equal(await page.locator('#tactics-item').inputValue(),'player');
    const oneStep=structuredClone(source); oneStep.frames=oneStep.frames.slice(0,1);
    oneStep.frames[0].notes='Face the next pass.';
    assert(await page.evaluate(d=>{
      const runner=document.createElement('dialog'); runner.id='fixture-runner';
      const trigger=document.createElement('button'); trigger.id='fixture-show'; trigger.textContent='Show players';
      runner.append(trigger);document.body.append(runner);runner.showModal();trigger.focus();
      return CoachTactics.showDiagram(d,'One-step drill',trigger);
    },oneStep));
    assert(await screenView.getByRole('button',{name:'Play',exact:true}).isHidden());
    assert(await stepPicker.isHidden(), 'A single-step diagram has no step picker');
    assert(await screenView.locator('#presentation-progress').isHidden(), 'A single pose has no playback timeline');
    assert(await screenView.locator('#presentation-speed').isHidden(), 'A single pose has no speed selector');
    assert(await screenView.locator('#presentation-loop-step').isHidden(), 'A single pose has no movement to loop');
    await screenView.locator('.presentation-stage').click();
    assert(await screenView.locator('#presentation-pause').isDisabled(), 'Touching a single pose leaves playback inactive');
    await screenView.getByText('Face the next pass.').waitFor();
    await screenView.getByRole('button',{name:'Done'}).click(); assert.equal(await screenView.count(),0);
    assert(await page.locator('#fixture-show').evaluate(b=>b===document.activeElement && b.parentElement.open));
    await page.locator('#fixture-runner').evaluate(d=>d.remove());
    assert.equal(await page.evaluate(()=>CoachTactics.showDiagram({items:[],frames:[]},'Empty')),false);
    assert.equal(await page.evaluate(d=>{d.frames[1].positions=[];return CoachTactics.showDiagram(d,'Incomplete')},source),false);
    assert.deepEqual(await draft(), source); assert.deepEqual(errors, []); assert.deepEqual(requests, []);
    await show.click();
    await page.evaluate(()=>window.dispatchEvent(new CustomEvent('coach:context',{detail:null})));
    assert(await screenView.count()===0,'Signing out clears the private presentation');
    await checkStepLoop(context, origin);
    await context.close();
    console.log('Pitch geometry and presentation passed: phone and desktop sizing, upright labels, manual steps, playback, reduced motion, nested dialogs, draft preservation and private cleanup. Mock data only.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });

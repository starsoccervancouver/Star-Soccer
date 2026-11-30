/* Private assessment edits are kept in memory until explicitly saved. */
(() => {
  'use strict';
  const host = document.getElementById('player-assessments');
  if (!host) return;
  const pages = [
    ['Intake', 'intake', 'permissions'], ['Match evidence', 'sources', 'evidence'],
    ['Coach report', 'priorities', 'report'], ['Training', 'training'],
    ['Reassessment', 'review'], ['Pilot log', 'pilot']
  ];
  const node = (tag, text = '', cls = '') => {
    const el = document.createElement(tag);
    if (text !== '') el.textContent = text;
    if (cls) el.className = cls;
    return el;
  };
  const button = (label, action, cls = 'secondary') => {
    const el = node('button', label, cls);
    el.type = 'button';
    el.addEventListener('click', action);
    return el;
  };
  const ask = (name, data) => new Promise((resolve, reject) =>
    window.dispatchEvent(new CustomEvent(name, {detail:{...data, resolve, reject}})));
  const api = (operation, payload = {}) => ask('coach:assessment-request', {operation, payload});
  const clone = data => JSON.parse(JSON.stringify(data));
  const when = value => new Date(value).toLocaleString(undefined, {dateStyle:'medium', timeStyle:'short', timeZone:window.CoachClub?.timeZone || 'America/Vancouver'});
  let context, desk, current, draft, focusPlayer, playerOptions = [], query = '', filterStage = '';
  let page = 0, epoch = 0, dirty = false, saving = false, loading = false, message = '', failure = false, conflict = false;
  const expanded = new Set();
  const status = node('p', '', 'assessment-status small');
  status.setAttribute('role','status');
  status.setAttribute('aria-live','polite');
  const announce = (value = '', error = false) => {
    message = value; failure = error; status.textContent = value; status.classList.toggle('assessment-error', error);
  };
  function resetCase() {
    current = null; draft = null; dirty = false; conflict = false; page = 0; expanded.clear();
  }
  function clear() {
    epoch++; desk = null; context = null; resetCase(); focusPlayer = null; playerOptions = [];
    saving = false; loading = false; query = ''; filterStage = ''; announce(); host.replaceChildren();
  }
  window.CoachAssessments = Object.freeze({
    isBusy:() => saving, isDirty:() => dirty,
    discard() { resetCase(); },
    forPlayer(player) { if (context && player?.id) { focusPlayer = {id:player.id, name:player.name}; query = ''; filterStage = ''; render(); } }
  });

  function startCase(value) {
    resetCase(); current = value; draft = clone(value); announce(); render();
  }
  async function loadList() {
    const run = ++epoch;
    loading = true; announce(); render();
    try {
      const result = await api('list');
      if (epoch !== run) return;
      desk = result;
    } catch (error) { if (epoch === run) announce(error.message, true); }
    finally { if (epoch === run) { loading = false; render(); } }
  }
  async function openCase(id) {
    const run = ++epoch;
    loading = true; announce(); render();
    try {
      const record = await api('get', {id});
      if (epoch === run) startCase(record);
    } catch (error) { if (epoch === run) announce(error.message, true); }
    finally { if (epoch === run) { loading = false; render(); } }
  }
  function rosterPlayers() {
    const players = new Map();
    for (const session of context.sessions || []) for (const p of session.players || []) {
      if (p.playerId && !p.profileRemoved) players.set(p.playerId, {id:p.playerId, name:p.name});
    }
    if (focusPlayer) players.set(focusPlayer.id, focusPlayer);
    return players;
  }
  async function newCase() {
    const run = ++epoch, players = rosterPlayers();
    loading = true; announce(); render();
    let warning = '';
    if (context.profile.familyAccess && !focusPlayer) {
      try {
        const registered = await ask('coach:registered-players', {});
        if (epoch !== run) return;
        for (const p of registered) players.set(p.id, {id:p.id, name:p.name});
      } catch { warning = 'The registered directory could not load. Players from accessible rosters are available.'; }
    }
    if (epoch !== run) return;
    loading = false; playerOptions = [...players.values()].sort((a,b) => a.name.localeCompare(b.name));
    const packet = Object.fromEntries(desk.form.map(s => [s.key, s.prefix ? [] : {}]));
    packet.intake.stage = 'Enquiry';
    startCase({requestId:crypto.randomUUID(), version:0, playerId:focusPlayer?.id || '', playerName:focusPlayer?.name || '',
      lead:context.profile.email, packet, approval:null, counts:[], history:[]});
    if (!playerOptions.length) warning = 'Choose an active player from Player profiles once their record is available.';
    if (warning) announce(warning);
  }
  function back() {
    if (saving || dirty && !confirm('Discard the unsaved assessment changes?')) return;
    resetCase(); loadList();
  }
  async function save(approve = false) {
    if (!draft || saving || conflict || !draft.playerId) return;
    const run = epoch;
    const payload = {playerId:draft.playerId, lead:draft.lead, expectedVersion:draft.version, packet:draft.packet, approve,
      ...(draft.id ? {id:draft.id} : {requestId:draft.requestId})};
    if (new Blob([JSON.stringify(payload)]).size > 62000) { announce('Shorten long notes or use a source reference before saving.', true); return; }
    saving = true; announce('Saving…'); render();
    try {
      const result = await api('save', payload);
      if (epoch !== run) return;
      current = result; draft = clone(result); dirty = false;
      announce(approve ? 'Coach approval recorded.' : 'Assessment saved.');
    } catch (error) {
      if (epoch !== run) return;
      if (error.code === 'ASSESSMENT_UNAVAILABLE') {
        resetCase(); desk = null; playerOptions = []; focusPlayer = null;
      }
      conflict = error.code === 'ASSESSMENT_CHANGED';
      announce(error.message, true);
    } finally { if (epoch === run) { saving = false; render(); } }
  }
  function changed() {
    dirty = true; announce('Unsaved changes');
    const saveButton = host.querySelector('[data-save-case]');
    if (saveButton) saveButton.disabled = saving || conflict || !draft.playerId;
    const copy = host.querySelector('[data-copy-report]');
    if (copy) copy.disabled = true;
    host.querySelector('[data-approved-report]')?.remove();
    host.querySelectorAll('.assessment-fields a').forEach(link => link.remove());
  }
  function labelledPlayers() {
    const counts = new Map();
    for (const p of playerOptions) counts.set(p.name,(counts.get(p.name) || 0) + 1);
    return playerOptions.map(p => [p.id, counts.get(p.name) > 1 ? p.name + ' · ' + p.id : p.name]);
  }
  function sessionOptions() {
    return (context.sessions || []).filter(s => s.players?.some(p => p.playerId === draft.playerId && !p.profileRemoved))
      .map(s => [s.id, [s.date,s.time,s.label || s.location].filter(Boolean).join(' · ')]);
  }
  function options(spec) {
    const p = draft.packet;
    if (spec.options) return spec.options.map(v => [v,v]);
    if (spec.type === 'source') return p.sources.map(s => [s.id, [s.id,s.fixture,s.sample,s.mode].filter(Boolean).join(' · ')]);
    if (spec.type === 'priority') return p.priorities.map(s => [s.id, [s.id,s.title].filter(Boolean).join(' · ')]);
    if (spec.type === 'session') return sessionOptions();
    if (spec.type === 'drill') return desk.drills.map(d => [d.id,d.title]);
    return null;
  }
  function selectInput(label, choices, value, onChange, placeholder = 'Choose…') {
    const wrapper = node('label', label), control = node('select');
    control.append(new Option(placeholder, ''));
    for (const [id,name] of choices) control.append(new Option(name,id));
    if (value && !choices.some(([id]) => id === value)) control.append(new Option('Previously linked · ' + value, value));
    control.value = value || '';
    control.addEventListener('change', () => onChange(control.value));
    wrapper.append(control);
    return wrapper;
  }
  function control(spec, data) {
    const put = v => { data[spec.key] = v; changed(); };
    const choices = options(spec), value = data[spec.key];
    if (choices) return selectInput(spec.label, choices, value, put);
    if (spec.type === 'evidence') {
      const box = node('fieldset', '', 'assessment-moments');
      box.append(node('legend',spec.label));
      const baselineIds = new Set(draft.packet.sources.filter(s => s.sample === 'Baseline').map(s => s.id));
      const rows = draft.packet.evidence.filter(e => baselineIds.has(e.sourceId) && e.code !== 'Excluded' || value?.includes(e.id));
      if (!rows.length) box.append(node('p','Add a baseline moment in Match evidence to link it here.','small'));
      for (const e of rows) {
        const label = node('label'), check = node('input');
        check.type = 'checkbox'; check.checked = !!value?.includes(e.id);
        label.append(check, document.createTextNode([e.id,e.time,e.action].filter(Boolean).join(' · ')));
        check.addEventListener('change', () => {
          const next = new Set(data[spec.key] || []);
          if (check.checked) next.add(e.id); else next.delete(e.id);
          put([...next]);
        });
        box.append(label);
      }
      return box;
    }
    const wrapper = node('label',spec.label), el = node(spec.type === 'long' ? 'textarea' : 'input');
    if (spec.type !== 'long') el.type = ['url','number','date'].includes(spec.type) ? spec.type : 'text';
    el.value = value ?? '';
    if (spec.type === 'number') { el.min = '0'; el.max = '100000'; el.step = '1'; }
    else el.maxLength = spec.type === 'long' ? 2500 : spec.type === 'url' ? 2048 : 600;
    el.addEventListener('input', () => put(spec.type === 'number' && el.value !== '' ? el.valueAsNumber : el.value));
    wrapper.append(el);
    if (spec.type === 'long') wrapper.className = 'assessment-wide';
    if (spec.type === 'url' && value && current.id && !dirty && current.packet.permissions.video === 'Confirmed' && current.packet.permissions.reference) {
      const link = node('a','Open original footage');
      link.href = value; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.referrerPolicy = 'no-referrer';
      wrapper.append(link);
    }
    return wrapper;
  }
  function addRow(s) {
    const rows = draft.packet[s.key], n = Math.max(0, ...rows.map(r => Number(r.id.slice(1)))) + 1;
    const id = s.prefix + n;
    rows.push({id, ...(s.key === 'sources' ? {sample:'Baseline'} : s.key === 'evidence' ? {code:'Uncoded'} : {})});
    expanded.add(id); changed(); render();
    host.querySelector('[data-row="' + id + '"] summary')?.focus();
  }
  function removeRow(s,row) {
    const p = draft.packet;
    const linked = s.key === 'sources' && p.evidence.some(e => e.sourceId === row.id || e.secondSource === row.id) ||
      s.key === 'priorities' && [...p.evidence,...p.training].some(e => e.priorityId === row.id) ||
      s.key === 'evidence' && [p.report,...p.priorities].some(e => e.evidenceIds?.includes(row.id));
    if (linked) { announce('Remove references to this entry before removing it.',true); return; }
    if (!confirm('Remove this ' + s.singular + ' from the assessment?')) return;
    p[s.key] = p[s.key].filter(r => r.id !== row.id); expanded.delete(row.id); changed(); render();
  }
  function renderFields(s, data) {
    const fields = node('div','','assessment-fields');
    for (const f of s.fields) fields.append(control(f,data));
    return fields;
  }
  function section(s) {
    const block = node('section', '', 'assessment-section'); block.append(node('h3',s.title));
    if (!s.prefix) { block.append(renderFields(s, draft.packet[s.key])); return block; }
    const rows = draft.packet[s.key];
    for (const row of rows) {
      const card = node('details','','assessment-row'), title = node('summary',[row.id,row.title || row.action || row.fixture || row.date || s.singular].join(' · '));
      card.dataset.row = row.id; card.open = expanded.has(row.id);
      card.addEventListener('toggle',() => {
        if (!card.isConnected) return;
        if (card.open) expanded.add(row.id); else expanded.delete(row.id);
      });
      card.append(title, renderFields(s,row), button('Remove '+s.singular, () => removeRow(s,row)));
      if (s.key === 'training' && row.sessionId && sessionOptions().some(([id]) => id === row.sessionId)) {
        card.append(button('Open booked session plan',() => {
          window.dispatchEvent(new CustomEvent('coach:open-session',{detail:{sessionId:row.sessionId,tab:'plan',workspaceView:'plan'}}));
        }));
      }
      block.append(card);
    }
    if (rows.length < s.max) block.append(button('Add '+s.singular, () => addRow(s)));
    return block;
  }
  function reportText() {
    const {intake, report, priorities} = current.packet;
    return [current.playerName, 'Player goal', intake.goal, 'Strength', report.strength, 'What we will practise', report.summary,
      ...priorities.map(p => [p.title, p.objective, p.cue, 'At the next match, look for ' + p.success].join('\n')),
      report.limits, 'Reviewed by ' + current.approval.coach].filter(Boolean).join('\n\n');
  }
  function reportControls(body) {
    const approval = current.approval;
    body.append(node('p', approval ? 'Approved by ' + approval.coach + ' · ' + when(approval.at) + ' · version ' + approval.version : 'Coach review pending.'));
    if (draft.lead === context.profile.email) {
      const approve = button('Save and approve report', () => save(true));
      approve.disabled = !draft.playerId || conflict; body.append(approve);
    }
    const p = current.packet.permissions;
    if (approval && p.sharing === 'Confirmed' && p.recipients && p.reference && !dirty) {
      const report = node('details','','assessment-report');
      report.dataset.approvedReport = '';
      const content = reportText();
      report.append(node('summary','Approved player report'), node('p','Approved recipients · '+p.recipients,'small'), node('p',content,'assessment-prose'));
      const copy = button('Copy approved report',async () => {
        try { await navigator.clipboard.writeText(content); announce('Approved report copied.'); }
        catch { announce('Select the approved report text above to copy it.'); }
      });
      copy.dataset.copyReport = ''; report.append(copy); body.append(report);
    } else if (approval) body.append(node('p','Save confirmed report-sharing permission and approved recipients to prepare the family copy.','small'));
  }
  function matchResults(body) {
    const review = node('section','','assessment-section'); review.append(node('h3','Match comparison'));
    if (!current.counts.length || dirty) review.append(node('p',dirty ? 'Save to update the match comparison.' : 'Set a development priority and code match moments to see the comparison.','small'));
    for (const p of current.counts) {
      const sample = x => !x ? 'Pending' : !x.total ? 'Unmeasured · 0 opportunities' : x.success + ' / ' + x.total;
      const card = node('article','','assessment-counts');
      card.append(node('strong',p.title || p.id), node('span','Baseline · ' + sample(p.baseline)), node('span','Follow-up · ' + sample(p.followup)));
      if (p.baseline?.total && p.followup?.total) {
        const change = 100 * (p.followup.success / p.followup.total - p.baseline.success / p.baseline.total);
        card.append(node('span',(change>0?'+':'')+Number(change.toFixed(1))+' percentage points'));
      }
      review.append(card);
    }
    body.append(review);
  }
  function pilotLog(body) {
    const minutes = Object.values(draft.packet.pilot).filter(v => typeof v === 'number');
    if (minutes.length) body.append(node('p','Recorded staff time · '+minutes.reduce((a,b) => a+b, 0)+' minutes'));
    const log = node('details','','assessment-row'); log.append(node('summary','Case history'));
    if (!current.history.length) log.append(node('p','The first save starts the case history.','small'));
    for (const entry of current.history) log.append(node('p','v'+entry.version+' · '+entry.stage+' · '+(entry.approved?'Report approved':'Draft report')+' · '+when(entry.at)+' · '+entry.coach,'small'));
    body.append(log);
  }
  function editor() {
    const wrapper = node('div','','assessment-editor');
    const top = node('div','','assessment-toolbar');
    top.append(button('All assessments',back),node('h2',draft.playerName || 'New assessment'));
    wrapper.append(top);
    const tabs = node('div','','assessment-tabs'); tabs.setAttribute('aria-label','Assessment sections'); tabs.setAttribute('role','group');
    pages.forEach(([label],i) => {
      const action = button(label,() => { page = i; render(); host.querySelector('[aria-current="step"]')?.focus(); });
      if (page === i) action.setAttribute('aria-current','step');
      tabs.append(action);
    });
    const body = node('fieldset','','assessment-body');
    body.disabled = saving; body.setAttribute('aria-label',pages[page][0]);
    if (page === 0) {
      const identity = node('div','','assessment-fields');
      if (!draft.id) identity.append(selectInput('Player record',labelledPlayers(),draft.playerId,id => {
        draft.playerId = id; draft.playerName = playerOptions.find(p => p.id === id)?.name || '';
        changed(); render();
      },'Choose a player'));
      const lead = selectInput('Assigned coach',desk.leads.map(u => [u.email,u.name]),draft.lead,email => { draft.lead = email; changed(); });
      if (context.profile.role === 'coach') lead.querySelector('select').disabled = true;
      identity.append(lead); body.append(identity, node('p','The assigned coach and staff with full coaching access can open this assessment.','small'));
    }
    if (page === 4) matchResults(body);
    for (const key of pages[page].slice(1)) body.append(section(desk.form.find(s => s.key === key)));
    if (page === 2) reportControls(body);
    if (page === 5) pilotLog(body);
    const footer = node('div','','assessment-toolbar');
    const saveButton = button(saving?'Saving…':'Save assessment',() => save(),'button');
    saveButton.dataset.saveCase = ''; saveButton.disabled = saving || conflict || !draft.playerId;
    footer.append(saveButton,status);
    if (conflict && !draft.id) footer.append(button('Check saved cases',back));
    if (conflict && draft.id) footer.append(button('Reopen saved version',() => {
      if (confirm('Discard this draft and reopen the latest saved version?')) openCase(draft.id);
    }));
    wrapper.append(tabs, body, footer); return wrapper;
  }
  function drawCases(list) {
    list.replaceChildren();
    const matches = desk.cases.filter(c => (!focusPlayer || c.playerId === focusPlayer.id) &&
      (!filterStage || c.stage === filterStage) && [c.playerName,c.priority,c.coach].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
    if (!matches.length) {
      list.append(node('p',focusPlayer ? 'No matching assessments for '+focusPlayer.name+'.' : desk.cases.length ? 'No assessments match these filters.' : 'Start the first assessment from an existing player record.','empty-state'));
    }
    for (const c of matches) {
      const card = button('',() => openCase(c.id),'assessment-card secondary');
      card.append(node('strong',c.playerName),node('span',c.stage,'assessment-stage'),node('span',[c.priority,c.coach].filter(Boolean).join(' · '),'small'));
      if (c.next) card.append(node('span','Next · '+c.next,'small'));
      list.append(card);
    }
  }
  function guide() {
    const box = node('details','','assessment-guide');
    box.append(node('summary','Coach guide and fictional example'));
    const steps = node('ol');
    for (const step of [
      'Start with the player’s own goal and record the parent or team coach’s observation separately. Confirm permissions, who can view footage and when to remove it.',
      'For video, keep the original restricted link and timestamps. For a live match, note the period, minute and player identification. For combined review, put both views of the same moment on one entry.',
      'Record the situation, action and outcome. Exclude obscured touches. Ask the player what they intended before choosing one or two evidence-backed priorities.',
      'Practise the behaviour with a rehearsal, opposition and a game. Record the player’s explanation and the actual practice count.',
      'At the next match, apply the same opportunity and success definitions. Record role, minutes and both counts. Choose whether to continue, progress, revise or close.',
      'Record time by stage in Pilot log. Use the first completed cases to review workload and decide what the service can offer.'
    ]) steps.append(node('li',step));
    box.append(steps,node('h3','Fictional walkthrough · Robin, U13 midfielder'));
    for (const p of [
      'Robin’s goal was to play the pass they could see before someone closed them down. In the first match, Robin needed a settling touch at 08:14 and 21:06. At 29:10 a touch across the body left the outlet open.',
      'Measure each controlled ground pass received in the middle third with a defender closing and a visible outlet. Count a success when the first touch keeps an outlet playable on touch two. Exclude deliberate one-touch passes and obscured touches.',
      'The coach chose first-touch direction and weight. The cue was “Leave yourself the pass.” After angled receiving and 3v1, Robin kept the outlet open on 5 of 8 chances in a directional 2v2.',
      'In two comparable 30-minute match samples Robin went from 2/6 to 4/6. The coach continued the priority and removed the verbal cue before a third match. Different opponents and a small sample limit the conclusion.'
    ]) box.append(node('p',p));
    const messages = node('details'); messages.append(node('summary','Parent communication templates'));
    for (const [title,body] of [
      ['Missing footage','Could you share [period or angle] through [approved route] and confirm [shirt number and colours]? Please include a few seconds before and after the action.'],
      ['Arranging observation','Could you confirm [fixture, kickoff, venue, shirt number] and permission for [coach] to observe [player]? We’ll confirm once the coach is available.'],
      ['Sharing a report','[Coach] reviewed [player]’s match. Here is the approved report covering one strength, what we’ll practise and what we’ll watch for next time.'],
      ['Explaining training','We saw [specific match moment]. We’ll practise [activity] with the cue “[cue]”. At the next match we’ll look for [observable behaviour].']
    ]) messages.append(node('h4',title),node('p',body));
    box.append(messages); return box;
  }
  function directory() {
    const wrapper = node('div','','assessment-directory'), top = node('div','','assessment-toolbar');
    top.append(node('h2',focusPlayer ? focusPlayer.name : 'Assessment cases'),button('New assessment',newCase,'button'));
    if (focusPlayer) top.append(button('Show all players',() => {focusPlayer = null; render();}));
    const filters = node('div','','assessment-fields'), list = node('div','','assessment-case-list');
    const label = node('label','Find an assessment'), search = node('input');
    search.type = 'search'; search.value = query; search.placeholder = 'Player, priority or coach';
    search.addEventListener('input',() => { query = search.value; drawCases(list); }); label.append(search);
    const stages = desk.form[0].fields.find(f => f.key === 'stage').options;
    filters.append(label,selectInput('Filter by status',stages.map(s => [s,s]),filterStage,v => {filterStage = v; drawCases(list);},'All statuses'));
    drawCases(list); wrapper.append(top, filters, list, guide(), status); return wrapper;
  }
  function render() {
    if (!context) return;
    status.textContent = message; status.classList.toggle('assessment-error',failure);
    if (loading) { host.replaceChildren(node('p','Loading assessments…','small')); return; }
    if (!desk) { host.replaceChildren(status,button('Try again',loadList)); return; }
    host.replaceChildren(draft ? editor() : directory());
  }
  window.addEventListener('coach:context',event => {
    const next = event.detail;
    if (next?.tab !== 'assessments' || !next.profile) { if (context) clear(); return; }
    const same = context && context.profile.email === next.profile.email && context.profile.sessionVersion === next.profile.sessionVersion &&
      context.profile.role === next.profile.role && context.sessions === next.sessions;
    if (same) { context = next; return; }
    clear(); context = next; loadList();
  });
  window.dispatchEvent(new CustomEvent('coach:request-context'));
})();

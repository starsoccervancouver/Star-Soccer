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
  let offered = null, requestedMoment = null, quick = {}, clockTimer;
  let planKey = '', displayedCues, savingPractice = false, savedPractice = '';
  const practiceEdits = new Map();
  const expanded = new Set();
  const rowId = (rows,prefix) => prefix + (Math.max(0,...rows.map(r => Number(r.id.slice(1)))) + 1);
  const linkFor = e => e.logId && (current.linkedObservations?.[e.logId] || (offered?.id === e.logId ? offered : null));
  const momentLabel = e => {
    const source = linkFor(e);
    return [e.id,source?.moment || e.time,source?.observed || e.action || (e.logId ? 'Profile observation' : '')].filter(Boolean).join(' · ');
  };
  function permitted(mode) {
    const {intake,permissions} = draft.packet;
    return !!permissions.reference && (intake.mode===mode || intake.mode==='Combined') &&
      (mode==='Live' ? permissions.live : permissions.video)==='Confirmed';
  }
  const status = node('p', '', 'assessment-status small');
  status.setAttribute('role','status');
  status.setAttribute('aria-live','polite');
  const announce = (value = '', error = false) => {
    message = value; failure = error; status.textContent = value; status.classList.toggle('assessment-error', error);
    const feedback=host.querySelector('.assessment-quick-feedback');
    if (feedback) {feedback.textContent=value;feedback.classList.toggle('assessment-error',error);}
  };
  function resetCase() {
    current = null; draft = null; quick = {}; clearInterval(clockTimer); dirty = false; conflict = false; page = 0; expanded.clear();
  }
  function clear() {
    epoch++; desk = null; context = null; resetCase(); focusPlayer = null; offered = null; requestedMoment = null; playerOptions = [];
    saving = false; loading = false; query = ''; filterStage = ''; announce(); host.replaceChildren();
  }
  window.CoachAssessments = Object.freeze({
    isBusy:() => saving || savingPractice, isDirty:() => dirty || practiceEdits.size>0,
    discard() { resetCase(); practiceEdits.clear(); },
    hasPracticeEdits:()=>practiceEdits.size>0,
    discardPractice:()=>practiceEdits.clear(),
    forPlayer(player, detail={}) {
      if (!context || !player?.id) return;
      focusPlayer = {id:player.id, name:player.name}; offered = detail.observation || null;
      requestedMoment = detail.caseId ? {caseId:detail.caseId,evidenceId:detail.evidenceId} : null;
      query = ''; filterStage = '';
      if (requestedMoment && desk) openCase(requestedMoment.caseId);
      else render();
    }
  });

  function startCase(value) {
    resetCase(); current = value; draft = clone(value);
    if (value.id && (offered || requestedMoment)) page = 1;
    if (requestedMoment && requestedMoment.caseId === value.id) {
      expanded.add(requestedMoment.evidenceId); requestedMoment = null;
    }
    announce(); render();
  }
  async function loadList() {
    const run = ++epoch;
    loading = true; announce(); render();
    try {
      const result = await api('list');
      if (epoch !== run) return;
      desk = result;
    } catch (error) { if (epoch === run) announce(error.message, true); }
    finally {
      if (epoch === run) {
        loading = false; render();
        if (desk && requestedMoment) openCase(requestedMoment.caseId);
      }
    }
  }
  async function openCase(id, capture=false) {
    const run = ++epoch;
    loading = true; announce(); render();
    try {
      const record = await api('get', {id});
      if (epoch === run) { startCase(record); if (capture) page=1; }
    } catch (error) { if (epoch === run) { requestedMoment = null; announce(error.message, true); } }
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
      if (result.id === current.id && !result.bookedSessions && current.bookedSessions) {
        result.bookedSessions = current.bookedSessions;
      }
      current = result; draft = clone(result); dirty = false;
      if (offered && result.packet.evidence.some(e=>e.logId===offered.id)) offered = null;
      const marked = quick.pending;
      if (marked) { quick.pending = ''; quick.note = ''; quick.time = ''; }
      announce(approve ? 'Coach approval recorded.' : marked ? 'Match moment saved.' : 'Assessment saved.');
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
  function ownSessionsFor(playerId) {
    return context.sessions.filter(s => s.status !== 'Cancelled' && s.players?.some(p => p.playerId === playerId && !p.profileRemoved));
  }
  function sessionOptions() {
    const sessions = current.bookedSessions ?? ownSessionsFor(draft.playerId);
    return sessions.map(s => [s.id, [s.date,s.time,s.label || s.location].filter(Boolean).join(' · ')]);
  }
  function options(spec, data) {
    const p = draft.packet;
    if (spec.options) return spec.options.map(v => [v,v]);
    if (spec.type === 'fixtureSource') return p.sources.filter(s=>s.id!==data.id).map(s=>[s.id,[s.id,s.fixture,s.date,s.sample].filter(Boolean).join(' · ')]);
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
    const choices = options(spec,data), value = data[spec.key];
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
        label.append(check, document.createTextNode(momentLabel(e)));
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
    const rows = draft.packet[s.key], id = rowId(rows,s.prefix);
    rows.push({id, ...(s.key === 'sources' ? {sample:'Baseline'} : s.key === 'evidence' ? {code:'Uncoded'} : {})});
    expanded.add(id); changed(); render();
    host.querySelector('[data-row="' + id + '"] summary')?.focus();
  }
  function removeRow(s,row) {
    const p = draft.packet;
    const linked = s.key === 'sources' && (p.evidence.some(e => e.sourceId === row.id || e.secondSource === row.id) || p.sources.some(source=>source.sameFixture===row.id)) ||
      s.key === 'priorities' && [...p.evidence,...p.training].some(e => e.priorityId === row.id) ||
      s.key === 'evidence' && [p.report,...p.priorities].some(e => e.evidenceIds?.includes(row.id));
    if (linked) { announce('Remove references to this entry before removing it.',true); return; }
    if (!confirm('Remove this ' + s.singular + ' from the assessment?')) return;
    p[s.key] = p[s.key].filter(r => r.id !== row.id); if (quick.pending===row.id) quick.pending=''; expanded.delete(row.id); changed(); render();
  }
  function renderFields(s, data) {
    const fields = node('div','','assessment-fields');
    if (s.key==='evidence' && data.logId) {
      const linked = linkFor(data);
      fields.append(node('p',linked ? [linked.matchLabel,linked.matchDate,linked.moment,linked.observed].join(' · ') : 'Linked observation is unavailable to this account.','assessment-wide'));
    }
    for (const f of s.fields) {
      if (data.logId && ['time','action'].includes(f.key)) continue;
      fields.append(control(f,data));
    }
    return fields;
  }
  function section(s) {
    const block = node('section', '', 'assessment-section'); block.append(node('h3',s.title));
    if (!s.prefix) { block.append(renderFields(s, draft.packet[s.key])); return block; }
    const rows = draft.packet[s.key];
    for (const row of rows) {
      const card = node('details','','assessment-row'), title = node('summary',s.key==='evidence' ? momentLabel(row) : [row.id,row.title || row.fixture || row.date || s.singular].join(' · '));
      card.dataset.row = row.id; card.open = expanded.has(row.id);
      card.addEventListener('toggle',() => {
        if (!card.isConnected) return;
        if (card.open) expanded.add(row.id); else expanded.delete(row.id);
      });
      card.append(title, renderFields(s,row), button('Remove '+s.singular, () => removeRow(s,row)));
      if (s.key === 'training' && row.sessionId && ownSessionsFor(draft.playerId).some(s => s.id === row.sessionId)) {
        card.append(button('Open booked session plan',() => {
          window.dispatchEvent(new CustomEvent('coach:open-session',{detail:{sessionId:row.sessionId,tab:'plan',workspaceView:'plan'}}));
        }));
      }
      block.append(card);
    }
    if (rows.length < s.max) block.append(button('Add '+s.singular, () => addRow(s)));
    return block;
  }
  function profileLink() {
    const box = node('section','','assessment-section');
    box.append(node('h3','Use profile observation'),node('p',[offered.matchLabel,offered.matchDate,offered.moment].join(' · ')),node('p',offered.observed));
    const p = draft.packet, existing = p.evidence.find(e => e.logId===offered.id);
    if (existing) {
      box.append(node('p','This observation is already in this assessment.','small'));
      return box;
    }
    const mode = offered.kind==='video'?'Video':'Live';
    if (!permitted(mode)) {
      box.append(button('Review intake permission',()=>{page=0;render();}));
      return box;
    }
    const sources = p.sources.filter(s=>s.mode===mode);
    const matches = sources.filter(s=>s.fixture===offered.matchLabel && (!s.date || s.date===offered.matchDate));
    let chosen = matches.length===1 ? matches[0].id : p.sources.length?'':'Baseline';
    box.append(selectInput('Fixture for this observation',[
      ...sources.map(s=>[s.id,[s.fixture,s.date,s.sample].filter(Boolean).join(' · ') || s.id]),
      ['Baseline','New baseline fixture'],['Follow-up','New follow-up fixture']
    ],chosen,v=>{chosen=v;}));
    box.append(button('Link this moment',()=>{
      if (!chosen) { announce('Choose the fixture or start a new one.',true); return; }
      const isNew = ['Baseline','Follow-up'].includes(chosen);
      if (p.evidence.length>=150 || isNew && p.sources.length>=24) { announce('This assessment has reached its entry limit.',true); return; }
      let sourceId = chosen;
      if (isNew) {
        sourceId=rowId(p.sources,'S');
        p.sources.push({id:sourceId,fixture:offered.matchLabel,date:offered.matchDate,mode,sample:chosen});
      }
      const id=rowId(p.evidence,'E');
      p.evidence.push({id,logId:offered.id,sourceId,code:'Uncoded'});
      expanded.add(id); changed(); save();
    },'button'));
    return box;
  }

  function quickCapture() {
    const box=node('section','','assessment-section assessment-quick'), p=draft.packet;
    box.append(node('h3','Quick capture'));
    const sources=p.sources.filter(s=>s.mode && s.sample);
    if (!sources.length) {
      box.append(node('p','Add a live or video match source below to mark moments.','small'));
      return box;
    }
    const source=sources.find(s=>s.id===quick.sourceId) || sources[0];
    if (quick.sourceId!==source.id) quick={sourceId:source.id};
    const priority=p.priorities.find(v=>v.id===quick.priorityId) ||
      (quick.priorityId===undefined && p.priorities.length===1?p.priorities[0]:null);
    const choices=node('div','','assessment-fields');
    choices.append(selectInput('Capture fixture',sources.map(s=>[s.id,[s.fixture || s.id,s.date,s.sample].filter(Boolean).join(' · ')]),source.id,id=>{
      if (!id) return;
      quick={sourceId:id}; render();
    }));
    if (p.priorities.length) choices.append(selectInput('Capture priority',p.priorities.map(v=>[v.id,v.title || v.id]),priority?.id,id=>{
      quick.priorityId=id; render();
    },'Mark without scoring'));
    box.append(choices);
    if (!permitted(source.mode)) {
      box.append(button('Confirm match permission in Intake',()=>{page=0;render();})); return box;
    }
    if (priority?.success) box.append(node('p','Success · '+priority.success,'small'));
    const live=source.mode==='Live';
    const format=seconds=>Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
    const elapsed=()=>Math.max(0,Math.floor((Date.now()-quick.started)/1000));
    const timestamp=node('label',live?'Match minute or clock offset':'Original video timestamp');
    const time=node('input'); time.placeholder=live?'0:00':'08:14'; time.maxLength=24;time.value=quick.time||'';
    time.addEventListener('input',()=>{quick.time=time.value;});
    timestamp.append(time);
    const fields=node('div','','assessment-fields'); fields.append(timestamp);
    if (live) {
      const timer=node('div','','assessment-clock');
      const clock=node('output',quick.started?format(elapsed()):'');
      clock.setAttribute('aria-label','Elapsed match time');
      const toggle=button(quick.started?'Pause clock':'Start match clock',()=>{
        if (quick.started) { quick.time=format(elapsed()); quick.started=null; }
        else {
          const v=(quick.time||'0:00').trim(), m=/^(\d{1,3})(?::([0-5]\d))?$/.exec(v);
          if (!m) { announce('Use minutes or minutes:seconds to set the match clock.',true); return; }
          quick.started=Date.now()-(Number(m[1])*60+Number(m[2]||0))*1000; quick.time='';
        }
        render();
      });
      if (quick.started) clockTimer=setInterval(()=>{clock.textContent=format(elapsed());},500);
      timer.append(toggle,clock);fields.append(timer);
    }
    const noteLabel=node('label','Short note (optional)','assessment-wide'), note=node('input');
    note.maxLength=600;note.value=quick.note||'';note.addEventListener('input',()=>{quick.note=note.value;});
    noteLabel.append(note); fields.append(noteLabel); box.append(fields);
    const actions=node('div','','assessment-quick-actions');
    function mark(code) {
      if (saving || conflict || quick.pending) return;
      if (!draft.playerId || p.evidence.length>=150) { announce('Choose a player and make sure the assessment has room for another moment.',true);return; }
      const time=(quick.time||'').trim() || (live && quick.started ? format(elapsed()) : '');
      if (!time || !live && !/^(?:\d{1,3}:[0-5]\d|\d{1,2}:[0-5]\d:[0-5]\d)$/.test(time)) {
        announce(live?'Start the match clock or enter the match minute.':'Enter the original video time, for example 08:14.',true);return;
      }
      const id=rowId(p.evidence,'E'), scored=code==='Success'||code==='Other outcome';
      p.evidence.push({id,sourceId:source.id,time,priorityId:priority?.id || '',code,
        action:(quick.note||'').trim() || (scored?priority.title || 'Measured opportunity':''),
        outcome:scored?(code==='Success'?priority.success || 'Met the measure':'Did not meet the measure'):'',
        limit:code==='Excluded'?'Could not judge this moment.':''});
      quick.pending=id; changed(); save();
    }
    if (quick.pending) actions.append(button('Retry saving moment',()=>save(),'button'));
    else {
      actions.append(button('Mark moment',()=>mark('Uncoded'),priority?'secondary':'button'));
      if (priority) actions.append(button(priority.metLabel || 'Met the measure',()=>mark('Success'),'button'),
        button(priority.otherLabel || 'Other outcome',()=>mark('Other outcome')));
      actions.append(button('Couldn’t see',()=>mark('Excluded')));
    }
    box.append(actions);
    const feedback=node('p',message,'small assessment-quick-feedback');box.append(feedback);
    return box;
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
    const fixtures=current.fixtures || [];
    const groups=sample=>fixtures.filter(f=>f.sample===sample);
    for (const p of current.counts) {
      const sample = (name,x) => {
        const matches=groups(name);
        if (matches.length>1) return matches.length+' fixtures';
        if (!x) return 'Pending';
        const match=matches[0], row=match?.priorities.find(q=>q.id===p.id);
        if (!x.total && (match?.unassigned || row?.uncoded)) return 'Awaiting coding';
        return !x.total ? 'Unmeasured · 0 opportunities' : x.success+' / '+x.total;
      };
      const card = node('article','','assessment-counts');
      card.append(node('strong',p.title || p.id), node('span','Baseline · ' + sample('Baseline',p.baseline)), node('span','Follow-up · ' + sample('Follow-up',p.followup)));
      if (groups('Baseline').length===1 && groups('Follow-up').length===1 && p.baseline?.total && p.followup?.total) {
        const change = 100 * (p.followup.success / p.followup.total - p.baseline.success / p.baseline.total);
        card.append(node('span',(change>0?'+':'')+Number(change.toFixed(1))+' percentage points'));
      }
      review.append(card);
    }
    if (fixtures.length) review.append(node('h4','Results by fixture'));
    for (const match of fixtures) {
      const card=node('article','','assessment-fixture');
      card.append(node('strong',match.fixture),node('p',[match.sample,match.date,match.role,match.coverage].filter(Boolean).join(' · '),'small'));
      for (const p of match.priorities) {
        const count=!match.reviewed?(p.total?p.success+' / '+p.total+' · pending review':'Pending review'):p.total?p.success+' / '+p.total:
          (p.uncoded || match.unassigned)?'Awaiting coding':'Unmeasured · 0 opportunities';
        card.append(node('p',[p.title || p.id,count,p.uncoded?p.uncoded+' unscored':'',p.excluded?p.excluded+' excluded':''].filter(Boolean).join(' · ')));
      }
      if (match.unassigned || match.excluded) card.append(node('p',[match.unassigned?match.unassigned+' without a priority':'',
        match.excluded?match.excluded+' excluded before scoring':''].filter(Boolean).join(' · '),'small'));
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
    if (draft.playerId && (context.profile.familyAccess || context.sessions.some(s => s.players?.some(p => p.playerId === draft.playerId && !p.profileRemoved)))) {
      top.append(playerCardButton(draft.playerId));
    }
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
      if (!draft.id) {
        const player = selectInput('Player record',labelledPlayers(),draft.playerId,id => {
          draft.playerId = id; draft.playerName = playerOptions.find(p => p.id === id)?.name || '';
          changed(); render();
        },'Choose a player');
        if (focusPlayer) player.querySelector('select').disabled = true;
        identity.append(player);
      }
      const lead = selectInput('Assigned coach',desk.leads.map(u => [u.email,u.name]),draft.lead,email => { draft.lead = email; changed(); });
      if (context.profile.role === 'coach') lead.querySelector('select').disabled = true;
      identity.append(lead); body.append(identity, node('p','The assigned coach and staff with full coaching access can open this assessment.','small'));
    }
    if (page === 1) {
      if (offered) body.append(profileLink());
      body.append(quickCapture());
    }
    if (page === 0 && offered) body.append(node('p','Confirm permission here, then open Match evidence to link the profile observation.','small'));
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
      const actions=node('div','','assessment-case-actions');
      actions.append(card,button('Quick capture',()=>openCase(c.id,true)));
      list.append(actions);
    }
  }
  function guide() {
    const box = node('details','','assessment-guide');
    box.append(node('summary','Coach guide and fictional example'));
    const steps = node('ol');
    for (const step of [
      'Start with the player’s own goal and record the parent or team coach’s observation separately. Confirm permissions, who can view footage and when to remove it.',
      'Use in assessment on a player’s match log links the original note and time. To log new moments at the field, choose Quick capture, select the fixture and start the match clock at kickoff or enter the current match minute.',
      'For video, use the original footage timestamp. For combined review, connect both views of the same moment or link the two match sources. Each fixture then has its own count.',
      'Record the situation, action and outcome. Exclude obscured touches. Ask the player what they intended before choosing one or two evidence-backed priorities.',
      'Link the priority to a booked session in Training. The session coach can see the approved cue, practise it under opposition and enter successful actions and total opportunities from the session plan.',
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
  function playerCardButton(playerId) {
    const action = button('Open player card',() => window.CoachNavigation?.openAssessmentPlayer(playerId));
    action.disabled = saving;
    return action;
  }
  function directory() {
    const wrapper = node('div','','assessment-directory'), top = node('div','','assessment-toolbar');
    top.append(node('h2',focusPlayer ? focusPlayer.name : 'Assessment cases'),button('New assessment',newCase,'button'));
    if (focusPlayer) top.append(playerCardButton(focusPlayer.id),button('Show all players',() => {
      focusPlayer = null; offered = null; requestedMoment = null; render();
    }));
    const filters = node('div','','assessment-fields'), list = node('div','','assessment-case-list');
    const label = node('label','Find an assessment'), search = node('input');
    search.type = 'search'; search.value = query; search.placeholder = 'Player, priority or coach';
    search.addEventListener('input',() => { query = search.value; drawCases(list); }); label.append(search);
    const stages = desk.form[0].fields.find(f => f.key === 'stage').options;
    filters.append(label,selectInput('Filter by status',stages.map(s => [s,s]),filterStage,v => {filterStage = v; drawCases(list);},'All statuses'));
    wrapper.append(top);
    if (offered) wrapper.append(node('p','Choose an assessment for the moment at '+offered.moment+' · '+offered.observed));
    drawCases(list); wrapper.append(filters, list, guide(), status); return wrapper;
  }
  function render() {
    clearInterval(clockTimer);
    if (!context) return;
    status.textContent = message; status.classList.toggle('assessment-error',failure);
    if (loading) { host.replaceChildren(node('p','Loading assessments…','small')); return; }
    if (!desk) { host.replaceChildren(status,button('Try again',loadList)); return; }
    host.replaceChildren(draft ? editor() : directory());
  }
  function showSessionCues(context) {
    const mount=document.getElementById('session-assessment-cues');
    if (!mount) return;
    const active=context?.tab==='plan' && context.workspaceView==='plan' && context.planReady && context.selected;
    const key=active?[context.profile.email,context.profile.sessionVersion,context.selected].join('/'): '';
    const cues=active?context.assessmentCues:null;
    if (planKey===key && displayedCues===cues) return;
    if (planKey!==key) { practiceEdits.clear();savedPractice=''; }
    planKey=key; displayedCues=cues; mount.replaceChildren(); mount.hidden=!cues?.length;
    if (mount.hidden) return;
    mount.append(node('h3','Player assessment cues'));
    for (const cue of cues) {
      const id=cue.caseId+'/'+cue.trainingId, edit=practiceEdits.get(id);
      const card=node('article','','assessment-session-card');
      card.append(node('h4',cue.player+' · '+cue.title),node('strong',cue.cue),node('p',cue.objective),
        node('p',['Look for',cue.opportunity].join(' · '),'small'),node('p',['Success',cue.success].join(' · '),'small'));
      const form=node('form','','assessment-practice'), fields=node('fieldset','','assessment-fields');
      const entries={};
      for (const [name,label] of [['practiceSuccess','Successful actions'],['practiceTotal','Opportunities'],['delivered','Practice note']]) {
        const textField=name==='delivered', wrapper=node('label',label,textField?'assessment-wide':'');
        const input=node(textField?'textarea':'input');
        if (textField) { input.maxLength=2500;input.rows=2; }
        else { input.type='number';input.min='0';input.max='100000';input.step='1';input.required=true; }
        input.value=(edit || cue)[name]??'';wrapper.append(input);fields.append(wrapper);entries[name]=input;
      }
      const read=()=>Object.fromEntries(Object.entries(entries).map(([k,el])=>[k,el.value]));
      form.addEventListener('input',()=>{practiceEdits.set(id,{...read(),version:edit?.version ?? cue.version});});
      const feedback=node('p',savedPractice===id?'Practice result saved.':'','small');feedback.setAttribute('role','status');
      const submit=node('button','Save practice result','secondary');submit.type='submit';
      form.addEventListener('submit',async event=>{
        event.preventDefault();
        if (savingPractice || !form.reportValidity()) return;
        const input=read(), draftVersion=practiceEdits.get(id)?.version ?? cue.version;
        if (+input.practiceSuccess > +input.practiceTotal) { feedback.textContent='Successful actions cannot exceed opportunities.';return; }
        savingPractice=true;fields.disabled=true;submit.disabled=true;feedback.textContent='Saving…';
        try {
          await ask('coach:assessment-practice',{payload:{sessionId:context.selected,caseId:cue.caseId,trainingId:cue.trainingId,
            expectedVersion:draftVersion,practiceSuccess:+input.practiceSuccess,practiceTotal:+input.practiceTotal,delivered:input.delivered}});
          if (key!==planKey) return;
          practiceEdits.delete(id);savedPractice=id;
          displayedCues=undefined;window.dispatchEvent(new CustomEvent('coach:request-context'));
          feedback.textContent='Practice result saved.';
        } catch (error) {
          feedback.textContent=error.code==='ASSESSMENT_CHANGED'?'This result changed. Reload it before editing again.':error.message;
          if (error.code==='ASSESSMENT_CHANGED') feedback.append(button('Reload saved result',()=>{
            practiceEdits.delete(id);window.dispatchEvent(new CustomEvent('coach:reload-assessment-cues'));
          }));
        } finally { savingPractice=false;fields.disabled=false;submit.disabled=false; }
      });
      form.append(fields,submit,feedback);card.append(form);mount.append(card);
    }
  }
  window.addEventListener('coach:context',event => {
    const next = event.detail;
    showSessionCues(next);
    if (next?.tab !== 'assessments' || !next.profile) { if (context) clear(); return; }
    const same = context && context.profile.email === next.profile.email && context.profile.sessionVersion === next.profile.sessionVersion &&
      context.profile.role === next.profile.role && context.profile.familyAccess === next.profile.familyAccess && context.sessions === next.sessions;
    if (same) { context = next; return; }
    clear(); context = next; loadList();
  });
  window.dispatchEvent(new CustomEvent('coach:request-context'));
})();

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
  let page = 0, epoch = 0, listRead = 0, dirty = false, saving = false, loading = false, message = '', failure = false, conflict = false;
  let offered = null, requestedMoment = null, quick = {}, clockTimer;
  let planKey = '', displayedCues, savingPractice = false, savedPractice = '';
  const practiceEdits = new Map();
  const expanded = new Set();
  const rowId = (rows,prefix) => prefix + (Math.max(0,...rows.map(r => Number(r.id.slice(1)))) + 1);
  const linkFor = e => e.logId && (current.linkedObservations?.[e.logId] || (samePlayerOffer() && offered.id === e.logId ? offered : null));
  const momentLabel = e => {
    const source = linkFor(e);
    return [e.id,source?.moment || e.time,source?.observed || e.action || (e.logId ? 'Profile observation' : '')].filter(Boolean).join(' · ');
  };
  function permitted(mode) {
    const {intake,permissions} = draft.packet;
    return !!permissions.reference && (intake.mode===mode || intake.mode==='Combined') &&
      (mode==='Live' ? permissions.live : permissions.video)==='Confirmed';
  }
  const view = node('div');
  const unmarked = () => !!(quick.note?.trim() || quick.time?.trim());
  const samePlayerOffer = () => offered && offered.playerId === draft?.playerId;
  const status = node('p', '', 'assessment-status small');
  status.setAttribute('role','status');
  status.setAttribute('aria-live','polite');
  const announce = (value = '', error = false) => {
    message = value; failure = error; status.textContent = value; status.classList.toggle('assessment-error', error);
    const feedback=host.querySelector('.assessment-quick-feedback');
    if (feedback) {feedback.textContent=value || quick.last || '';feedback.classList.toggle('assessment-error',error);}
  };
  function resetCase() {
    current = null; draft = null; quick = {}; clearInterval(clockTimer); dirty = false; conflict = false; page = 0; expanded.clear();
  }
  function clear() {
    epoch++; desk = null; context = null; resetCase(); focusPlayer = null; offered = null; requestedMoment = null; playerOptions = [];
    saving = false; loading = false; query = ''; filterStage = ''; announce(); view.replaceChildren(); host.replaceChildren();
  }
  window.CoachAssessments = Object.freeze({
    isBusy:() => saving || savingPractice, isDirty:() => dirty || unmarked() || practiceEdits.size>0,
    discard() { resetCase(); practiceEdits.clear(); },
    hasPracticeEdits:()=>practiceEdits.size>0,
    discardPractice:()=>practiceEdits.clear(),
    forPlayer(player, detail={}) {
      if (!context || !player?.id) return;
      focusPlayer = {id:player.id, name:player.name}; offered = detail.observation ? {...detail.observation,playerId:player.id} : null;
      requestedMoment = detail.caseId ? {caseId:detail.caseId,evidenceId:detail.evidenceId} : null;
      query = ''; filterStage = '';
      if (requestedMoment && desk) openCase(requestedMoment.caseId);
      else render();
    }
  });

  function startCase(value) {
    resetCase(); current = value; draft = clone(value);
    if (value.id && (samePlayerOffer() || requestedMoment)) page = 1;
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
  async function refreshDirectory() {
    const run = epoch, read = ++listRead, openId = current?.id;
    try {
      const next = await api('list');
      if (epoch !== run || listRead !== read) return;
      desk = next;
      if (openId && current?.id === openId && !next.cases.some(c => c.id === openId)) {
        epoch++; saving = false; loading = false; resetCase(); offered = null; requestedMoment = null; focusPlayer = null;
        announce('This assessment is no longer available to your account.',true); render();
      } else if (!draft && !loading) {
        const list=host.querySelector('.assessment-case-list');
        if (list) drawCases(list); else render();
      }
    } catch { /* Keep the current authorized view on a temporary connection failure. */ }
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
    if (saving || (dirty || unmarked()) && !confirm('Discard the unsaved assessment changes?')) return;
    resetCase(); loadList();
  }
  async function persist(payload, run) {
    try { return await api('save',payload); }
    catch (error) {
      if (error.code !== 'ASSESSMENT_CHANGED' || epoch !== run || !payload.id || payload.approve || !quick.pending) throw error;
      const moment = payload.packet.evidence.find(e => e.id === quick.pending);
      const withoutMoment = {...payload.packet,evidence:payload.packet.evidence.filter(e => e !== moment)};
      if (!moment?.captureId || payload.lead !== current.lead || JSON.stringify(withoutMoment) !== JSON.stringify(current.packet)) throw error;
      const latest = await api('get',{id:payload.id});
      if (epoch !== run) throw error;
      if (latest.packet.evidence.some(e => e.captureId === moment.captureId)) return latest;
      const unchanged = (rows,id) => {
        const find = packet => packet[rows].find(row => row.id === id);
        return JSON.stringify(find(current.packet)) === JSON.stringify(find(latest.packet));
      };
      if (!unchanged('sources',moment.sourceId) || !unchanged('priorities',moment.priorityId) ||
          latest.packet.intake.mode !== current.packet.intake.mode || JSON.stringify(latest.packet.permissions) !== JSON.stringify(current.packet.permissions) ||
          latest.packet.evidence.length >= 150) throw error;
      const packet = latest.packet;
      packet.evidence.push({...moment,id:rowId(packet.evidence,'E')});
      return api('save',{...payload,lead:latest.lead,expectedVersion:latest.version,packet});
    }
  }
  async function save(approve = false) {
    if (!draft || saving || conflict || !draft.playerId) return;
    const invalid = host.querySelector('.assessment-body input:invalid');
    if (invalid) { invalid.reportValidity(); return; }
    const run = epoch;
    const payload = {playerId:draft.playerId, lead:draft.lead, expectedVersion:draft.version, packet:draft.packet, approve,
      ...(draft.id ? {id:draft.id} : {requestId:draft.requestId})};
    if (new Blob([JSON.stringify(payload)]).size > 62000) { announce('Shorten long notes or use a source reference before saving.', true); return; }
    saving = true; announce('Saving…'); render();
    try {
      const result = await persist(payload,run);
      if (epoch !== run) return;
      if (result.id === current.id && !result.bookedSessions && !result.bookedSessionsUnavailable) {
        result.bookedSessions = current.bookedSessions;
        result.bookedSessionsUnavailable = current.bookedSessionsUnavailable;
      }
      current = result; draft = clone(result); dirty = false;
      if (offered && result.packet.evidence.some(e=>e.logId===offered.id)) offered = null;
      const marked = quick.pending;
      if (marked) {
        quick.last = 'Saved at ' + quick.markTime + ' · ' + quick.markLabel;
        quick.pending = ''; quick.note = ''; quick.time = '';
      }
      announce(approve ? 'Coach approval recorded.' : marked ? quick.last : unmarked() ? 'Assessment saved. Mark the moment to save its time and note.' : 'Assessment saved.');
    } catch (error) {
      if (epoch !== run) return;
      if (error.code === 'ASSESSMENT_UNAVAILABLE') {
        resetCase(); desk = null; playerOptions = []; focusPlayer = null; offered = null; requestedMoment = null;
      }
      conflict = error.code === 'ASSESSMENT_CHANGED';
      announce(error.message, true);
    } finally {
      if (epoch === run) {
        saving = false; render();
        if (quick.focusAction && page === 1) {
          host.querySelector('[data-capture-action="' + (quick.pending ? 'retry' : quick.focusAction) + '"]')?.focus({preventScroll:true});
          quick.focusAction = '';
        } else if (page !== 1) host.querySelector('[data-save-case]')?.focus({preventScroll:true});
      }
    }
  }
  function changed() {
    dirty = true; announce('Unsaved changes');
    if (draft) {
      const state=host.querySelector('[data-save-state]'); if (state) state.textContent='Unsaved edits';
      const stage=host.querySelector('.assessment-case-title .assessment-stage');
      if (stage) stage.textContent=draft.packet.intake.stage || 'Enquiry';
      const footer=host.querySelector('.assessment-editor > .assessment-toolbar');
      if (footer && !footer.firstChild && !conflict) {
        const finish=button('Save changes',() => save(),'button'); finish.disabled=!draft.playerId; footer.append(finish);
      }
    }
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
    return context.sessions.filter(s => s.status !== 'Cancelled' && s.players?.some(p =>
      p.playerId === playerId && !p.profileRemoved &&
      (p.actualAttendance === 'Present' || p.response !== 'no' && p.status !== 'Unavailable')));
  }
  function sessionOptions() {
    const sessions = current.bookedSessions ?? ownSessionsFor(draft.playerId);
    return sessions.map(s => [s.id, [s.date,s.time,s.label || s.location].filter(Boolean).join(' · ')]);
  }
  function matchesObservation(source, observation) {
    const mode = observation.kind === 'video' ? 'Video' : 'Live';
    return source.mode === mode && (!source.date || !observation.matchDate || source.date === observation.matchDate);
  }
  function options(spec, data) {
    const p = draft.packet;
    if (spec.options) return spec.options.map(v => [v,v]);
    if (spec.type === 'fixtureSource') return p.sources.filter(s=>s.id!==data.id && s.sample===data.sample && (!data.date || !s.date || s.date===data.date)).map(s=>[s.id,[s.id,s.fixture,s.date,s.sample].filter(Boolean).join(' · ')]);
    if (spec.type === 'source') {
      const observation = spec.key === 'sourceId' && linkFor(data);
      const sources = observation ? p.sources.filter(s => matchesObservation(s,observation)) : p.sources;
      return sources.map(s => [s.id, [s.id,s.fixture,s.sample,s.mode].filter(Boolean).join(' · ')]);
    }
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
    const put = v => {
      data[spec.key] = v; changed();
      if (['sample','mode','fixture'].includes(spec.key) && draft.packet.sources.includes(data)) {
        if (spec.key === 'sample' || spec.key === 'mode') data.reviewState = 'Pending';
        if (spec.key !== 'fixture') render();
      }
    };
    const choices = options(spec,data), value = data[spec.key];
    if (choices) {
      const label=selectInput(spec.label,choices,value,put);
      if (spec.type === 'session' && value && !choices.some(([id]) => id === value)) {
        const cancelled=context.sessions.find(s => s.id===value && s.status==='Cancelled');
        if (cancelled) {
          const option=label.querySelector('select').selectedOptions[0];
          option.textContent=[cancelled.date,cancelled.label || cancelled.location,'Cancelled'].filter(Boolean).join(' · ');
          option.disabled=true;
        }
      }
      return label;
    }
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
    rows.push({id, ...(s.key === 'sources' ? {sample:'Baseline',reviewState:'Pending'} : s.key === 'evidence' ? {code:'Uncoded'} : {})});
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
      if (f.key === 'reviewState' || s.key === 'review' && ['baselineReviewed','followupReviewed'].includes(f.key)) continue;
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
      card.append(title);
      function showFields() {
        if (!card.open) {
          expanded.delete(row.id);
          while (title.nextSibling) title.nextSibling.remove();
          return;
        }
        expanded.add(row.id);
        if (title.nextSibling) return;
        card.append(renderFields(s,row),button('Remove '+s.singular,() => removeRow(s,row)));
        if (s.key === 'training' && row.sessionId && ownSessionsFor(draft.playerId).some(s => s.id === row.sessionId)) {
          card.append(button('Open booked session plan',() => {
            window.dispatchEvent(new CustomEvent('coach:open-session',{detail:{sessionId:row.sessionId,tab:'plan',workspaceView:'plan'}}));
          }));
        }
      }
      if (card.open) showFields();
      card.addEventListener('toggle',() => { if (card.isConnected) showFields(); });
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
    const sources = p.sources.filter(s => matchesObservation(s,offered));
    const matches = sources.filter(s => s.fixture === offered.matchLabel);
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
        p.sources.push({id:sourceId,fixture:offered.matchLabel,date:offered.matchDate,mode,sample:chosen,reviewState:'Pending'});
      }
      const id=rowId(p.evidence,'E');
      p.evidence.push({id,logId:offered.id,sourceId,code:'Uncoded'});
      expanded.add(id); changed(); save();
    },'button'));
    return box;
  }

  function quickCapture() {
    const p = draft.packet, box = node('section','','assessment-section assessment-quick');
    box.append(node('h3','Quick capture'));
    const sources = p.sources.filter(s => s.mode && s.sample);
    if (!sources.length) {
      box.append(node('p','Choose a match and observation type to start recording.','small'),
        button('Set up a match',() => {
          const section = desk.form.find(s => s.key === 'sources');
          const incomplete = p.sources.find(s => !s.mode || !s.sample);
          if (!incomplete) { addRow(section); return; }
          expanded.add(incomplete.id); render();
          host.querySelector('[data-row="'+incomplete.id+'"] summary').focus();
        }));
      return box;
    }
    if (quick.sourceId === undefined && sources.length === 1) quick.sourceId = sources[0].id;
    const source = sources.find(s => s.id === quick.sourceId);
    const priority = p.priorities.find(v => v.id === quick.priorityId) ||
      (quick.priorityId === undefined && p.priorities.length === 1 ? p.priorities[0] : null);
    const choices = node('div','','assessment-fields assessment-capture-choices');
    const fixtures = selectInput('Capture fixture',sources.map(s =>
      [s.id,[s.fixture || s.id,s.date,s.sample].filter(Boolean).join(' · ')]),source?.id,id => {
      if ((unmarked() || quick.started || quick.pausedSeconds !== undefined) &&
          !confirm('Change fixtures and clear this clock and unmarked entry?')) {
        fixtures.querySelector('select').value = source?.id || ''; return;
      }
      quick = {sourceId:id}; announce(); render();
      host.querySelector('[data-capture-fixture]')?.focus({preventScroll:true});
    },'Choose a fixture');
    const fixtureSelect = fixtures.querySelector('select');
    fixtureSelect.dataset.captureFixture = ''; fixtureSelect.disabled = !!quick.pending;
    choices.append(fixtures);
    if (source && p.priorities.length) {
      const priorities = selectInput('Capture priority',p.priorities.map(v=>[v.id,v.title || v.id]),priority?.id,id => {
        quick.priorityId=id; render(); host.querySelector('[data-capture-priority]')?.focus({preventScroll:true});
      },'Mark without scoring');
      const select = priorities.querySelector('select'); select.dataset.capturePriority=''; select.disabled=!!quick.pending;
      const pick=node('details','','assessment-priority-choice'); pick.open=!!quick.editPriority;
      pick.append(node('summary',priority ? 'Priority · '+(priority.title || priority.id) : 'Choose a scoring priority'),priorities);
      pick.addEventListener('toggle',()=>{if (pick.isConnected) quick.editPriority=pick.open;});
      choices.append(pick);
    }
    box.append(choices);
    if (!source) { box.append(node('p','Choose the match you are watching.','small')); return box; }
    if (!permitted(source.mode)) {
      box.append(button('Confirm match permission in Intake',()=>goToPage(0))); return box;
    }

    const live = source.mode === 'Live';
    const format = seconds => Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
    const elapsed = () => quick.started ? Math.max(0,Math.floor((Date.now()-quick.started)/1000)) : quick.pausedSeconds;
    const timeLabel = node('label',live?'Match minute or clock offset':'Original video timestamp');
    const time = node('input');
    time.placeholder = live ? 'e.g. 17:30' : 'e.g. 08:14'; time.maxLength=24; time.value=quick.time || '';
    time.disabled = !!quick.pending;
    time.addEventListener('input',()=>{quick.time=time.value;}); timeLabel.append(time);

    if (live) {
      const timer = node('div','','assessment-clock'), face = node('div','','assessment-clock-face');
      const clock = node('span',elapsed() === undefined ? '–:––' : format(elapsed()),'assessment-clock-time');
      clock.setAttribute('role','timer'); clock.setAttribute('aria-label','Elapsed match time');
      face.append(node('span',quick.started ? 'Match clock running' : quick.pausedSeconds !== undefined ? 'Match clock paused' : 'Match clock','small'),clock);
      const toggle = button(quick.started ? 'Pause clock' : quick.pausedSeconds !== undefined ? 'Resume clock' : 'Start match clock',() => {
        if (quick.started) { quick.pausedSeconds=elapsed(); quick.started=null; }
        else {
          let seconds = quick.pausedSeconds ?? 0;
          if (quick.time?.trim()) {
            const offset = /^(\d{1,3})(?::([0-5]\d))?$/.exec(quick.time.trim());
            if (!offset) { announce('Enter minutes or minutes:seconds, for example 17:30.',true); return; }
            seconds=Number(offset[1])*60+Number(offset[2] || 0); quick.time='';
          }
          quick.started=Date.now()-seconds*1000; quick.editTime=false;
        }
        render(); host.querySelector('[data-clock-toggle]')?.focus({preventScroll:true});
      });
      toggle.dataset.clockToggle=''; toggle.disabled=!!quick.pending;
      if (quick.started) clockTimer=setInterval(()=>{clock.textContent=format(elapsed());},500);
      timer.append(face,toggle); box.append(timer);
    } else {
      const video=node('div','','assessment-fields'); video.append(timeLabel); box.append(video);
    }
    const actions = node('div','','assessment-quick-actions');
    function mark(code,label) {
      if (saving || conflict || quick.pending) return;
      if (!draft.playerId || p.evidence.length >= 150) { announce('Choose a player and make sure the assessment has room for another moment.',true); return; }
      const manual=(quick.time || '').trim();
      const stamp=manual || (live && elapsed() !== undefined ? format(elapsed()) : '');
      const valid = live ? /^(?:\d{1,3}(?::[0-5]\d)?|\d{1,3}\+\d{1,2})$/ : /^(?:\d{1,3}:[0-5]\d|\d{1,2}:[0-5]\d:[0-5]\d)$/;
      if (!valid.test(stamp)) {
        quick.editTime=true;
        if (live) time.closest('details').open=true;
        time.focus();
        announce(live?'Start the match clock or enter a match minute, such as 17:30 or 45+2.':'Enter the original video time, for example 08:14.',true); return;
      }
      const id=rowId(p.evidence,'E'), scored=code==='Success' || code==='Other outcome';
      p.evidence.push({id,captureId:crypto.randomUUID(),sourceId:source.id,time:stamp,priorityId:priority?.id || '',code,
        action:(quick.note || '').trim() || (scored ? priority.title || 'Measured opportunity' : ''),
        outcome:scored ? (code==='Success' ? priority.success || 'Met the measure' : 'Did not meet the measure') : '',
        limit:code==='Excluded' ? 'Could not judge this moment.' : ''});
      quick.pending=id; quick.markTime=stamp; quick.markLabel=label; quick.markCode=code; quick.focusAction=code;
      changed(); save();
    }
    function captureButton(label,code,style) {
      const action=button(label,()=>mark(code,label),style);
      action.dataset.captureAction=code; action.disabled=conflict; return action;
    }
    if (quick.pending) {
      const retry=button('Retry saving moment',()=>{quick.focusAction=quick.markCode;save();},'button');
      retry.dataset.captureAction='retry'; retry.disabled=conflict; actions.append(retry);
    } else {
      if (priority) actions.append(captureButton(priority.metLabel || 'Met the measure','Success','button'),
        captureButton(priority.otherLabel || 'Other outcome','Other outcome','secondary assessment-other'));
      actions.append(captureButton('Mark moment','Uncoded',priority?'secondary':'button'),
        captureButton('Couldn’t see','Excluded','secondary'));
    }
    box.append(actions);
    const feedback=node('p',failure ? message : quick.last || (saving?'Saving…':''),'small assessment-quick-feedback');
    feedback.classList.toggle('assessment-error',failure); box.append(feedback);
    const noteLabel=node('label','Short note (optional)'), note=node('input');
    note.maxLength=600; note.value=quick.note || ''; note.disabled=!!quick.pending;
    note.addEventListener('input',()=>{quick.note=note.value;}); noteLabel.append(note);
    const extras=node('div','','assessment-fields assessment-capture-extras');
    if (live) {
      const adjust=node('details','','assessment-adjust'); adjust.open=!!quick.editTime;
      adjust.append(node('summary','Enter a match minute'),timeLabel);
      adjust.addEventListener('toggle',()=>{if(adjust.isConnected) quick.editTime=adjust.open;});
      extras.append(adjust);
    }
    extras.append(noteLabel); box.append(extras);
    if (priority?.success) box.append(node('p','Success · '+priority.success,'small assessment-measure'));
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
    review.append(node('p',dirty ? 'Save to update the match comparison.' : !current.counts.length ? 'Set a development priority and code match moments to see the comparison.' : '', 'small assessment-comparison-hint'));
    const fixtures=current.fixtures || [];
    const groups=sample=>fixtures.filter(f=>f.sample===sample);
    for (const p of current.counts) {
      const sample = (name,x) => {
        const matches=groups(name);
        if (!matches.length) return 'Awaiting fixture';
        if (matches.length>1) return matches.filter(f => f.reviewed).length+' of '+matches.length+' fixtures reviewed';
        if (!x) return 'Pending review';
        const match=matches[0], row=match?.priorities.find(q=>q.id===p.id);
        if (match?.unassigned || row?.uncoded) return x.total ? x.success+' / '+x.total+' · coding incomplete' : 'Awaiting coding';
        return !x.total ? 'Unmeasured · 0 opportunities' : x.success+' / '+x.total;
      };
      const card = node('article','','assessment-counts');
      card.append(node('strong',p.title || p.id), node('span','Baseline · ' + sample('Baseline',p.baseline)), node('span','Follow-up · ' + sample('Follow-up',p.followup)));
      if (groups('Baseline').length===1 && groups('Follow-up').length===1 && p.baseline?.total && p.followup?.total &&
          fixtures.every(f => !f.unassigned && !f.priorities.find(q => q.id===p.id)?.uncoded)) {
        const change = 100 * (p.followup.success / p.followup.total - p.baseline.success / p.baseline.total);
        card.append(node('span',change===0?'Same success rate':'Change in success rate · '+(change>0?'+':'')+Number(change.toFixed(1))+' percentage points','assessment-rate'));
      }
      review.append(card);
    }
    if (fixtures.length) review.append(node('h4','Results by fixture'));
    for (const match of fixtures) {
      const card=node('article','','assessment-fixture');
      const head=node('div','','assessment-fixture-head'), meta=node('div');
      meta.append(node('strong',match.fixture),node('p',[match.sample,match.date,match.role,match.coverage].filter(Boolean).join(' · '),'small'));
      const sourceIds = new Set(match.sourceIds);
      const sources = draft.packet.sources.filter(s => sourceIds.has(s.id));
      const legacy = draft.packet.review[match.sample==='Baseline'?'baselineReviewed':'followupReviewed'];
      const state = sources.length && sources.every(s => (s.reviewState || legacy) === 'Reviewed') ? 'Reviewed' : 'Pending';
      const reviewState = selectInput('Fixture review',[['Pending','Pending review'],['Reviewed','Reviewed']],state,value => {
        for (const source of sources) source.reviewState=value;
        changed();
        review.querySelector('.assessment-comparison-hint').textContent='Save to update the match comparison.';
      });
      reviewState.querySelector('option[value=""]').remove();
      reviewState.querySelector('select').setAttribute('aria-label','Review '+match.fixture); head.append(meta,reviewState); card.append(head);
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
  function goToPage(index) {
    if (saving) return;
    const invalid=host.querySelector('.assessment-body input:invalid');
    if (invalid) { invalid.reportValidity(); return; }
    page=index; render();
    const navigation=host.querySelector('.assessment-section-picker select');
    (navigation?.offsetWidth ? navigation : host.querySelector('[aria-current="step"]'))?.focus({preventScroll:true});
  }
  function editor() {
    const wrapper = node('div','','assessment-editor');
    const top=node('header','','assessment-case-header');
    const backButton=button('All assessments',back,'secondary assessment-back');
    const heading=node('div','','assessment-case-title');
    heading.append(node('h2',draft.playerName || 'New assessment'),node('span',draft.packet.intake.stage || 'Enquiry','assessment-stage'));
    const state=node('span',failure ? 'Save needs attention' : saving ? 'Saving…' : dirty ? 'Unsaved edits' : draft.id ? 'Saved' : 'New case','small assessment-save-state');
    state.dataset.saveState=''; state.setAttribute('aria-hidden','true');
    if (draft.playerId && (context.profile.familyAccess || context.sessions.some(s => s.players?.some(p => p.playerId === draft.playerId && !p.profileRemoved)))) {
      heading.append(playerCardButton(draft.playerId));
    }
    top.append(backButton,state,heading);
    const saveButton=button(saving?'Saving…':'Save assessment',()=>save(),'button');
    saveButton.dataset.saveCase=''; saveButton.disabled=saving || conflict || !draft.playerId; top.append(saveButton);
    wrapper.append(top);
    const tabs = node('nav','','assessment-tabs'); tabs.setAttribute('aria-label','Assessment sections');
    pages.forEach(([label],i) => {
      const action = button(label,() => goToPage(i)); action.disabled = saving;
      if (page === i) action.setAttribute('aria-current','step');
      tabs.append(action);
    });
    const picker=selectInput('Assessment section',pages.map(([title],i) => [String(i),title]),String(page),v => goToPage(Number(v)));
    picker.className='assessment-section-picker'; picker.querySelector('select').setAttribute('aria-label','Assessment section'); picker.querySelector('option[value=""]').remove();
    picker.querySelector('select').disabled=saving;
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
      if (samePlayerOffer()) body.append(profileLink());
      body.append(quickCapture());
    }
    if (page === 0 && samePlayerOffer()) body.append(node('p','Confirm permission here, then open Match evidence to link the profile observation.','small'));
    if (page === 3 && current.bookedSessionsUnavailable) {
      body.append(node('p','Booked sessions could not be checked. Reopen the assessment to try again.','small'));
    }
    if (page === 4) matchResults(body);
    for (const key of pages[page].slice(1)) body.append(section(desk.form.find(s => s.key === key)));
    if (page === 2) reportControls(body);
    if (page === 5) pilotLog(body);
    const footer = node('div','','assessment-toolbar');
    if (dirty && !conflict) {
      const finish = button('Save changes',() => save(),'button');
      finish.disabled=saving || !draft.playerId; footer.append(finish);
    }
    if (conflict && !draft.id) footer.append(button('Check saved cases',back));
    if (conflict && draft.id) footer.append(button('Reopen saved version',() => {
      if (confirm('Discard this draft and reopen the latest saved version?')) openCase(draft.id);
    }));
    wrapper.append(tabs, picker, body, footer); return wrapper;
  }
  function drawCases(list) {
    list.replaceChildren();
    const matches = desk.cases.filter(c => (!focusPlayer || c.playerId === focusPlayer.id) &&
      (!filterStage || c.stage === filterStage) && [c.playerName,c.priority,c.coach].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
    if (!matches.length) {
      const filtered=!!(query.trim() || filterStage);
      list.append(node('p',filtered ? 'No assessments match these filters.' : focusPlayer ? 'No assessment yet for '+focusPlayer.name+'.' : 'Start the first assessment from an existing player record.','empty-state'));
      if (filtered) list.append(button('Clear filters',() => {
        query=''; filterStage=''; render(); host.querySelector('input[type="search"]')?.focus();
      }));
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
      focusPlayer = null; offered = null; requestedMoment = null; query = ''; filterStage = ''; render();
    }));
    const filters = node('div','','assessment-fields'), list = node('div','','assessment-case-list');
    const label = node('label','Find an assessment'), search = node('input');
    search.type = 'search'; search.value = query; search.placeholder = 'Player, priority or coach';
    search.addEventListener('input',() => { query = search.value; drawCases(list); }); label.append(search);
    const stages = desk.form[0].fields.find(f => f.key === 'stage').options;
    filters.append(label,selectInput('Filter by status',stages.map(s => [s,s]),filterStage,v => {filterStage = v; drawCases(list);},'All statuses'));
    wrapper.append(top);
    if (offered) wrapper.append(node('p','Choose an assessment for the moment at '+offered.moment+' · '+offered.observed));
    drawCases(list); wrapper.append(filters, list, guide()); return wrapper;
  }
  function render() {
    clearInterval(clockTimer);
    if (!context) return;
    status.textContent = message; status.classList.toggle('assessment-error',failure);
    if (host.firstChild !== view) host.replaceChildren(view,status);
    if (loading) { view.replaceChildren(node('p','Loading assessments…','small')); return; }
    if (!desk) { view.replaceChildren(button('Try again',loadList)); return; }
    view.replaceChildren(draft ? editor() : directory());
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
      form.addEventListener('input',()=>{practiceEdits.set(id,{...read(),version:edit?.version ?? cue.version,practiceRevision:edit?.practiceRevision ?? cue.practiceRevision});});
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
            expectedVersion:draftVersion,practiceRevision:practiceEdits.get(id)?.practiceRevision ?? cue.practiceRevision,practiceSuccess:+input.practiceSuccess,practiceTotal:+input.practiceTotal,delivered:input.delivered}});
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
      context.profile.role === next.profile.role && context.profile.familyAccess === next.profile.familyAccess;
    if (same) {
      const rosterChanged = context.sessions !== next.sessions;
      context = next;
      if (rosterChanged && desk) refreshDirectory();
      return;
    }
    clear(); context = next; loadList();
  });
  window.dispatchEvent(new CustomEvent('coach:request-context'));
})();

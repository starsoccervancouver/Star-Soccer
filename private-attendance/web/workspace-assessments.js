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
  let captureFocus=false, momentQuery='', momentLimit=8;
  const disclosures=new Set();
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
    current = null; draft = null; quick = {}; captureFocus=false; momentQuery=''; momentLimit=8; disclosures.clear(); clearInterval(clockTimer); dirty = false; conflict = false; page = 0; expanded.clear();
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

  function startCase(value, capture=false) {
    resetCase(); current = value; draft = clone(value);
    const packet=value.packet;
    if (value.id && packet.intake.goal && (permitted('Live') || permitted('Video')) && packet.intake.stage!=='Waiting for information') {
      page=value.approval ? (packet.training.some(t=>t.delivered) || packet.intake.stage==='Reviewed'?4:3) : packet.evidence.length?2:1;
    }
    captureFocus=capture && !samePlayerOffer() && !requestedMoment;
    if (value.id && (captureFocus || samePlayerOffer() || requestedMoment)) page = 1;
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
      const record = await api('get', {id,...(capture && !offered && !requestedMoment ? {view:'capture'} : {})});
      if (epoch === run) startCase(record,capture);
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
    const moment=quick.pending && payload.packet.evidence.find(e => e.id===quick.pending);
    if (!quick.isolated || !moment || !payload.id || payload.approve) return api('save',payload);
    const {id:localId,...entry}=moment;
    const getLatest=() => api('get',{id:payload.id,...(captureFocus?{view:'capture'}:{})});
    async function append(base) {
      const result=await api('capture',{id:base.id,expectedVersion:base.version,moment:entry});
      if (epoch!==run) return;
      if (result.refresh) return getLatest();
      return {...base,version:result.version,approval:result.approval,counts:result.counts,fixtures:result.fixtures,
        history:[result.entry,...base.history],packet:{...base.packet,intake:{...base.packet.intake,stage:result.entry.stage},
          evidence:[...base.packet.evidence,result.moment]}};
    }
    try { return await append(current); }
    catch (error) {
      if (error.code!=='ASSESSMENT_CHANGED' || epoch!==run) throw error;
      const latest=await getLatest();
      if (epoch!==run) throw error;
      if (latest.packet.evidence.some(e => e.captureId===entry.captureId)) return latest;
      const unchanged=(key,id) => JSON.stringify(current.packet[key].find(r => r.id===id)) ===
        JSON.stringify(latest.packet[key].find(r => r.id===id));
      if (!unchanged('sources',entry.sourceId) || !unchanged('priorities',entry.priorityId) ||
          latest.packet.intake.mode!==current.packet.intake.mode ||
          JSON.stringify(latest.packet.permissions)!==JSON.stringify(current.packet.permissions)) throw error;
      return append(latest);
    }
  }
  async function save(approve = false) {
    if (!draft || saving || conflict || !draft.playerId) return;
    const invalid = host.querySelector('.assessment-body input:invalid');
    if (invalid) { invalid.reportValidity(); return; }
    const run = epoch;
    const payload = {playerId:draft.playerId, lead:draft.lead, expectedVersion:draft.version, packet:draft.packet, approve,
      ...(draft.id ? {id:draft.id} : {requestId:draft.requestId})};
    if (!quick.isolated && new Blob([JSON.stringify(payload)]).size > 62000) { announce('Shorten long notes or use a source reference before saving.', true); return; }
    saving = true; announce('Saving…');
    if (captureFocus) {
      host.querySelector('.assessment-body').disabled=true;
      host.querySelector('.assessment-back').disabled=true;
    } else render();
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
        quick.pending = ''; quick.note = ''; quick.time = ''; quick.isolated=false; quick.noteOpen=false;
      }
      announce(approve ? 'Coach approval recorded.' : marked ? quick.last : unmarked() ? 'Assessment saved. Mark the moment to save its time and note.' : 'Assessment saved.');
      return true;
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
    quick.isolated=false;
    dirty = true; announce('Unsaved changes');
    if (draft) {
      const stage=host.querySelector('.assessment-case-title .assessment-stage');
      if (stage) stage.textContent=draft.packet.intake.stage || 'Enquiry';
    }
    const saveButton = host.querySelector('[data-save-case]');
    if (saveButton) {saveButton.hidden=false;saveButton.disabled=saving || conflict || !draft.playerId;}
    const nextStep=host.querySelector('[data-next-step]');if(nextStep) nextStep.disabled=saving || conflict || !draft.playerId;
    const approve=host.querySelector('[data-approve]'); if (approve) approve.hidden=false;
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
    if (spec.key==='mode' && data===p.intake) return [['Live','At the match'],['Video','On video'],['Combined','Both']];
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
      if (spec.key==='mode' && data===draft.packet.intake) {
        render();host.querySelector('[data-intake-mode]')?.focus({preventScroll:true});
      }
      if (['sample','mode','fixture'].includes(spec.key) && draft.packet.sources.includes(data)) {
        if (spec.key === 'sample' || spec.key === 'mode') data.reviewState = 'Pending';
        if (spec.key !== 'fixture') render();
      }
    };
    const choices = options(spec,data), value = data[spec.key];
    if (choices) {
      const label=selectInput(spec.label,choices,value,put);
      if (data===draft.packet.intake && spec.key==='mode') label.querySelector('select').dataset.intakeMode='';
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
      if (!rows.length) return box;
      const choices=node('div','','assessment-checklist');
      let limit=8,search='';
      function drawChoices() {
        const matches=rows.filter(e=>!search || momentLabel(e).toLowerCase().includes(search));
        choices.replaceChildren();
        for (const e of matches.slice(0,limit)) {
          const label=node('label'),check=node('input');
          check.type='checkbox'; check.checked=!!data[spec.key]?.includes(e.id);
          label.append(check,document.createTextNode(momentLabel(e)));
          check.addEventListener('change',()=>{
            const selected=new Set(data[spec.key] || []);
            if (check.checked) selected.add(e.id); else selected.delete(e.id);
            put([...selected]);
          });
          choices.append(label);
        }
        if (!matches.length) choices.append(node('p','No matching moments.','small'));
        if (matches.length>limit) choices.append(button('Show more moments',()=>{
          const previous=limit;limit+=8;drawChoices();choices.querySelectorAll('input')[previous]?.focus();
        }));
      }
      if (rows.length>limit) {
        const label=node('label','Search baseline moments','assessment-search'),input=node('input');
        input.type='search';input.placeholder='Time or observation';
        input.addEventListener('input',()=>{search=input.value.trim().toLowerCase();limit=8;drawChoices();});
        label.append(input);box.append(label);
      }
      drawChoices();box.append(choices);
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
    const sourceMode=draft.packet.intake.mode;
    let defaults={};
    if (s.key==='sources') defaults={sample:rows.some(r=>r.sample==='Baseline')?'Follow-up':'Baseline',
      mode:['Live','Video'].includes(sourceMode)?sourceMode:'',reviewState:'Pending'};
    if (s.key==='evidence') defaults={code:'Uncoded',sourceId:draft.packet.sources.length===1?draft.packet.sources[0].id:''};
    if (s.key==='training' && draft.packet.priorities.length===1) defaults.priorityId=draft.packet.priorities[0].id;
    rows.push({id,...defaults});
    if (s.key==='sources') disclosures.add('match-setup');
    if (s.key==='evidence') {momentQuery='';momentLimit=8;}
    expanded.add(id); changed(); render();
    const target=host.querySelector('[data-row="' + id + '"] > summary') || host.querySelector('.assessment-intake :is(input,select)');
    target?.focus();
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
    const secondary={
      sources:['Match details and footage',['sample',...(['Live','Video'].includes(draft.packet.intake.mode) && data.mode ? ['mode'] : []),'role','coverage','context','limits','reference','url','sameFixture']],
      evidence:['Context and second view',['secondSource','secondTime','situation','limit']],
      priorities:['Coaching details',['hypothesis','playerView','metLabel','otherLabel']],
      training:['Session details',['date','minutes','groupSize','equipment','drillId','adjustments']]
    }[s.key];
    const additional=[];
    for (const f of s.fields) {
      if (f.key==='reviewState' || s.key==='review' && ['baselineReviewed','followupReviewed'].includes(f.key)) continue;
      if (data.logId && ['time','action'].includes(f.key)) continue;
      if (secondary?.[1].includes(f.key)) additional.push(f);else fields.append(control(f,data));
    }
    if (additional.length) {
      const more=moreFields('fields-'+data.id,secondary[0],()=>{
        const options=node('div','','assessment-fields');
        for(const f of additional) options.append(control(f,data));
        return options;
      });
      more.classList.add('assessment-wide');fields.append(more);
    }
    return fields;
  }
  function entryCard(s,row) {
    const card=node('details','','assessment-row'),title=node('summary');
    function updateTitle() {
      if (s.key==='evidence') {
        const link=linkFor(row),stamp=link?.moment || row.time || row.id;
        const description=link?.observed || row.action || (row.logId?'Profile observation':'Match moment');
        const outcome=row.code && row.code!=='Uncoded'?row.code:'';
        title.className='assessment-moment-heading';
        title.setAttribute('aria-label',[stamp,description,outcome].filter(Boolean).join(', '));
        title.replaceChildren(node('span',stamp,'assessment-stamp'),node('span',description,'assessment-event-label'));
        if (outcome) title.append(node('small',outcome,'assessment-outcome'));
      } else if (s.key==='sources') title.textContent=row.fixture || ((row.sample || 'New')+' match');
      else title.textContent=[row.id,row.title || row.date || s.singular].join(' · ');
    }
    updateTitle();
    card.addEventListener('change',updateTitle);
    card.dataset.row=row.id;card.open=expanded.has(row.id);card.append(title);
    function showFields() {
      if(!card.open) {
        expanded.delete(row.id);while(title.nextSibling) title.nextSibling.remove();return;
      }
      expanded.add(row.id);if(title.nextSibling)return;
      card.append(renderFields(s,row),button('Remove '+s.singular,()=>removeRow(s,row)));
      if(s.key==='training' && row.sessionId && ownSessionsFor(draft.playerId).some(session=>session.id===row.sessionId)) {
        card.append(button('Open booked session plan',()=>window.dispatchEvent(new CustomEvent('coach:open-session',{
          detail:{sessionId:row.sessionId,tab:'plan',workspaceView:'plan'}}))));
      }
    }
    if(card.open)showFields();
    card.addEventListener('toggle',()=>{if(card.isConnected)showFields();});
    return card;
  }
  function section(s) {
    const isEvidence=s.key==='evidence', block=node('section','','assessment-section'+(isEvidence?' assessment-notebook':''));
    block.append(node('h3',isEvidence?'Recorded moments':s.title));
    if(!s.prefix){block.append(renderFields(s,draft.packet[s.key]));return block;}
    const rows=draft.packet[s.key];
    if(isEvidence) {
      const list=node('div','','assessment-event-list'), sourceNames=new Map(draft.packet.sources.map(m=>[m.id,m.fixture]));
      function draw() {
        const term=momentQuery.trim().toLocaleLowerCase();
        const ordered=rows.slice().reverse().filter(e=>!term || [momentLabel(e),e.code,e.outcome,sourceNames.get(e.sourceId)].join(' ').toLocaleLowerCase().includes(term));
        const visible=ordered.filter((r,i)=>i<momentLimit || expanded.has(r.id));
        list.replaceChildren(...visible.map(r=>entryCard(s,r)));
        if(!visible.length) list.append(node('p',term?'No matching moments.':'Your recorded moments will appear here.','small'));
        if(visible.length<ordered.length) {
          const older=button('Show earlier moments',()=>{
            momentLimit+=8;draw();
            list.querySelector('[data-row="'+ordered[Math.min(momentLimit-8,ordered.length-1)].id+'"] summary')?.focus();
          });
          list.append(older);
        }
      }
      if(rows.length>8) {
        const label=node('label','Find a moment','assessment-search'),input=node('input');
        input.type='search';input.placeholder='Time, fixture or observation';input.value=momentQuery;
        input.addEventListener('input',()=>{momentQuery=input.value;momentLimit=8;draw();});label.append(input);block.append(label);
      }
      draw();block.append(list);
    } else for(const row of rows)block.append(entryCard(s,row));
    if(rows.length<s.max)block.append(button('Add '+s.singular,()=>addRow(s)));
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
    const sources=p.sources.filter(s=>s.mode && s.sample);
    const source=sources.find(s=>s.id===quick.sourceId) || (quick.sourceId===undefined && sources.length===1 ? sources[0] : null);
    if (source) quick.sourceId=source.id;
    const priority=p.priorities.find(pr=>pr.id===quick.priorityId) || (quick.priorityId===undefined && p.priorities.length===1?p.priorities[0]:null);
    const title=node('h2',source ? source.fixture || source.sample+' match' : sources.length?'Choose a match':'Set up the match');
    title.tabIndex=-1;title.dataset.pageHeading='';
    const heading=node('header','','assessment-match-heading');
    heading.append(title);
    if(source) heading.append(node('p',[source.sample,source.date,source.mode==='Live'?'Live observation':'Video analysis'].filter(Boolean).join(' · '),'small'));
    box.append(heading);
    if (!sources.length) {
      box.append(button('Set up a match',async ()=>{
        await changeView(1);
        if (!draft || captureFocus) return;
        const section=desk.form.find(s=>s.key==='sources'),incomplete=p.sources.find(s=>!s.mode || !s.sample);
        if (!incomplete) {addRow(section);return;}
        disclosures.add('match-setup');expanded.add(incomplete.id);render();
        host.querySelector('[data-row="'+incomplete.id+'"] summary')?.focus();
      },'button assessment-primary'));return box;
    }
    const settings=node('div','','assessment-fields');
    const fixtures=selectInput('Capture fixture',sources.map(s=>[s.id,[s.fixture || s.id,s.date,s.sample].filter(Boolean).join(' · ')]),source?.id,id=>{
      if ((unmarked() || quick.started || quick.pausedSeconds!==undefined) &&
          !confirm('Change fixtures and clear this clock and unmarked entry?')) {
        fixtures.querySelector('select').value=source?.id || '';return;
      }
      quick={sourceId:id};disclosures.delete('capture-match');disclosures.delete('capture-extra');announce();render();
      host.querySelector('[data-page-heading]')?.focus({preventScroll:true});
    },'Choose a fixture');
    fixtures.querySelector('select').disabled=!!quick.pending;
    if(!source || sources.length>1) settings.append(fixtures);
    if(source && p.priorities.length) {
      const priorities=selectInput('Capture priority',p.priorities.map(v=>[v.id,v.title || v.id]),priority?.id,id=>{
        quick.priorityId=id;disclosures.delete('capture-match');render();host.querySelector('[data-page-heading]')?.focus({preventScroll:true});
      },'Record without scoring');
      priorities.querySelector('select').disabled=!!quick.pending;settings.append(priorities);
    }
    if(!source) {box.append(settings);return box;}
    if(!priority && quick.priorityId===undefined && p.priorities.length>1) disclosures.add('capture-match');
    if(settings.children.length) box.append(moreFields('capture-match',priority ? 'Focus · '+(priority.title || priority.id) : 'Match settings',()=>settings));
    if(!permitted(source.mode)) {
      box.append(node('p','Record permission before logging this match.'),
        button('Confirm match permission in Intake',()=>goToPage(0),'button assessment-primary'));return box;
    }

    const live = source.mode === 'Live';
    const format = seconds => Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
    const elapsed = () => quick.started ? Math.max(0,Math.floor((Date.now()-quick.started)/1000)) : quick.pausedSeconds;
    const timeLabel = node('label',live?'Match minute or clock offset':'Original video timestamp');
    const time = node('input');
    time.placeholder = live ? 'e.g. 17:30' : 'e.g. 08:14'; time.maxLength=24; time.value=quick.time || '';
    time.disabled = !!quick.pending; if (live) time.dataset.matchOffset='';
    time.addEventListener('input',()=>{quick.time=time.value;}); timeLabel.append(time);

    if (live) {
      const timer = node('div','','assessment-clock'), face = node('div','','assessment-clock-face');
      const clock = node('span',elapsed() === undefined ? '0:00' : format(elapsed()),'assessment-clock-time');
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
          quick.started=Date.now()-seconds*1000; disclosures.delete('capture-extra');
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
        if (live) {
          disclosures.add('capture-extra');render();
          host.querySelector('[data-match-offset]')?.focus();
        } else time.focus();
        announce(live?'Start the match clock or enter a match minute, such as 17:30 or 45+2.':'Enter the original video time, for example 08:14.',true); return;
      }
      const isolated=!!draft.id && !dirty;
      const id=rowId(p.evidence,'E'), scored=code==='Success' || code==='Other outcome';
      p.evidence.push({id,captureId:crypto.randomUUID(),sourceId:source.id,time:stamp,priorityId:priority?.id || '',code,
        action:(quick.note || '').trim() || (scored ? priority.title || 'Measured opportunity' : ''),
        outcome:scored ? (code==='Success' ? priority.success || 'Met the measure' : 'Did not meet the measure') : '',
        limit:code==='Excluded' ? 'Could not judge this moment.' : ''});
      quick.pending=id; quick.markTime=stamp; quick.markLabel=label; quick.markCode=code; quick.focusAction=code;
      changed(); quick.isolated=isolated; save();
    }
    function captureButton(label,code,style) {
      const action=button(label,()=>mark(code,label),style);
      action.dataset.captureAction=code; action.disabled=conflict; return action;
    }
    if (quick.pending) {
      const retry=button('Retry saving moment',()=>{quick.focusAction=quick.markCode;save();},'button assessment-primary');
      retry.dataset.captureAction='retry';retry.disabled=conflict || saving;actions.append(retry);
    } else if (priority) {
      actions.append(captureButton(priority.metLabel || 'Met the measure','Success','button assessment-positive'),
        captureButton(priority.otherLabel || 'Other outcome','Other outcome','button assessment-other'));
    } else actions.append(captureButton('Mark moment','Uncoded','button assessment-primary'));
    box.append(actions);
    const feedback=node('p',failure ? message : saving?'Saving…':quick.last || '','small assessment-quick-feedback');
    feedback.classList.toggle('assessment-error',failure);box.append(feedback);
    const fixture=current.fixtures?.find(f=>f.sourceIds.includes(source.id));
    const score=priority && fixture?.priorities.find(pr=>pr.id===priority.id);
    if (score) {
      const tally=node('p','','assessment-tally');
      tally.append(node('strong',score.success+' / '+score.total),document.createTextNode(' successful opportunities'));box.append(tally);
    }
    box.append(moreFields('capture-extra',live?'Notes and clock options':'Notes and other marks',()=>{
      const extras=node('div','','assessment-fields'), noteLabel=node('label','Short note (optional)'),note=node('input');
      note.maxLength=600;note.value=quick.note || '';note.disabled=!!quick.pending;
      note.addEventListener('input',()=>{quick.note=note.value;});noteLabel.append(note);extras.append(noteLabel);
      if(live) extras.append(timeLabel);
      if(!quick.pending) {
        const other=node('div','','assessment-minor-actions assessment-wide');
        if(priority) other.append(captureButton('Mark moment','Uncoded','secondary'));
        other.append(captureButton('Couldn’t see','Excluded','secondary'));extras.append(other);
      }
      if(priority?.success) extras.append(node('p','Success · '+priority.success,'small assessment-wide'));
      return extras;
    }));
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
      const approve = button('Save and approve report', () => save(true),'button assessment-primary');
      approve.dataset.approve='';approve.hidden=!!approval && !dirty;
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
  function moreFields(key,label,contents) {
    const panel=node('details','','assessment-more');
    const summary=node('summary',label);
    panel.open=disclosures.has(key);
    panel.append(summary);
    function display() {
      if (panel.open) {
        disclosures.add(key);
        if (!summary.nextSibling) panel.append(contents());
      } else {
        disclosures.delete(key);
        summary.nextSibling?.remove();
      }
    }
    // On construction render open fields immediately, so focus and links work on first paint.
    if (panel.open) display();
    panel.addEventListener('toggle',()=>{if(panel.isConnected) display();});
    return panel;
  }

  function intakeForm() {
    const group=node('section','','assessment-section assessment-intake');
    const first=node('div','','assessment-fields');
    const form=key => desk.form.find(s=>s.key===key);
    const field=(key,name) => control(form(key).fields.find(f=>f.key===name),draft.packet[key]);
    const {intake}=draft.packet;
    if (!draft.id && !focusPlayer) {
      const player=selectInput('Player record',labelledPlayers(),draft.playerId,id=>{
        draft.playerId=id; draft.playerName=playerOptions.find(p=>p.id===id)?.name || '';
        changed(); render();
      },'Choose a player');
      first.append(player);
    }
    first.append(field('intake','goal'),field('intake','mode'));
    const permissions=['Live','Video'].filter(mode=>intake.mode===mode || intake.mode==='Combined').map(mode=>mode.toLowerCase());
    if (permissions.length) {
      for (const key of permissions) first.append(field('permissions',key));
      first.append(field('permissions','reference'));
    }
    group.append(first);
    group.append(moreFields('intake-details','Case details and sharing',()=>{
      const extra=node('div','','assessment-fields');
      const lead=selectInput('Assigned coach',desk.leads.map(u=>[u.email,u.name]),draft.lead,email=>{draft.lead=email;changed();});
      if (context.profile.role==='coach') lead.querySelector('select').disabled=true;
      extra.append(lead);
      for (const f of form('intake').fields) if (!['goal','mode'].includes(f.key)) extra.append(control(f,intake));
      for (const f of form('permissions').fields) if (!permissions.includes(f.key) && !(permissions.length && f.key==='reference'))
        extra.append(control(f,draft.packet.permissions));
      return extra;
    }));
    return group;
  }

  async function changeView(index, focus=false, commit=false) {
    if (saving || loading) return;
    const invalid=host.querySelector('.assessment-body input:invalid');
    if (invalid) {invalid.reportValidity();return;}
    if (commit && (dirty || !draft?.id) && !await save()) return;
    if (!draft) return;
    // Pitch-side entry opens from the private case store. Fetch bookings and original
    // profile observations only when the coach asks to open the full case.
    if (!focus && current.captureView) {
      const id=current.id,run=epoch;
      loading=true;render();
      try {
        const latest=await api('get',{id});
        if (run!==epoch) return;
        if (!dirty) {current=latest;draft=clone(latest);}
        else {
          current={...current,captureView:false,bookedSessions:latest.bookedSessions,
            bookedSessionsUnavailable:latest.bookedSessionsUnavailable,linkedObservations:latest.linkedObservations,history:latest.history};
          draft.captureView=false;
        }
      } catch(error) {
        if(run===epoch) {
          loading=false;
          if(error.code==='ASSESSMENT_UNAVAILABLE') {resetCase();desk=null;focusPlayer=offered=requestedMoment=null;}
          announce(error.message,true);render();
        }
        return;
      }
      loading=false;
    }
    const firstMatch=commit && page===0 && index===1 && !draft.packet.sources.length && !samePlayerOffer() &&
      ['Live','Video','Combined'].includes(draft.packet.intake.mode);
    captureFocus=focus;page=index;announce();
    if (firstMatch) {
      addRow(desk.form.find(s=>s.key==='sources'));
      return;
    }
    render();
    const heading=host.querySelector('[data-page-heading]');
    heading?.focus({preventScroll:true});
    if (heading) heading.scrollIntoView({block:'nearest'});
  }
  const goToPage=index=>changeView(index);
  function conflictControls(parent) {
    if (!conflict) return;
    if (!draft.id) {parent.append(button('Check saved cases',back));return;}
    parent.append(button('Reopen saved version',()=>{
      if(confirm('Discard this draft and reopen the latest saved version?')) openCase(draft.id,captureFocus);
    }));
  }
  function editor() {
    const wrapper=node('div','','assessment-editor'+(captureFocus?' assessment-field-view':''));
    if (captureFocus) {
      const bar=node('header','','assessment-field-bar');
      const leave=button('Review moments',()=>changeView(1),'secondary assessment-back'); leave.disabled=saving;
      bar.append(leave,node('span',draft.playerName,'assessment-player-name'));
      const panel=node('fieldset','','assessment-body');panel.disabled=saving;panel.setAttribute('aria-label','Match capture');
      panel.append(quickCapture());conflictControls(panel);wrapper.append(bar,panel);return wrapper;
    }
    const top=node('header','','assessment-case-header');
    const backButton=button('All assessments',back,'secondary assessment-back');
    const picker=selectInput('Assessment section',pages.map(([title],i)=>[String(i),title]),String(page),async v=>{
      await goToPage(Number(v));
      if (select.isConnected) select.value=String(page);
    });
    picker.className='assessment-section-picker';const select=picker.querySelector('select');
    select.setAttribute('aria-label','Assessment section');select.querySelector('option[value=""]').remove();select.disabled=saving;
    const heading=node('div','','assessment-case-title'), title=node('h2',draft.playerName || 'New assessment');
    title.dataset.pageHeading='';title.tabIndex=-1;
    heading.append(title);
    if (draft.id) heading.append(node('span',draft.packet.intake.stage || 'Enquiry','assessment-stage'));
    const saveButton=button(saving?'Saving…':'Save assessment',()=>save(),'secondary assessment-save-draft');
    saveButton.dataset.saveCase='';saveButton.disabled=saving || conflict || !draft.playerId;
    saveButton.hidden=!dirty;
    top.append(backButton,picker,heading,saveButton);
    wrapper.append(top);
    const body=node('fieldset','','assessment-body');body.disabled=saving;body.setAttribute('aria-label',pages[page][0]);
    if (page===0) {
      body.append(intakeForm());
      if (samePlayerOffer()) body.append(node('p','Confirm observation permission before linking the player’s match note.','small'));
    } else if (page===1) {
      if (samePlayerOffer()) body.append(profileLink());
      const sources=desk.form.find(s=>s.key==='sources'), evidence=desk.form.find(s=>s.key==='evidence');
      const matches=draft.packet.sources;
      if (!matches.length) {
        const empty=node('section','','assessment-section assessment-empty');
        empty.append(node('h3','Which match are you observing?'),
          button('Set up a match',()=>addRow(sources),'button assessment-primary'));
        body.append(empty);
      } else if (matches.length===1 && !draft.packet.evidence.length && !current.packet.sources.length && !samePlayerOffer()) {
        const setup=node('section','','assessment-section assessment-intake');
        setup.append(node('h3','Set up the match'),renderFields(sources,matches[0]));
        const record=button('Record moments',()=>changeView(1,true,true),'button assessment-primary');
        record.disabled=!draft.playerId || !matches[0].mode || !matches[0].sample;
        setup.append(record);body.append(setup);
      } else {
        if (matches.some(s=>s.mode && s.sample)) {
          const entry=node('div','','assessment-entry');
          entry.append(node('div',draft.packet.intake.goal || 'Match observation','assessment-objective'),
            button('Record moments',()=>changeView(1,true,true),'button assessment-primary'));
          body.append(entry);
        }
        body.append(section(evidence));
        body.append(moreFields('match-setup','Match setup',()=>section(sources)));
      }
    } else {
      if (page===3 && current.bookedSessionsUnavailable) body.append(node('p','Bookings are unavailable. Reopen this case to check again.','small'));
      if (page===4) matchResults(body);
      for (const key of pages[page].slice(1)) body.append(section(desk.form.find(s=>s.key===key)));
      if (page===2) reportControls(body);
      if (page===5) pilotLog(body);
    }
    const footer=node('footer','','assessment-case-footer');
    const next=['Continue to match',draft.packet.evidence.length?'Continue to coach report':'',
      current.approval?'Plan training':'',draft.packet.training.length?'Review progress':'','',''][page];
    if(next) {
      const forward=button(next,()=>changeView(page+1,false,true),'button '+(page===1?'secondary':'assessment-primary'));
      forward.dataset.nextStep='';forward.disabled=saving || conflict || !draft.playerId;footer.append(forward);
    }
    if (draft.playerId && (context.profile.familyAccess || context.sessions.some(s=>s.players?.some(p=>p.playerId===draft.playerId && !p.profileRemoved))))
      footer.append(playerCardButton(draft.playerId));
    conflictControls(footer);wrapper.append(body,footer);return wrapper;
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
      actions.append(card);
      if(c.canCapture) actions.append(button('Quick capture',()=>openCase(c.id,true),'button assessment-primary'));
      else actions.classList.add('assessment-case-only');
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
    top.append(node('h2',focusPlayer ? focusPlayer.name : 'Assessment cases'),button('New assessment',newCase,'button assessment-primary'));
    if (focusPlayer) top.append(moreFields('player-options','Player options',()=>{
      const actions=node('div','','assessment-minor-actions');
      actions.append(playerCardButton(focusPlayer.id),button('Show all players',() => {
        focusPlayer=null; offered=null; requestedMoment=null; query=''; filterStage=''; render();
      }));
      return actions;
    }));
    const filters = node('div','','assessment-fields'), list = node('div','','assessment-case-list');
    const label = node('label','Find an assessment'), search = node('input');
    search.type = 'search'; search.value = query; search.placeholder = 'Player, priority or coach';
    search.addEventListener('input',() => { query = search.value; drawCases(list); }); label.append(search);
    const stages = desk.form[0].fields.find(f => f.key === 'stage').options;
    const cases=desk.cases.filter(c=>!focusPlayer || c.playerId===focusPlayer.id);
    if (cases.length || query) filters.append(label);
    if (filterStage || new Set(cases.map(c=>c.stage)).size>1)
      filters.append(selectInput('Filter by status',stages.map(s=>[s,s]),filterStage,v=>{filterStage=v;drawCases(list);},'All statuses'));
    wrapper.append(top);
    if (offered) wrapper.append(node('p','Choose an assessment for the moment at '+offered.moment+' · '+offered.observed));
    drawCases(list); if (filters.children.length) wrapper.append(filters); wrapper.append(list,guide()); return wrapper;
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

// Loaded by the independent club build only. No names or drafts in storage.
(() => {
  'use strict';
  let section, form, editor, message, list, action, context, lastAttempt;
  const seats=new Map(), saves=new Map();
  function clear() {
    window.CoachProgrammes?.clear();
    window.CoachRosterEditor?.clear();
    seats.clear();
    saves.clear();
    section?.remove();
    section = form = editor = message = list = action = context = lastAttempt = null;
  }
  function element(tag, text, cls) {
    const el = document.createElement(tag);
    if (text) el.textContent = text;
    if (cls) el.className = cls;
    return el;
  }
  function makeField(name, caption, type, attrs) {
    const label = element('label',caption);
    const control = element('input');
    Object.assign(control,{name,type,required:true},attrs);
    label.append(control);
    form.append(label);
  }
  function build() {
    section = element('section', '', 'card academy-schedule');
    section.setAttribute('aria-labelledby','academy-title');
    const head = element('div','','academy-row');
    const title = element('h2','Training schedule');
    title.id = 'academy-title';
    action = element('button','New session','button');
    action.type = 'button';
    action.setAttribute('aria-controls','academy-editor');
    action.setAttribute('aria-expanded','false');
    head.append(title,action);
    const zone = element('p',window.CoachClub.timeZone + ' · Private sessions','small');
    editor = element('div');
    editor.id = 'academy-editor';
    editor.hidden = true;
    form = element('form');
    makeField('title','Session name','text',{maxLength:100,placeholder:'Finishing practice'});
    makeField('venue','Venue','text',{maxLength:160,placeholder:'Field or facility'});
    makeField('date','Date','date');
    makeField('capacity','Places','number',{min:'1',max:'10000',step:'1'});
    makeField('startTime','Starts','time');
    makeField('endTime','Ends','time');
    const submit = element('button','Save session','button confirm');
    submit.type = 'submit';
    form.append(submit);
    form.addEventListener('submit',save);
    editor.append(form);
    action.onclick = () => {
      toggle(editor.hidden);
      if (!editor.hidden) form.elements.title.focus();
    };
    message = element('p','','small');
    message.setAttribute('role','status');
    list = element('div','','academy-list');
    section.append(head,zone,editor,message,list);
    document.getElementById('panel-home').prepend(section);
  }
  function toggle(open) {
    editor.hidden = !open;
    action.textContent = open ? 'Close' : 'New session';
    action.setAttribute('aria-expanded',String(open));
  }
  async function save(event) {
    event.preventDefault();
    if (action.disabled) return;
    const current = section;
    const fields = Object.fromEntries(new FormData(form));
    fields.capacity = Number(fields.capacity);
    const fingerprint = JSON.stringify(fields);
    if (lastAttempt?.fingerprint !== fingerprint) lastAttempt = {fingerprint,requestId:crypto.randomUUID()};
    message.textContent = 'Saving session…';
    action.disabled = true;
    for (const input of form.elements) input.disabled = true;
    try {
      const {session,replay} = await context.api('sessions/create',{...fields,requestId:lastAttempt.requestId});
      if (current !== section) return;
      lastAttempt = null;
      form.reset();
      toggle(false);
      message.textContent = session.label + (replay ? ' is already on the schedule.' : ' saved. You can now assign a coach.');
      await context.refresh();
    } catch (error) {
      if (current !== section) return;
      message.textContent = ({
        INVALID_SESSION:'Check the name, venue, date and places. Choose valid local times with the end after the start.',
        SESSION_CONFLICT:'This time and venue already have that session with different details. Review the schedule.',
        SESSION_REQUEST_REUSED:'This save was used for another session. Refresh the schedule before trying again.'
      })[error.code] || (error.status < 500 ? error.message : 'Save not confirmed. Try Save session again to check the same request.');
    } finally {
      if (current === section) {
        action.disabled = false;
        for (const input of form.elements) input.disabled = false;
      }
    }
  }
  // A shared attendance tab and the overview can display the same seat.
  // Never let an older acknowledgement replace a more recent correction.
  function sync(sessionId,player) {
    const seat=seats.get(player.attendanceId);
    if (!seat || sessionId!==seat.sessionId || seat.player.playerId!==player.playerId ||
        player.attendanceVersion<seat.player.attendanceVersion) return;
    seat.player.actualAttendance=player.actualAttendance;
    seat.player.attendanceVersion=player.attendanceVersion;
    seat.player.updatedAt=player.updatedAt;
    seat.paint();
  }
  async function submitMark(input) {
    const {attendanceId,sessionId,playerId}=input;
    const save={input,busy:true};
    saves.set(attendanceId,save);
    seats.get(attendanceId)?.paint();
    try {
      const result=await context.api('camp-attendance',input);
      if (saves.get(attendanceId)!==save) return;
      const seat=seats.get(attendanceId);
      if (!seat || seat.sessionId!==sessionId || seat.player.playerId!==playerId) return;
      if (result.attendanceId!==attendanceId || result.sessionId!==sessionId || result.playerId!==playerId ||
          !Number.isSafeInteger(result.version)) throw Error('Invalid attendance response');
      saves.delete(attendanceId);
      if (result.version>=seat.player.attendanceVersion) {
        seat.player.actualAttendance=result.status;
        seat.player.attendanceVersion=result.version;
        seat.player.updatedAt=result.updatedAt;
      }
      seat.paint();
      context.syncAttendance?.(sessionId,seat.player);
    } catch (error) {
      if (saves.get(attendanceId)!==save) return;
      save.busy=false;
      save.reload=error.status>=400 && error.status<500 && error.status!==429;
      save.message=save.reload ? (error.code==='ATTENDANCE_CHANGED'
        ?'Another mark was saved. Refresh to see it.':'Check your roster access and session date.'):
        'Save not confirmed. Retry the same mark.';
      seats.get(attendanceId)?.paint();
    }
  }
  function playerCard(row,player,editable) {
    const person=element('div','','academy-player');
    person.append(element('span',player.name));
    if (Number.isInteger(player.age)) person.append(element('span','Age '+player.age,'small'));
    if (!editable) {
      if (row.attendanceOpen) person.append(element('span',player.actualAttendance||'Not marked','academy-mark-status'));
      return person;
    }
    const {attendanceId,playerId}=player;
    const controls=element('div','','academy-mark-buttons');
    controls.setAttribute('role','group');
    controls.setAttribute('aria-label','Attendance for '+player.name);
    const label=element('output','','academy-mark-status');
    label.setAttribute('role','status');
    const retry=element('button','','secondary academy-mark-retry');
    retry.type='button';
    retry.onclick=()=>{
      const save=saves.get(attendanceId);
      if (!save || save.busy) return;
      if (save.reload) context.refresh();
      else submitMark(save.input);
    };
    const buttons=['Present','Absent','Not marked'].map(status=>{
      const button=element('button',status==='Not marked'?'Clear':status,'secondary');
      button.type='button';
      button.onclick=()=>{
        if (saves.has(attendanceId) || status===player.actualAttendance || !button.isConnected) return;
        submitMark({requestId:crypto.randomUUID(),sessionId:row.id,playerId,attendanceId,
          status,expectedVersion:player.attendanceVersion});
      };
      controls.append(button);
      return {button,status};
    });
    function paint() {
      const save=saves.get(attendanceId);
      const selected=save?.busy?save.input.status:player.actualAttendance;
      for (const {button,status} of buttons) {
        if (status!=='Not marked') button.setAttribute('aria-pressed',String(selected===status));
        button.disabled=!!save || status===selected;
      }
      label.textContent=save?(save.busy?'Saving…':save.message):selected;
      label.classList.toggle('academy-mark-error',!!save && !save.busy);
      retry.textContent=save?.reload?'Refresh roster':'Retry';
      retry.hidden=!save || save.busy;
    }
    seats.set(attendanceId,{sessionId:row.id,player,paint});
    person.append(label,controls,retry);
    paint();
    return person;
  }
  function render(next) {
    if (!next.data.independentAcademy) { clear(); return; }
    const owner = next.profile.role==='owner';
    const admin = next.profile.role==='admin';
    const manageRoster = owner || (admin && next.profile.familyAccess===true);
    if (context && (context.profile.email!==next.profile.email || context.profile.role!==next.profile.role ||
        context.profile.familyAccess!==next.profile.familyAccess)) clear();
    const rows = next.data.sessions.filter(row=>row.status!=='Cancelled');
    if (!owner) {
      if (!admin && (!rows.length || next.profile.role!=='coach')) { clear(); return; }
      if (!section) {
        section=element('section','','card academy-assigned');
        list=element('div','','academy-list');
        section.append(element('h2','Training rosters'),list);
        document.getElementById('panel-home').prepend(section);
      }
    } else {
      if (section && !section.classList.contains('academy-schedule')) clear();
      if (!section) build();
    }
    if (owner || admin) window.CoachProgrammes?.render(next);
    context = next;
    const expanded=new Set([...list.querySelectorAll('.academy-roster[open]')].map(el=>el.dataset.session));
    const showMore=!!list.querySelector('.academy-more[open]');
    seats.clear();
    for (const [id,save] of saves) if (!save.busy) saves.delete(id);
    list.replaceChildren();
    if (!rows.length) list.append(element('p',owner?'Add your first session to start assigning coaches.':'No sessions scheduled yet.'));
    const day = new Intl.DateTimeFormat('en-CA',{timeZone:window.CoachClub.timeZone,weekday:'short',month:'short',day:'numeric',year:'numeric'});
    const more = element('details','','academy-more');
    more.open=showMore;
    more.append(element('summary','All other sessions (' + Math.max(0,rows.length-3) + ')'));
    const today = Date.now();
    const ordered = [...rows.filter(row=>Date.parse(row.endAt)>=today),...rows.filter(row=>Date.parse(row.endAt)<today).reverse()];
    for (const [i,row] of ordered.entries()) {
      const line = element('div','','academy-row');
      const info = element('div');
      const local = row.timeZone && row.timeZone !== window.CoachClub.timeZone;
      const when = local ? new Intl.DateTimeFormat('en-CA',{timeZone:row.timeZone,dateStyle:'medium'}).format(new Date(row.startAt)) : day.format(new Date(row.startAt));
      info.append(element('strong',row.label),element('p',when+' · '+row.time+(local?' · '+row.timeZone:''),'small'),
        element('p',row.location+' · '+row.capacity+' places','small'));
      line.append(info);
      if (owner) {
        const team = element('button','Assign coach','secondary');
        team.type = 'button';
        team.onclick = () => context.assign(row.id);
        line.append(team);
      }
      const roster=element('details','','academy-roster');
      roster.dataset.session=row.id;
      roster.open=expanded.has(row.id);
      roster.append(element('summary','Roster · '+row.players.length+' of '+row.capacity));
      if (!row.players.length) roster.append(element('p','No players yet.','small'));
      const editable=(manageRoster || next.profile.role==='coach') && next.data.attendanceWritesEnabled===true && row.attendanceOpen===true;
      if (row.players.length && !editable) roster.append(element('p',
        row.attendanceOpen===false?'Attendance opens on the session date.':'Attendance is read-only.','small'));
      for (const player of row.players) roster.append(playerCard(row,player,editable));
      window.CoachRosterEditor?.attach({row,roster,owner:manageRoster,context});
      line.append(roster);
      (i<3 ? list : more).append(line);
    }
    for (const id of saves.keys()) if (!seats.has(id)) saves.delete(id);
    if (rows.length > 3) list.append(more);
  }
  window.CoachSessionCreator = Object.freeze({render,clear,sync});
})();

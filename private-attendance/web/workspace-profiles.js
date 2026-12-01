/* Player directory and private drafts over authorized records. The workspace owns all requests. */
(() => {
  'use strict';
  const host = document.getElementById('player-profiles'); if (!host) return;
  const node = (tag, text = '', cls = '') => { const el = document.createElement(tag); el.textContent = text; if (cls) el.className = cls; return el; };
  const button = (text, fn, cls = 'secondary') => { const el = node('button', text, cls); el.type = 'button'; el.addEventListener('click', fn); return el; };
  const clubDateFormat = new Intl.DateTimeFormat('en-CA', { timeZone: window.CoachClub?.timeZone || 'America/Vancouver', year: 'numeric', month: '2-digit', day: '2-digit' });
  const sessionDateFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  const today = () => clubDateFormat.format(new Date());
  const dateLabel = date => /^\d{4}-\d{2}-\d{2}$/.test(date || '') ? sessionDateFormat.format(new Date(date + 'T12:00:00Z')) : 'Date to confirm';
  const scopeKey = session => { const group = scopeBySession.get(session.id); return group?.verified ? group.key : session.id; };
  const scopeLabel = session => window.CoachGroups.label(session) + (scopeBySession.get(session.id)?.verified ? '' : ' · ' + dateLabel(session.date));
  let scopeBySession = new Map(), rosterSource = null;
  let registered = [], loadVersion = 0, directoryError = false, registryLoading = false;
  const deletedProfiles = new Set();
  let visibilitySource = null, deletedView = null;
  let context = null, identity = '', selected = '', group = '', directory = [], pending = false, epoch = 0;
  let reportViewScope = Promise.resolve('');
  function changeReportViewScope(actor) {
    reportViewScope.then(key => {try {if (key) sessionStorage.removeItem(key);} catch {}});
    reportViewScope = actor && window.crypto?.subtle
      ? crypto.subtle.digest('SHA-256',new TextEncoder().encode(actor)).then(hash =>
          'coach:parent-report-views:' + Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('')
        ).catch(()=>'')
      : Promise.resolve('');
  }
  let composer = null, saving = false, removal = null, logDraft = null, fromFamilies = false;
  const dirty = () => !!logDraft?.dirty || !!composer && (!!composer.body.value.trim() || !!composer.review.value || !!window.CoachGoals?.isDirty('profile-note'));
  function discard() { window.CoachGoals?.unmount('profile-note'); composer = null; logDraft?.close(); }
  function leaveDraft() { if (saving || logDraft?.saving || context?.busy) return false; if (dirty() && !confirm('Discard your unsaved player card changes?')) return false; discard(); return true; }
  const currentPlayer = () => context?.tab === 'profiles' ? selected : '';
  const notifySelection = () => window.dispatchEvent(new CustomEvent('coach:profile-selection', {detail:{playerId:currentPlayer()}}));
  window.CoachProfiles = Object.freeze({isDirty:dirty,isBusy:()=>saving || !!logDraft?.saving,discard,openIntakePlayer,openPlayer,currentPlayer});
  const toolbar = node('div', '', 'profiles-toolbar'), searchLabel = node('label', 'Find a player'), search = node('input');
  search.id = 'profiles-search'; search.type = 'search'; search.placeholder = 'Search player names'; search.autocomplete = 'off'; searchLabel.htmlFor = search.id; searchLabel.append(search);
  const groupLabel = node('label', 'Training group'), filter = node('select'); filter.id = 'profiles-filter'; groupLabel.htmlFor = filter.id; groupLabel.append(filter);
  const count = node('p', '', 'small desk-read-status'); count.id = 'profiles-count'; count.setAttribute('role', 'status');
  const retryRegistry = button('Retry loading players', loadRegisteredPlayers); retryRegistry.hidden = true;
  const cards = node('div', '', 'profiles-grid'); cards.id = 'profiles-list';
  const detail = node('section', '', 'profile-detail'); detail.id = 'player-profile-detail'; detail.hidden = true;
  const views = node('div', '', 'profile-directory-views'); views.setAttribute('role', 'group'); views.setAttribute('aria-label', 'Profile directory'); views.hidden = true;
  const activeTab = button('Active profiles', () => switchDirectory(false)), deletedTab = button('Deleted profiles', () => switchDirectory(true));
  const deletedPanel = node('section', '', 'deleted-profiles-panel'); deletedPanel.hidden = true; deletedPanel.setAttribute('aria-label', 'Deleted profiles');
  const deletedStatus = node('p', '', 'small'); deletedStatus.setAttribute('role', 'status');
  const deletedList = node('ul', '', 'deleted-profile-list'); deletedList.id = 'profiles-deleted-list';
  const retryList = button('Try again', () => loadDeletedProfiles(deletedView)); retryList.hidden = true;
  views.append(activeTab, deletedTab); deletedPanel.append(deletedStatus, retryList, deletedList);
  toolbar.append(searchLabel, groupLabel); host.append(views, toolbar, count, retryRegistry, cards, detail, deletedPanel);
  function buildDirectory() {
    scopeBySession = new Map(); for (const group of window.CoachGroups.groups(context.sessions || [])) for (const id of group.sessionIds) scopeBySession.set(id, group);
    const players = new Map();
    const newRoster = visibilitySource !== context.sessions;
    if (newRoster) { deletedProfiles.clear(); visibilitySource = context.sessions; }
    for (const session of context.sessions || []) for (const player of session.players || []) {
      if (!player.playerId || !session.id) continue;
      if (newRoster && player.profileRemoved) deletedProfiles.add(player.playerId);
      if (!players.has(player.playerId)) players.set(player.playerId, { id: player.playerId, name: player.name || 'Named player', rows: [] });
      const entry = players.get(player.playerId);
      if (!entry.rows.some(row => row.session.id === session.id)) entry.rows.push({ session, player });
    }
    for (const player of registered) {
      if (!players.has(player.id)) players.set(player.id,{...player,rows:[]});
      else players.get(player.id).familyId = player.familyId;
    }
    const wasAvailable = selected && directory.some(entry => entry.id === selected);
    directory = [...players.values()].filter(entry => !deletedProfiles.has(entry.id)).map(entry => {
      entry.rows.sort((a, b) => a.session.date.localeCompare(b.session.date) || a.session.time.localeCompare(b.session.time));
      const latest = entry.rows.at(-1)?.player; entry.name = latest?.name || entry.name; entry.age = latest?.age;
      return entry;
    }).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    if (wasAvailable && !directory.some(entry => entry.id === selected)) {
      epoch++; discard(); pending = saving = false; removal = null;
    }
  }
  function renderList() {
    const scopes = new Map(); for (const entry of directory) for (const row of entry.rows) scopes.set(scopeKey(row.session), scopeLabel(row.session));
    const old = filter.value; filter.replaceChildren(new Option('All my groups', ''));
    for (const [value, label] of scopes) filter.append(new Option(label, value));
    filter.value = scopes.has(old) ? old : '';
    const query = search.value.trim().toLocaleLowerCase();
    const visible = directory.filter(entry => entry.name.toLocaleLowerCase().includes(query) && (!filter.value || entry.rows.some(row => scopeKey(row.session) === filter.value)));
    const filtered = !!query || !!filter.value;
    const countLabel = filtered ? visible.length + ' of ' + directory.length + ' players' : directory.length + (directory.length === 1 ? ' player' : ' players');
    count.dataset.loading = String(registryLoading);
    if (registryLoading) count.textContent = visible.length ? countLabel + ' · Checking registered players…' : 'Loading registered players…';
    else if (directoryError) count.textContent = (visible.length ? countLabel + ' · ' : '') + 'Registered players could not load.';
    else count.textContent = countLabel + (context.profile.familyAccess ? '' : ' · From your accessible rosters');
    const focusedPlayerId = cards.contains(document.activeElement) ? document.activeElement.dataset.profileId : null;
    cards.replaceChildren();
    for (const entry of visible) {
      const card = button('', () => { if (openPlayer(entry.id, false, filter.value)) notifySelection(); }, 'player-directory-card');
      card.dataset.profileId = entry.id;
      const avatar = node('span', entry.name.split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase(), 'profile-avatar'); avatar.setAttribute('aria-hidden', 'true');
      const text = node('span', '', 'player-directory-card-text');
      text.append(node('strong', entry.name));
      if (entry.age) text.append(node('span', 'Age ' + entry.age, 'small'));
      card.append(avatar, text); cards.append(card);
      if (entry.id === focusedPlayerId) card.focus({preventScroll:true});
    }
    if (!visible.length && !registryLoading && !directoryError) {
      const empty = node('div', '', 'empty-state profile-directory-empty');
      empty.append(node('p', directory.length ? 'No players match these filters.' : context.profile.familyAccess ? 'No active player profiles yet.' : 'No named players on your accessible rosters yet.'));
      if (directory.length) empty.append(button('Clear filters', () => {
        search.value = ''; filter.value = ''; renderList(); search.focus();
      }));
      cards.append(empty);
    }
  }
  function loadRegisteredPlayers(renderPending = true) {
    const version = ++loadVersion;
    registryLoading = true; retryRegistry.disabled = true;
    if (renderPending && !selected && !deletedView) renderList();
    new Promise((resolve, reject) => window.dispatchEvent(new CustomEvent('coach:registered-players', {detail:{resolve,reject}})))
      .then(players => {
        if (version !== loadVersion) return;
        const focused = document.activeElement;
        registryLoading = false;
        registered = players; directoryError = false; buildDirectory(); render();
        if (focused === retryRegistry && !search.closest('[hidden]')) search.focus();
        else if (focused !== document.body && focused.isConnected && document.activeElement === document.body) focused.focus({preventScroll:true});
      }, error => {
        if (version !== loadVersion) return;
        if (error?.status === 401 || error?.status === 403) { registered = []; buildDirectory(); }
        registryLoading = false; retryRegistry.disabled = false; directoryError = true; render();
      });
  }
  function openPlayer(playerId, fromFamilyDirectory = false, initialGroup = '') {
    if (context?.tab !== 'profiles' || !context.profile || typeof playerId !== 'string' || (playerId && !/^rec[A-Za-z0-9]{14}$/.test(playerId))) return false;
    const samePlayer = playerId === selected && !deletedView;
    if (samePlayer && fromFamilies === !!fromFamilyDirectory) return true;
    if (!samePlayer && !leaveDraft()) return false;
    if (!samePlayer) { epoch++; pending = false; removal = null; group = initialGroup; }
    fromFamilies = !!fromFamilyDirectory; selected = playerId; deletedView = null;
    render(); detail.querySelector('h2')?.focus();
    return true;
  }
  function openIntakePlayer(player) {
    if (context?.tab !== 'profiles' || !(context.profile.familyAccess || context.personalInquiryInbox)) return;
    if (context.profile.familyAccess && !registered.some(item => item.id === player.id)) registered.push({id:player.id,name:player.name,familyId:player.familyId});
    buildDirectory();
    if (!directory.some(item => item.id === player.id) || !openPlayer(player.id)) return;
    notifySelection();
    const section = detail.querySelector('#profile-match-analysis');
    if (section) { section.open = true; section.querySelector('summary').focus(); }
  }
  function switchDirectory(showDeleted) {
    if (!context?.profile?.familyAccess || selected || saving || showDeleted === !!deletedView) return;
    if (showDeleted) {
      deletedView = {players:[], loading:false, listError:'', message:'', restoreError:null, restoring:''};
      loadDeletedProfiles(deletedView);
    } else {
      deletedView = null; render(); loadRegisteredPlayers();
    }
  }
  async function loadDeletedProfiles(view) {
    if (!view || view !== deletedView || view.loading || saving) return;
    view.loading = true; view.listError = ''; view.restoreError = null; render();
    try {
      const players = await new Promise((resolve, reject) => window.dispatchEvent(new CustomEvent('coach:deleted-player-profiles', {detail:{resolve,reject}})));
      if (view !== deletedView) return;
      view.players = players;
      deletedProfiles.clear();
      for (const player of players) deletedProfiles.add(player.id);
      visibilitySource = context.sessions; buildDirectory();
    } catch (error) {
      if (view === deletedView) view.listError = error.message || 'Could not load deleted profiles.';
    } finally {
      if (view === deletedView) { view.loading = false; render(); }
    }
  }
  async function restoreProfile(view, player) {
    if (view !== deletedView || !context?.profile?.familyAccess || context.busy || saving || view.loading) return;
    saving = true; view.restoring = player.id; view.message = ''; view.restoreError = null; render();
    try {
      await new Promise((resolve, reject) => window.dispatchEvent(new CustomEvent('coach:restore-player-profile', {
        detail:{playerId:player.id, removalKey:player.removalKey, resolve, reject}
      })));
      if (view !== deletedView) return;
      deletedProfiles.delete(player.id); buildDirectory();
      view.players = view.players.filter(row => row.id !== player.id);
      view.message = player.name ? player.name + ' restored.' : 'Deletion cleared for ' + player.id + '.';
    } catch (error) {
      if (view !== deletedView) return;
      if (error.code === 'PROFILE_DELETION_CHANGED') {
        view.message = 'This profile was deleted again. Review the latest deletion before restoring.';
        view.restoring = ''; saving = false; await loadDeletedProfiles(view);
        return;
      }
      view.restoreError = {id:player.id, text:error.message || 'Could not restore this player. Try again.'};
    } finally {
      if (view === deletedView) {
        saving = false; view.restoring = ''; render();
        const failed = view.restoreError && deletedList.querySelector('[data-profile-id="' + CSS.escape(player.id) + '"] button');
        (failed || activeTab).focus();
      }
    }
  }
  function renderDeleted(view) {
    deletedStatus.textContent = view.loading ? 'Loading deleted profiles…' : view.listError ||
      [view.message, !view.players.length && 'No deleted profiles.'].filter(Boolean).join(' ');
    retryList.hidden = !view.listError; deletedList.replaceChildren();
    if (view.loading || view.listError) return;
    const names = new Set(), repeated = new Set();
    for (const player of view.players) {
      const key = player.name.trim().toLowerCase(); if (names.has(key)) repeated.add(key); names.add(key);
    }
    for (const player of view.players) {
      const item = node('li'), description = node('div', '', 'deleted-profile-description');
      item.dataset.profileId = player.id;
      description.id = 'deleted-profile-' + player.id;
      description.append(node('strong', player.name || 'Player name unavailable'));
      if (player.context) description.append(node('span', player.context, 'small'));
      if (!player.name || repeated.has(player.name.trim().toLowerCase())) description.append(node('span', 'Player ID ' + player.id, 'small'));
      const date = dateLabel(clubDateFormat.format(new Date(player.removedAt)));
      description.append(node('span', 'Deleted ' + date + (player.removedBy ? ' by ' + player.removedBy : ''), 'small'));
      const restore = button(view.restoring === player.id ? 'Restoring…' : 'Restore', () => restoreProfile(view, player));
      restore.setAttribute('aria-describedby', description.id);
      restore.disabled = saving || context.busy;
      if (view.restoreError?.id === player.id) {
        const error = node('span', view.restoreError.text, 'small'); error.setAttribute('role', 'alert'); description.append(error);
      }
      item.append(description, restore); deletedList.append(item);
    }
  }
  function observations(entry, rows) {
    const sessions = new Set(rows.map(row => row.session.id)), full = ['owner', 'admin'].includes(context.profile.role);
    return (context.notes || []).filter(note => note.player_id === entry.id && sessions.has(note.session_id) && (full || note.author_email === context.profile.email))
      .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
  }
  function notesSection(title, rows, emptyText) {
    const section = node('section', '', 'profile-section'); section.append(node('h3', title));
    for (const note of rows.slice(0, 6)) {
      const item = node('article', '', 'profile-observation');
      const session = context.sessions.find(row => row.id === note.session_id);
      item.append(node('p', note.category + ' · ' + dateLabel(session?.date), 'small'), node('p', note.body));
      const goal = window.CoachGoals?.renderCard(note); if (goal) item.append(goal);
      if (note.review_date) item.append(node('p', 'Review ' + dateLabel(note.review_date), 'small'));
      section.append(item);
    }
    if (!rows.length) section.append(node('p', emptyText, 'empty-state'));
    if (rows.length > 6) section.append(node('p', 'Showing the latest 6. Open this player’s notes for more.', 'small'));
    return section;
  }
  async function openNotes(entry, rows, goal = false) {
    if (pending || !leaveDraft()) return;
    const available = rows.filter(row => row.session.status !== 'Cancelled');
    const target = available.find(row => row.session.date >= today()) || available.at(-1);
    if (!target) return;
    const ticket = epoch; pending = true; render();
    const accepted = await new Promise(resolve => window.dispatchEvent(new CustomEvent('coach:profile-open', { detail: { playerId: entry.id, sessionId: target.session.id, goal, resolve } })));
    if (ticket !== epoch) return;
    pending = false; if (context?.tab === 'profiles') render(); if (!accepted && context?.tab === 'profiles') detail.querySelector('[role="status"]').textContent = 'Could not open those notes. Refresh the roster and try again.';
  }
  function openComposer(entry, rows, category) {
    if (saving || context.busy || logDraft && !leaveDraft()) return;
    if (!composer) {
      const available = rows.filter(row => row.session.status !== 'Cancelled');
      const target = available.find(row => row.session.date >= today()) || available.at(-1); if (!target) return;
      const form = node('form', '', 'profile-note-composer'); form.id = 'profile-note-form';
      const title = node('h3', 'Add a private player note'); form.append(title, node('p', 'Private to you and full-access admins. Choose the session this observation belongs to.', 'small'));
      const field = (name, label, tag = 'input') => { const wrapper = node('label', label), input = node(tag); input.id = 'profile-note-' + name; wrapper.htmlFor = input.id; wrapper.append(input); form.append(wrapper); return input; };
      const session = field('session', 'Session date', 'select');
      for (const row of available) session.append(new Option(dateLabel(row.session.date) + ' · ' + row.session.time, row.session.id)); session.value = target.session.id;
      const categoryField = field('category', 'Category', 'select'); for (const value of ['General','Technical','Tactical','Physical','Confidence','Goal','Session review']) categoryField.append(new Option(value,value));
      const body = field('body', 'What did you notice?', 'textarea'); body.rows = 4; body.required = true; body.maxLength = 6000;
      const review = field('review', 'Review date · optional'); review.type = 'date';
      const actions = node('div', '', 'profile-actions'), save = node('button', 'Save private note', 'button'); save.type = 'submit';
      const cancel = button('Discard draft', () => { if (leaveDraft()) render(); }); cancel.id = 'profile-note-cancel';
      const status = node('p', '', 'small'); status.id = 'profile-note-status'; status.setAttribute('role','status'); status.setAttribute('aria-live','polite');
      actions.append(save,cancel); form.append(actions,status);
      composer = {form,session,category:categoryField,body,review,status,save,cancel,playerId:entry.id,group,uncertain:false};
      window.CoachGoals?.mount('profile-note',{form,body,category:categoryField,player:()=>entry.id});
      form.addEventListener('submit', saveProfileNote);
    }
    composer.category.value = category; window.CoachGoals?.sync('profile-note'); render(); composer.body.focus();
  }
  async function saveProfileNote(event) {
    event.preventDefault(); const draft = composer;
    if (!draft || saving || context?.busy || draft.uncertain || !draft.body.value.trim()) return;
    const entry = directory.find(row => row.id === draft.playerId), target = entry?.rows.find(row => row.session.id === draft.session.value && scopeKey(row.session) === draft.group && row.session.status !== 'Cancelled');
    if (!target) { draft.status.textContent = 'Choose an available session date for this player.'; return; }
    const payload = {playerId:draft.playerId,sessionId:target.session.id,category:draft.category.value,body:draft.body.value.trim(),goal:window.CoachGoals?.read('profile-note') || null,reviewDate:draft.review.value || null};
    const ticket = epoch; saving = true; draft.status.textContent = 'Saving private note…'; render();
    try {
      await new Promise((resolve,reject)=>window.dispatchEvent(new CustomEvent('coach:profile-note-save',{detail:{payload,resolve,reject}})));
      if (ticket !== epoch || composer !== draft) return;
      const sessionId = draft.session.value; draft.form.reset(); draft.session.value = sessionId; window.CoachGoals?.reset('profile-note');
      draft.status.textContent = 'Private note saved for ' + dateLabel(target.session.date) + '.';
    } catch (error) {
      if (ticket !== epoch || composer !== draft) return;
      draft.uncertain = !!error.uncertain; draft.status.textContent = error.message || 'Could not save. Your draft is still here.';
    } finally { if (ticket === epoch) { saving = false; render(); } }
  }
  function renderComposer() {
    if (!composer) return;
    const locked = saving || context.busy;
    for (const input of composer.form.querySelectorAll('input,select,textarea,button')) input.disabled = locked;
    composer.save.disabled = locked || composer.uncertain; window.CoachGoals?.sync('profile-note'); detail.append(composer.form);
  }
  function parentContact(playerId,sessionId) {
    const section=node('section'), status=node('div','','small');
    status.setAttribute('aria-live','polite');
    const show=button('Show parent contact',async()=>{
      show.disabled=true; status.textContent='Loading parent contact…';
      try{
        const {contact}=await new Promise((resolve,reject)=>window.dispatchEvent(new CustomEvent('coach:parent-contact',{detail:{playerId,sessionId,resolve,reject}})));
        if(!section.isConnected || context?.tab!=='profiles' || selected!==playerId)return;
        status.replaceChildren();
        if(!contact){status.textContent='No single family contact is linked to this player.';}
        else {
          const line=(label,value,protocol)=>{
            const row=node('p',label+' · ');
            if(!value)row.append('Not recorded');
            else if(protocol==='tel:'&&!/^[+\d().\s-]+$/.test(value))row.append(value);
            else {
              const link=node('a',value);
              link.href=protocol+(protocol==='tel:'?value.replace(/[^+0-9]/g,''):encodeURIComponent(value).replace('%40','@'));
              row.append(link);
            }
            status.append(row);
          };
          line('Parent phone',contact.phone,'tel:');
          if(Object.hasOwn(contact,'email'))line('Parent email',contact.email,'mailto:');
        }
        show.hidden=true;
      }catch{status.textContent='Could not load parent contact. Try again.';show.disabled=false;}
    });
    section.append(show,status);return section;
  }
  async function deleteProfile(entry) {
    if (removal?.id !== entry.id || !context?.profile?.familyAccess || saving || logDraft?.saving || pending || context.busy) return;
    const ticket = epoch;
    saving = true; removal.pending = true; removal.error = ''; render();
    try {
      await new Promise((resolve, reject) => window.dispatchEvent(new CustomEvent('coach:delete-player-profile', {detail:{playerId:entry.id, resolve, reject}})));
      if (ticket !== epoch) return;
      deletedProfiles.add(entry.id);
      discard(); removal = null; selected = group = ''; fromFamilies = false;
      buildDirectory(); notifySelection();
    } catch (error) {
      if (ticket === epoch && removal?.id === entry.id) {
        removal.pending = false; removal.error = error.message || 'Could not delete the profile. Try again.';
      }
    } finally {
      if (ticket === epoch) {
        saving = false; render();
        (removal ? detail.querySelector('#profile-delete-confirm') : search)?.focus();
      }
    }
  }
  function renderDeleteAction(entry) {
    if (!context.profile.familyAccess) return;
    const area = node('section', '', 'profile-delete-area');
    const locked = saving || pending || context.busy || !!logDraft?.saving;
    if (removal?.id !== entry.id) {
      const open = button('Delete player profile', () => {
        removal = {id:entry.id, error:''}; render(); detail.querySelector('#profile-delete-cancel')?.focus();
      }, 'profile-delete-action');
      open.id = 'profile-delete-open'; open.disabled = locked; area.append(open);
    } else {
      const heading = node('h3', 'Delete the profile for ' + entry.name + '?');
      heading.id = 'profile-delete-heading'; area.setAttribute('aria-labelledby', heading.id);
      area.append(heading, node('p', 'This removes the player from every coach’s profile directory. Their registrations, attendance and payment history are kept.'));
        if (dirty()) area.append(node('p', 'Deleting this profile also discards your unsaved player card changes.'));
      const cancel = button('Cancel', () => { removal = null; render(); detail.querySelector('#profile-delete-open')?.focus(); });
      cancel.id = 'profile-delete-cancel'; cancel.disabled = locked;
      const confirmDelete = button(removal.pending ? 'Deleting…' : 'Delete profile', () => deleteProfile(entry), 'profile-delete-action');
      confirmDelete.id = 'profile-delete-confirm'; confirmDelete.disabled = locked;
      const actions = node('div', '', 'profile-delete-buttons'); actions.append(cancel, confirmDelete); area.append(actions);
      if (removal.error) { const error = node('p', removal.error); error.setAttribute('role', 'alert'); area.append(error); }
    }
    detail.append(area);
  }
  function paidBookings(entry) {
    const section = node('details', '', 'profile-history');
    const summary = node('summary', 'Paid bookings'), content = node('div');
    content.setAttribute('role', 'status');
    section.append(summary,content);
    async function load() {
      content.textContent = 'Loading paid bookings…';
      try {
        const bookings = await new Promise((resolve,reject) => window.dispatchEvent(new CustomEvent('coach:paid-player-bookings',
          {detail:{playerId:entry.id, resolve, reject}})));
        content.textContent = bookings.length ? '' : 'No paid bookings linked to this player.';
        for (const b of bookings) {
          content.append(node('p', [b.dates, b.type || 'Booking', '$' + b.applied.toFixed(2) + (b.shared ? ' paid for shared booking' : ' paid'), b.reference].filter(Boolean).join(' · ')));
        }
      } catch {
        content.textContent = 'Could not load paid bookings. ';
        content.append(button('Retry paid bookings', () => { summary.focus(); load(); }));
      }
    }
    section.addEventListener('toggle', () => {
      if (section.open && (!content.hasChildNodes() || content.querySelector('button'))) load();
    });
    return section;
  }
  function observationLog(entry, load) {
    const section = node('details', '', 'profile-history observation-log');
    section.id = 'profile-observation-log';
    const summary = node('summary', 'Match observation log'), status = node('p', '', 'small');
    status.setAttribute('role', 'status');
    const editor = node('div'), body = node('div');
    section.append(summary, status, editor, body);
    section.addEventListener('toggle', load);
    let data, activeDraft = null;
    const sourceLabel = kind => kind === 'video' ? 'Video clip' : 'Live game';
    const fixture = row => dateLabel(row.matchDate) + ' · ' + row.matchLabel;
    const point = row => fixture(row) + ' · ' + row.moment;

    function textField(form, name, caption, type = 'text', maxLength = 160, required = true) {
      const label = node('label'), title = node('span', caption);
      const control = node(type === 'textarea' ? 'textarea' : type === 'select' ? 'select' : 'input');
      if (control.tagName === 'INPUT') control.type = type;
      if (control.tagName === 'TEXTAREA') control.rows = 2;
      if (type !== 'select' && type !== 'date') control.maxLength = maxLength;
      control.name = name; control.required = required;
      label.append(title, control); form.append(label);
      return control;
    }
    function fixtureFields(fields) {
      textField(fields, 'matchDate', 'Match date', 'date');
      textField(fields, 'matchLabel', 'Opponent or fixture');
    }
    function observationFields(fields, source) {
      const kind = textField(fields, 'kind', 'Observation type', 'select');
      kind.append(new Option('Video clip', 'video'), new Option('Live game', 'observation'));
      let inquiry;
      if (data.intakes.length) {
        inquiry = textField(fields, 'messageId', 'Related inquiry (optional)', 'select', 0, false);
        inquiry.append(new Option('No inquiry linked', ''));
        for (const item of data.intakes) {
          const label = [sourceLabel(item.kind),item.details || item.focus || item.subject,item.createdAt?.slice(0,10)].filter(Boolean).join(' · ');
          inquiry.append(new Option(label, item.messageId));
        }
      }
      fixtureFields(fields);
      const moment = textField(fields, 'moment', 'Clip timestamp');
      const hint = node('small', '', 'small'); hint.id = 'observation-moment-hint';
      moment.parentElement.firstChild.id = 'observation-moment-caption'; moment.setAttribute('aria-labelledby','observation-moment-caption');
      moment.parentElement.append(hint); moment.setAttribute('aria-describedby', hint.id);
      const clip = textField(fields, 'clipReference', 'Clip name or link', 'text', 500, false);
      const changeType = () => {
        const video = kind.value === 'video';
        clip.disabled = clip.parentElement.hidden = !video;
        moment.parentElement.firstChild.textContent = video ? 'Clip timestamp' : 'Live-game moment';
        hint.textContent = video ? 'Minutes and seconds, e.g. 08:40.' : 'E.g. 22nd minute, after the goal kick.';
        if (video) { moment.pattern = '(?:[0-9]{1,3}:[0-5][0-9]|[0-9]{1,2}:[0-5][0-9]:[0-5][0-9])'; moment.title = 'Enter minutes and seconds, e.g. 08:40 or 1:08:40.'; }
        else { moment.removeAttribute('pattern'); moment.removeAttribute('title'); }
      };
      function chooseSource() {
        const selectedIntake = data.intakes.find(item => item.messageId === inquiry?.value);
        if (selectedIntake) kind.value = selectedIntake.kind;
        kind.disabled = !!selectedIntake; changeType();
      }
      if (source && inquiry) inquiry.value = source.messageId;
      inquiry?.addEventListener('change', chooseSource);
      kind.addEventListener('change', changeType); chooseSource();
      textField(fields, 'observed', 'What happened?', 'textarea', 1200);
    }
    function priorityFields(fields) {
      const choices = node('fieldset', '', 'observation-choices');
      choices.append(node('legend', 'Supporting match observations'));
      for (const row of data.observations) {
        const control = node('input'); control.type = 'checkbox'; control.name = 'observationIds'; control.value = row.id;
        const label = node('label'); label.append(control, node('span', point(row) + ' · ' + row.observed)); choices.append(label);
      }
      fields.append(choices);
      textField(fields, 'title', 'Training priority', 'text', 180);
      textField(fields, 'practice', 'Practice plan', 'textarea', 1200);
      textField(fields, 'measure', 'What will you check in the next game?', 'textarea', 1200);
    }
    function checkFields(fields, priority) {
      const criterion = node('div', '', 'match-check-cue');
      criterion.append(node('strong', priority.title), node('p', priority.measure));
      fields.append(criterion); fixtureFields(fields);
      textField(fields, 'moment', 'Game moment');
      textField(fields, 'result', 'What happened this time?', 'textarea', 1200);
      textField(fields, 'nextStep', 'Next step (optional)', 'textarea', 1200, false);
    }
    function openEditor(operation, source, trigger) {
      const hadNoteEditor = !!composer;
      if (!data || activeDraft?.saving || !leaveDraft()) return;
      if (hadNoteEditor) render();
      const names = {observation:['Add observation','Save observation'],priority:['Set training priority','Save priority'],check:['Check next game','Save next-game check']};
      const form = node('form', '', 'match-log-form'), fields = node('fieldset');
      fields.append(node('legend', names[operation][0])); form.append(fields);
      if (operation === 'observation') observationFields(fields, source);
      if (operation === 'priority') priorityFields(fields);
      if (operation === 'check') checkFields(fields, source);
      const feedback = node('p', '', 'small'); feedback.setAttribute('role', 'status');
      const save = node('button', names[operation][1], 'button'); save.type = 'submit';
      const actions = node('div', '', 'match-log-actions');
      function focusControl() { (trigger?.isConnected ? trigger : summary).focus(); }
      const draft = {dirty:false,saving:false,close() {
        if (logDraft === draft) logDraft = null;
        activeDraft = null; editor.replaceChildren(); body.hidden = false;
      }};
      const cancel = button('Cancel', () => {
        if (draft.saving || draft.dirty && !confirm('Discard your unsaved match log entry?')) return;
        draft.close(); focusControl();
      });
      actions.append(save, cancel); form.append(feedback, actions); editor.replaceChildren(form);
      body.hidden = true; section.open = true; activeDraft = logDraft = draft;
      status.textContent = '';
      form.addEventListener('input', () => { draft.dirty = true; feedback.textContent = ''; });
      form.querySelector('select:not(:disabled), input, textarea')?.focus();
      let lastPayload = '', requestId;
      form.addEventListener('submit', async event => {
        event.preventDefault(); if (draft.saving || logDraft !== draft) return;
        const values = new FormData(form), input = {playerId:entry.id, ...Object.fromEntries(values)};
        if (operation === 'observation') {
          input.kind = form.elements.kind.value;
          if (!input.messageId) delete input.messageId;
          if (!input.clipReference) delete input.clipReference;
        }
        if (operation === 'priority') {
          input.observationIds = values.getAll('observationIds');
          if (!input.observationIds.length) { feedback.textContent = 'Choose at least one match observation.'; fields.querySelector('input').focus(); return; }
        }
        if (operation === 'check') input.priorityId = source.id;
        const fingerprint = JSON.stringify(input);
        if (fingerprint !== lastPayload) { lastPayload = fingerprint; requestId = crypto.randomUUID(); }
        input.requestId = requestId;
        draft.saving = true; fields.disabled = save.disabled = cancel.disabled = true;
        feedback.textContent = 'Saving…';
        try {
          const result = await new Promise((resolve,reject) => window.dispatchEvent(new CustomEvent('coach:save-match-log', {
            detail:{operation,input,resolve,reject}
          })));
          if (logDraft !== draft || !section.isConnected) return;
          const collection = {observation:'observations',priority:'priorities',check:'checks'}[operation];
          const record = result[operation];
          if (!data[collection].some(item => item.id === record.id)) data[collection].push(record);
          draft.close(); renderLog();
          status.textContent = {observation:'Observation saved.',priority:'Training priority saved.',check:'Next-game check saved.'}[operation];
          (body.querySelector('[data-record-id="' + CSS.escape(record.id) + '"]') || summary).focus();
        } catch (error) {
          if (logDraft !== draft) return;
          feedback.textContent = error.message || 'Could not save. Your entry is still here.';
          save.disabled = cancel.disabled = fields.disabled = false;
        } finally { draft.saving = false; }
      });
    }
    function recordBox(id, heading, level = 'h4') {
      const box = node('article', '', 'match-log-record'), title = node(level, heading);
      title.tabIndex = -1; title.dataset.recordId = id; box.append(title); return box;
    }
    function openAssessment(detail) {
      window.dispatchEvent(new CustomEvent('coach:open-player-assessments',{detail:{player:{id:entry.id,name:entry.name},...detail}}));
    }
    function renderLog() {
      body.replaceChildren();
      const actions = node('div', '', 'match-log-actions');
      actions.append(button('Add observation', event => openEditor('observation', null, event.currentTarget), 'button'));
      if (data.observations.length) actions.append(button('Set training priority', event => openEditor('priority', null, event.currentTarget)));
      body.append(actions);
      if (!data.observations.length && !data.assessmentMoments.length) { body.append(node('p', 'No match observations recorded yet.', 'small')); return; }
      body.append(node('h3', 'Match observations'));
      for (const row of data.observations) {
        const box = recordBox(row.id, sourceLabel(row.kind) + ' · ' + row.moment);
        box.append(node('p', [fixture(row),row.clipReference].filter(Boolean).join(' · '), 'small'), node('p', row.observed));
        box.append(button('Use in assessment', () => openAssessment({observation:{
          id:row.id,kind:row.kind,matchLabel:row.matchLabel,matchDate:row.matchDate,moment:row.moment,observed:row.observed
        }})));
        body.append(box);
      }
      for (const row of data.assessmentMoments) {
        const box = recordBox(row.caseId+'-'+row.evidenceId, 'Assessment moment · '+row.moment);
        box.append(node('p',[row.fixture,row.date].filter(Boolean).join(' · '),'small'),node('p',row.observed || 'Marked for review'),
          button('Open in assessment', () => openAssessment({caseId:row.caseId,evidenceId:row.evidenceId})));
        body.append(box);
      }
      if (data.priorities.length) body.append(node('h3', 'Training priorities'));
      for (const priority of data.priorities) {
        const box = recordBox(priority.id, priority.title);
        const sources = node('ul', '', 'match-linked-observations');
        for (const id of priority.observationIds) {
          const observation = data.observations.find(row => row.id === id);
          if (observation) {
            const line = node('li');
            line.append(button([sourceLabel(observation.kind),point(observation),observation.clipReference].filter(Boolean).join(' · '), () => {
              body.querySelector('[data-record-id="' + CSS.escape(id) + '"]')?.focus();
            }, 'match-evidence-reference'));
            sources.append(line);
          }
        }
        const plan = node('dl'); plan.append(node('dt','Practice plan'), node('dd',priority.practice), node('dt','Next-game measure'), node('dd',priority.measure));
        if (sources.childElementCount) box.append(node('strong', 'Supporting observations'), sources);
        box.append(plan);
        for (const check of data.checks.filter(row => row.priorityId === priority.id)) {
          const followUp = recordBox(check.id, 'Next-game check', 'h5'); followUp.classList.add('match-check-result');
          followUp.append(node('p', point(check), 'small'), node('p', check.result));
          if (check.nextStep) { const next = node('dl'); next.append(node('dt','Next step'),node('dd',check.nextStep)); followUp.append(next); }
          box.append(followUp);
        }
        box.append(button('Check next game', event => openEditor('check', priority, event.currentTarget)));
        body.append(box);
      }
    }
    return {section, status, addFrom(source) {openEditor('observation',source);}, show(records) {
      data = {intakes:records.intakes || [], observations:records.observations || [], assessmentMoments:records.assessmentMoments || [], priorities:records.priorities || [], checks:records.checks || []};
      status.textContent = ''; renderLog();
    }};
  }
  function parentReport(entry, load, openLog) {
    const section = node('details', '', 'profile-history parent-report');
    section.id = 'profile-parent-report';
    const summary = node('summary', 'Parent report'), status = node('p', '', 'small'), content = node('div');
    status.setAttribute('role','status'); section.append(summary,status,content);
    const labels = {observationSummary:'Match observations',strengths:'Strengths',trainingFocus:'Training priority',progress:'Next-game progress'};
    const pendingCheck = 'Next-game progress is pending for this report.';
    const pdfModule = '/workspace/assets/parent-report-pdf.js';
    let moduleUrl = pdfModule;
    let records, active = null, selectedReport = '';
    const account = identity;
    let viewKey = '', toggled = false;
    function openReports() {
      try {return JSON.parse(sessionStorage.getItem(viewKey)) || {};} catch {return {};}
    }
    function rememberView() {
      if (!viewKey || !section.isConnected || identity !== account || currentPlayer() !== entry.id) return;
      const views = openReports();
      if (section.open) views[entry.id] = selectedReport;
      else delete views[entry.id];
      try {
        if (Object.keys(views).length) sessionStorage.setItem(viewKey,JSON.stringify(views));
        else sessionStorage.removeItem(viewKey);
      } catch {}
    }
    reportViewScope.then(key => {
      if (!key || !section.isConnected || identity !== account || currentPlayer() !== entry.id) return;
      viewKey = key;
      if (toggled) {rememberView(); return;}
      const saved = openReports()[entry.id];
      if (typeof saved === 'string') {selectedReport = saved; section.open = true;}
    });
    function labeled(parent, title, control) {
      const label = node('label'); label.append(node('span',title),control); parent.append(label); return control;
    }
    function familyCopy(report) {
      return {playerName:entry.name, sections:Object.entries(labels).map(([key,heading]) => ({
        heading, text:key === 'progress' && !report.assessmentId && !report.checkId ? pendingCheck : report[key]
      }))};
    }
    function paper(copy) {
      const article = node('article', '', 'family-report-paper'); article.id = 'parent-report-preview';
      article.setAttribute('aria-label','Parent report for ' + copy.playerName);
      const heading = node('h3',copy.playerName); heading.tabIndex = -1;
      const header = node('header'); header.append(node('p', 'Star Soccer · Player development'),heading); article.append(header);
      for (const {heading,text} of copy.sections) {
        const part = node('section'); part.append(node('h4',heading),node('p',text));
        article.append(part);
      }
      return article;
    }
    function exportActions(copy, savedReport, allowEmail = true) {
      const group = node('div','','parent-report-exports');
      group.setAttribute('role','group'); group.setAttribute('aria-label','Report actions');
      const feedback = node('span','','small report-action-status');
      feedback.setAttribute('role','status');
      const control = button('Download PDF', async () => {
        if (control.disabled || control.hasAttribute('aria-busy')) return;
        const account = identity;
        const stillVisible = () => identity === account && currentPlayer() === entry.id && control.isConnected
          && !control.closest('[hidden], details:not([open])') && !active?.saving;
        control.disabled = true; control.setAttribute('aria-busy','true');
        feedback.textContent = 'Preparing PDF…';
        try {
          const {createParentReportPdf,parentReportFilename} = await import(moduleUrl).catch(error => {
            // Browsers retain failed module imports for the lifetime of this page.
            moduleUrl = pdfModule + '#retry-' + Date.now();
            throw error;
          });
          if (!stillVisible()) return;
          const pdf = await createParentReportPdf(copy);
          if (!stillVisible()) return;
          const link = node('a'); link.hidden = true;
          const url = URL.createObjectURL(pdf);
          try {
            link.href = url; link.download = parentReportFilename(copy.playerName);
            document.body.append(link); link.click();
          } finally {
            link.remove(); setTimeout(()=>URL.revokeObjectURL(url),10_000);
          }
          feedback.textContent = 'PDF download started.';
        } catch {
          if (stillVisible()) feedback.textContent = 'Could not download the PDF. Select Download PDF to try again.';
        } finally {
          control.removeAttribute('aria-busy');
          if (!active?.saving) control.disabled = false;
          if (!stillVisible()) feedback.textContent = '';
        }
      });
      group.append(control);
      const actions = document.createDocumentFragment(); actions.append(group,feedback);
      const sharingAllowed = !savedReport?.assessmentId || (savedReport.canDraftEmail === true && !savedReport.staleAssessment);
      if (!context.profile.familyAccess || !allowEmail || !sharingAllowed) return actions;

      const emailStatus = node('span','','small report-action-status');
      emailStatus.setAttribute('role','status');
      const email = button('Draft parent email', () => {
        if (email.disabled || active?.saving || !context?.profile?.familyAccess || currentPlayer() !== entry.id) return;
        if (!savedReport) {
          emailStatus.textContent = 'Save this report in Coach Desk before drafting the parent email.';
          return;
        }
        requestDraft(false);
      });
      const sameReport = () => identity === account && context?.profile?.familyAccess && currentPlayer() === entry.id &&
        selectedReport === savedReport?.id && email.isConnected && !email.closest('[hidden], details:not([open])');
      async function requestDraft(lookup) {
        if (!sameReport() || email.hasAttribute('aria-busy')) return;
        email.disabled = true; email.setAttribute('aria-busy','true');
        emailStatus.textContent = lookup ? 'Checking for a saved Gmail draft…' : 'Preparing Gmail draft…';
        try {
          const eventName = lookup ? 'coach:lookup-parent-report-email' : 'coach:draft-parent-report-email';
          const result = await new Promise((resolve,reject) => window.dispatchEvent(new CustomEvent(eventName,{
            detail:{playerId:entry.id,reportId:savedReport.id,version:savedReport.version,resolve,reject}
          })));
          if (!sameReport()) return;
          if (lookup && result.draft === null) {
            emailStatus.textContent = ''; email.disabled = false; return;
          }
          const {recipient,draftUrl} = lookup ? result.draft : result;
          emailStatus.replaceChildren(node('span','Unsent Gmail draft for '+recipient+'. '+copy.playerName+'’s report is attached.'));
          if (typeof draftUrl === 'string' && draftUrl.startsWith('https://mail.google.com/mail/')) {
            const link = node('a','Open draft in Gmail','parent-report-draft-link');
            link.href = draftUrl; link.target = '_blank'; link.rel = 'noopener noreferrer';
            emailStatus.append(link);
          } else {
            emailStatus.append(' Open Gmail Drafts to review it.');
          }
        } catch (error) {
          if (sameReport()) {
            emailStatus.textContent = error.message || 'Could not check the Gmail draft.';
            if (error.code === 'PARENT_REPORT_CHANGED') emailStatus.append(' ',button('Reload saved report',()=>load(true)));
            else emailStatus.append(' ',button('Check again',()=>requestDraft(true)));
          }
        } finally {
          email.removeAttribute('aria-busy');
        }
      }
      if (savedReport && section.open) {
        email.disabled = true;
        queueMicrotask(()=>requestDraft(true));
      }
      group.append(email); actions.append(emailStatus);
      return actions;
    }
    function landing() {
      content.replaceChildren(); status.textContent = '';
      const reports = records.reports || [], current = reports.find(r => r.id === selectedReport) || reports[0];
      const assessmentSources = records.assessmentReportSources;
      const legacyAvailable = records.priorities.length > 0;
      const actions = node('div','','match-log-actions');
      if (current) {
        selectedReport = current.id;
        if (section.open) rememberView();
        if (reports.length > 1) {
          const select = labeled(content,'Saved reports',node('select'));
          for (const [index,r] of reports.entries()) {
            const source = assessmentSources.find(s => s.assessmentId === r.assessmentId && s.priorityId === r.priorityId);
            const title = r.assessmentId ? 'Assessment · ' + (source?.title || 'Player development')
              : records.priorities.find(p => p.id === r.priorityId)?.title || 'Player development';
            select.append(new Option(title + ' · ' + dateLabel(r.updatedAt.slice(0,10)) + ' · ' + (reports.length-index),r.id));
          }
          select.value = current.id; select.onchange = () => {selectedReport = select.value; landing();};
        }
        const copy = familyCopy(current);
        content.append(node('p','Private draft · Parent preview','small'),paper(copy));
        actions.append(exportActions(copy,current));
        if (current.assessmentId) {
          if (current.staleAssessment) {
            content.append(node('p','The assessment has changed since this report was saved.','small'));
            const source = assessmentSources.find(s => s.assessmentId === current.assessmentId && s.priorityId === current.priorityId);
            if (source && current.canEdit) actions.append(button('Refresh from assessment',()=>prepareAssessment(current,source)));
          }
        } else if (current.canEdit) actions.append(button('Edit report',()=>edit(current)));
      }
      if (assessmentSources.length || legacyAvailable) {
        actions.append(button('Prepare report',()=>assessmentSources.length ? prepareAssessment() : edit(null),current?'secondary':'button'));
      } else if (!current) {
        content.append(node('p','Add a training priority with match evidence or review a fixture in an approved assessment to prepare a parent report.'));
        actions.append(button('Open match observation log',openLog));
      }
      content.append(actions);
    }
    function beginDraft() {
      const hadNote = !!composer;
      if (!leaveDraft()) return;
      if (hadNote) render();
      const draft = {dirty:false,saving:false,close() {
        if (logDraft === draft) logDraft = null;
        active = null; landing();
      }};
      active = logDraft = draft;
      return draft;
    }
    async function saveReport(input,draft) {
      if (!input || draft.saving) return;
      draft.saving = true;
      const controls = [...section.querySelectorAll('button,fieldset,select')].filter(el=>!el.disabled);
      for (const control of controls) control.disabled = true;
      status.textContent = 'Saving private draft…';
      try {
        const {report} = await new Promise((resolve,reject)=>window.dispatchEvent(new CustomEvent('coach:save-match-log',{
          detail:{operation:'report',input,resolve,reject}
        })));
        if (!section.isConnected || logDraft !== draft) return;
        records.reports = [report,...records.reports.filter(r=>r.id !== report.id)];
        selectedReport = report.id;
        draft.close(); status.textContent = 'Draft saved in Coach Desk.'; content.querySelector('article h3')?.focus();
      } catch (error) {
        if (!section.isConnected || logDraft !== draft) return;
        status.textContent = error.message || 'Could not save the report. Your wording is still here.';
        if (error.code === 'PARENT_REPORT_CHANGED') status.append(' ',button('Reload saved report',()=>{if(leaveDraft())load(true);}));
      } finally {
        draft.saving = false;
        for (const control of controls) if (control.isConnected) control.disabled = false;
      }
    }
    function prepareAssessment(saved, existingSource) {
      const draft = beginDraft();
      if (!draft) return;
      const sources = existingSource ? [existingSource] : records.assessmentReportSources;
      const id = saved?.id || crypto.randomUUID(), version = saved?.version || 0;
      content.replaceChildren();
      const select = labeled(content,'Reviewed assessment priority',node('select'));
      for (const source of sources) {
        const label = source.date ? source.title + ' · ' + dateLabel(source.date) : source.title;
        select.add(new Option(label));
      }
      select.disabled = sources.length === 1;
      const preview = node('div');
      function showAssessment() {
        const source = sources[select.selectedIndex], copy = familyCopy(source);
        const actions = node('div','','match-log-actions');
        actions.append(exportActions(copy,undefined,false),button('Save draft',()=>saveReport({
          id,version,playerId:entry.id,assessmentId:source.assessmentId,assessmentVersion:source.version,priorityId:source.priorityId
        },draft),'button'));
        if (!saved && records.priorities.length) actions.append(button('Use match log',()=>edit(null)));
        actions.append(button('Back',()=>{if(leaveDraft())summary.focus();}));
        preview.replaceChildren(paper(copy),actions);
      }
      select.onchange = showAssessment; showAssessment(); content.append(preview);
      status.textContent = '';
      if (select.disabled) preview.querySelector('h3').focus();
      else select.focus();
    }
    function edit(saved) {
      const draft = beginDraft();
      if (!draft) return;
      const id = saved?.id || crypto.randomUUID(), version = saved?.version || 0;
      const form = node('form','','parent-report-form'), fields = node('fieldset'), evidence = node('fieldset','','observation-choices');
      const source = labeled(fields,'Source training priority',node('select'));
      for (const p of records.priorities) source.append(new Option(p.title,p.id));
      if (saved) source.value = saved.priorityId;
      fields.append(evidence);
      const check = labeled(fields,'Next-game check',node('select')), checkNote = node('p','','small');
      const practice = node('p','','small'); evidence.before(practice); fields.append(checkNote);
      const copy = node('button','Use selected notes','secondary'); copy.type = 'button'; fields.append(copy);
      const text = {}, notes = node('div','','parent-report-wording');
      notes.append(node('h3','Wording for parents'));
      for (const [key,title] of Object.entries(labels)) {
        const box = labeled(notes,title,node('textarea')); box.name = key; box.rows = 3; box.maxLength = 1800; box.required = true; box.value = saved?.[key] || '';
        text[key] = box;
        if (key === 'strengths') box.placeholder = 'Describe something the player did well in the selected match evidence.';
      }
      fields.append(notes);
      const feedback = node('p','','small'); feedback.setAttribute('role','status');
      const actions = node('div','','match-log-actions');
      let currentPriority = source.value, currentCheck = saved?.checkId || '';
      function selectedObs() {
        const ids = new Set([...evidence.querySelectorAll('input:checked')].map(input=>input.value));
        return records.observations.filter(row=>ids.has(row.id));
      }
      function showCheck() {
        const selected = records.checks.find(c=>c.id===check.value);
        checkNote.textContent = selected?.result || '';
        text.progress.disabled = !selected;
        text.progress.required = !!selected;
        text.progress.placeholder = selected ? '' : pendingCheck;
      }
      function sources(selectedIds, checkId) {
        const p = records.priorities.find(row=>row.id===source.value);
        practice.textContent = p.practice + '\n' + p.measure;
        evidence.replaceChildren(node('legend','Supporting observations'));
        for (const row of records.observations.filter(r=>p.observationIds.includes(r.id))) {
          const label = node('label'), input = node('input'); input.type = 'checkbox'; input.value = row.id;
          input.checked = selectedIds ? selectedIds.includes(row.id) : true;
          input.onchange = () => {
            if (input.checked || ![text.strengths,text.observationSummary].some(box=>box.value.trim())) return;
            if (!confirm('Remove this observation and clear the match observations and strengths wording that may refer to it?')) {input.checked=true;return;}
            text.strengths.value='';text.observationSummary.value='';
          };
          label.append(input,node('span',dateLabel(row.matchDate)+' · '+row.matchLabel+' · '+row.moment+'\n'+row.observed)); evidence.append(label);
        }
        check.replaceChildren(new Option('No follow-up selected',''));
        for (const c of records.checks.filter(r=>r.priorityId===p.id)) check.append(new Option(dateLabel(c.matchDate)+' · '+c.matchLabel+' · '+c.moment,c.id));
        check.value = checkId || ''; currentCheck = check.value; showCheck();
      }
      sources(saved?.observationIds,saved?.checkId);
      source.onchange = () => {
        if (Object.values(text).some(t=>t.value.trim()) && !confirm('Change priority and clear the wording for the previous one?')) {source.value=currentPriority;return;}
        currentPriority=source.value; Object.values(text).forEach(t=>{t.value='';}); sources();
      };
      check.onchange = () => {
        if ([text.strengths,text.progress].some(box=>box.value.trim()) &&
          !confirm('Change the selected check and clear the strengths and progress wording that may refer to it?')) {check.value=currentCheck;return;}
        currentCheck=check.value; text.progress.value=''; text.strengths.value=''; showCheck();
      };
      // Copy only the coach-selected passages. Source links, contacts, identifiers and intake details belong in the staff record.
      const privateDetails = /(?:\b(?:[a-z]+:\/\/|www\.|mailto:)|\b[\w.+-]+@[\w.-]+|\b[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\b|(?:\+?\d[\s().-]*){10,}|\brec[A-Za-z0-9]{14}\b|\b[a-f\d]{16,32}\b|\bSS-[A-Z\d-]{4,}\b|\b[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}\b|\b(?:confidential|staff.only|private note|do not share)\b)/iu;
      copy.onclick = () => {
        const p = records.priorities.find(row=>row.id===source.value), c = records.checks.find(row=>row.id===check.value);
        const suggestions = {observationSummary:selectedObs().map(row=>row.observed),trainingFocus:[p.title,p.practice],progress:c?[c.result,c.nextStep]:[]};
        let copied = false, skipped = false;
        for (const [key,parts] of Object.entries(suggestions)) {
          if (text[key].value.trim()) continue;
          const safe = parts.filter(part=>part && !privateDetails.test(part));
          const value = safe.join('\n\n');
          if (parts.some(part=>part && privateDetails.test(part)) || value.length>1800) skipped=true;
          if (value && value.length<=1800) {text[key].value=value; copied=true;}
        }
        if (copied) draft.dirty = true;
        feedback.textContent = (copied ? 'Review the starting wording and describe a strength in your own words.' : 'No empty field had suitable starting wording.') +
          (skipped ? ' A passage had internal details or was too long. Summarize it in your own words.' : '');
      };
      function read() {
        if (!form.reportValidity()) return null;
        const observationIds=selectedObs().map(row=>row.id);
        if (!observationIds.length) {feedback.textContent='Choose a supporting match observation.';evidence.querySelector('input')?.focus();return null;}
        const values={};
        for (const key of Object.keys(labels)) {
          values[key]=text[key].disabled?'':text[key].value.trim();
          if (!text[key].disabled && !values[key]) {feedback.textContent='Add the '+labels[key].toLowerCase()+' wording.';text[key].focus();return null;}
        }
        return {id,version,playerId:entry.id,priorityId:source.value,observationIds,checkId:check.value || null,...values};
      }
      let payload;
      const preview = node('div');
      const back = button('Back to editor',()=>{preview.hidden=true;form.hidden=false;text.observationSummary.focus();});
      function displayPreview() {
        payload=read(); if (!payload) return;
        const copy = familyCopy(payload), previewActions = node('div','','match-log-actions');
        previewActions.append(back,button('Save draft',()=>saveReport(payload,draft),'button'),exportActions(copy));
        feedback.textContent=''; preview.replaceChildren(paper(copy),previewActions); preview.hidden=false; form.hidden=true;
        preview.querySelector('h3').focus();
      }
      form.onsubmit = event=>{event.preventDefault();saveReport(read(),draft);};
      form.oninput = ()=>{draft.dirty=true;feedback.textContent='';};
      const submit = node('button','Save draft','secondary'); submit.type='submit';
      actions.append(button('Preview report',displayPreview,'button'),submit,button('Cancel',()=>{if(leaveDraft())summary.focus();}));
      form.append(fields,feedback,actions); preview.hidden=true;
      content.replaceChildren(node('p','Private draft in Coach Desk','small'),form,preview);
      status.textContent=''; source.focus();
    }
    // The native toggle event can run after an immediate navigation or reload.
    new MutationObserver(()=>{
      toggled = true; rememberView();
    }).observe(section,{attributes:true,attributeFilter:['open']});
    section.addEventListener('toggle',()=>{
      if(section.open){if(records&&!active)landing();else load();}
    });
    return {section,status,reset(){records=null;content.replaceChildren();},show(data){
      records={observations:data.observations||[],priorities:data.priorities||[],checks:data.checks||[],reports:data.reports||[],
        assessmentReportSources:data.assessmentReportSources||[]};
      if (!active) landing();
    }};
  }
  function matchAnalysis(entry) {
    const panels = node('div', '', 'player-match-panels');
    panels.dataset.playerId = entry.id;
    const section = node('details', '', 'profile-history');
    section.id = 'profile-match-analysis'; section.dataset.playerId = entry.id;
    const summary = node('summary', 'Match Analysis'), content = node('div');
    content.setAttribute('aria-live', 'polite'); section.append(summary,content);
    const log = observationLog(entry, load);
    const report = parentReport(entry,load,()=>{log.section.open=true;log.section.querySelector('summary').focus();});
    if (context.profile.familyAccess || context.personalInquiryInbox) panels.append(section);
    panels.append(log.section,report.section);
    let loaded = false, loading = false;
    async function load(force) {
      if (loading || (loaded && force!==true) || !(section.open || log.section.open || report.section.open)) return;
      if (force===true) {loaded=false;report.reset();}
      loading = true; content.textContent = 'Loading Match Analysis…'; log.status.textContent = 'Loading match log…'; report.status.textContent = 'Loading parent report…';
      try {
        const records = await new Promise((resolve,reject) => window.dispatchEvent(new CustomEvent('coach:player-match-analysis', {
          detail:{playerId:entry.id,resolve,reject}
        })));
        if (!panels.isConnected || selected !== entry.id || context?.tab !== 'profiles') return;
        const intakes = records.intakes || [];
        loaded = true;
        content.textContent = intakes.length ? '' : 'No Match Analysis inquiries linked to this player.';
        for (const intake of intakes) {
          const item = node('article', '', 'profile-match-record');
          item.append(node('h3', intake.kind === 'video' ? 'Video Analysis' : 'Match Observation'), node('p', intake.subject, 'small'));
          const fields = node('dl');
          for (const [label,text] of [['Development focus',intake.focus],[intake.kind === 'video' ? 'Video reference' : 'Match details',intake.details],['Next action',intake.nextAction]]) {
            if (text) fields.append(node('dt', label), node('dd', text));
          }
          if (fields.childElementCount) item.append(fields);
          item.append(button('Review intake', () => window.dispatchEvent(new CustomEvent('coach:review-match-intake', {detail:{messageId:intake.messageId}}))));
          item.append(button('Log a match moment', () => log.addFrom(intake)));
          content.append(item);
        }
        log.show(records); report.show(records);
      } catch {
        if (!panels.isConnected) return;
        content.textContent = 'Could not load Match Analysis. ';
        content.append(button('Retry Match Analysis', load));
        log.status.textContent = 'Could not load the match log. ';
        log.status.append(button('Retry match log', load));
        report.status.textContent='Could not load the parent report. '; report.status.append(button('Retry parent report',()=>load(true)));
      } finally { loading = false; }
    }
    section.addEventListener('toggle', load);
    return panels;
  }
  function profileBack(playerId) {
    const back = button(fromFamilies ? '←\u00a0Back to families' : '←\u00a0All players', () => {
      if (fromFamilies) {
        if (leaveDraft()) window.history.back();
        return;
      }
      if (!openPlayer('')) return;
      notifySelection();
      (cards.querySelector('[data-profile-id="' + CSS.escape(playerId) + '"]') || search).focus();
    });
    back.id = 'profile-back'; back.disabled = saving || context.busy;
    return back;
  }
  function renderMissingPlayer() {
    const message = registryLoading ? 'Loading player profile…' : directoryError ? 'Could not load this player profile.' : 'This player profile is unavailable.';
    const heading = node('h2', message); heading.tabIndex = -1;
    detail.replaceChildren(profileBack(selected), heading);
    if (directoryError && !registryLoading) detail.append(button('Retry loading profile', () => {
      loadRegisteredPlayers(); render(); detail.querySelector('h2')?.focus();
    }));
  }
  function familyControls(entry) {
    const currentId = entry.familyId || null;
    const section = node('section', '', 'profile-family-link');
    section.dataset.playerId = entry.id; section.dataset.familyId = currentId || '';
    section.setAttribute('aria-label', 'Family');
    const link = node('a', currentId ? 'Open family profile' : 'Open Families');
    link.href = currentId ? '#view=families&family=' + encodeURIComponent(currentId) : '#view=families';
    const status = node('p', currentId ? '' : 'No family linked yet.', 'small');
    status.setAttribute('role', 'status');
    const edit = button(currentId ? 'Move to another family' : 'Link to family', () => choose(false));
    const unlink = button('Unlink from family', () => choose(true));
    const actions = node('div', '', 'profile-family-actions');
    if (currentId) actions.append(link, edit, unlink);
    else actions.append(edit, link);
    section.append(status, actions);
    if (currentId) window.dispatchEvent(new CustomEvent('coach:mount-family-contact', {detail:{host:section,familyId:currentId,playerId:entry.id}}));
    else window.dispatchEvent(new CustomEvent('coach:mount-parent-create', {detail:{host:section,playerId:entry.id}}));
    let form, currentLabel = '';
    async function choose(unlinking) {
      if (form || saving || context?.busy || logDraft?.saving) return;
      const editor = node('form');
      form = editor; actions.hidden = true;
      const prompt = node('p');
      const searchLabel = node('label', 'Search families'), query = node('input');
      query.type = 'search'; query.autocomplete = 'off'; searchLabel.append(query);
      const choiceLabel = node('label', 'Existing family'), choice = node('select');
      choice.required = true; choice.disabled = true; choiceLabel.append(choice);
      const buttons = node('div', '', 'profile-family-actions');
      const save = node('button', unlinking ? 'Confirm unlink' : currentId ? 'Move player' : 'Save family link', 'button');
      save.type = 'submit'; save.disabled = true;
      const cancel = button('Cancel', close);
      function close() {
        editor.remove(); form = null; actions.hidden = false;
        status.textContent = currentLabel ? 'Linked to ' + currentLabel + '.' : currentId ? '' : 'No family linked yet.';
        (unlinking ? unlink : edit).focus();
      }
      buttons.append(save, cancel);
      if (currentId) editor.append(prompt);
      if (currentId && !unlinking) editor.append(node('p', 'Bookings and payments that belong to this player will move with them. Shared records need review first.', 'small'));
      if (!unlinking) editor.append(searchLabel, choiceLabel);
      const review = node('div', '', 'family-transfer-review');
      review.hidden = true;
      editor.append(review, buttons); section.append(editor);
      (unlinking ? cancel : query).focus();
      status.textContent = 'Loading families…';
      let options;
      function filterOptions() {
        if (!options) return;
        const term = query.value.trim().toLocaleLowerCase(), previous = choice.value;
        const matches = options.filter(option => option.label.toLocaleLowerCase().includes(term));
        choice.replaceChildren(new Option(matches.length ? 'Choose a family' : 'No families found', ''));
        for (const option of matches) choice.append(new Option(option.label, option.id));
        choice.value = matches.some(option => option.id === previous) ? previous : '';
        choice.disabled = !matches.length; save.disabled = !choice.value;
        status.textContent = matches.length ? '' : term ? 'No matching families. Try another name.' :
          currentId ? 'No other families to choose from.' : 'No existing families to choose from.';
      }
      query.addEventListener('input', filterOptions);
      choice.addEventListener('change', () => { save.disabled = !choice.value; });
      editor.addEventListener('submit', async event => {
        event.preventDefault();
        const destination = unlinking ? null : options?.find(option => option.id === choice.value);
        if (!options || (!unlinking && !destination) || saving || pending || context?.busy || logDraft?.saving ||
            !editor.isConnected || selected !== entry.id || !context?.profile?.familyAccess) return;
        const familyId = destination?.id || null, ticket = epoch, version = loadVersion;
        review.hidden = true; review.replaceChildren();
        saving = true; query.disabled = choice.disabled = save.disabled = cancel.disabled = true;
        status.textContent = unlinking ? 'Removing family link…' : currentId ? 'Checking bookings and payments and moving the player…' : 'Saving family link…';
        try {
          const saved = await new Promise((resolve, reject) => window.dispatchEvent(new CustomEvent('coach:link-player-family', {
            detail:{playerId:entry.id, familyId, ...(currentId && {expectedFamilyId:currentId}), resolve, reject}
          })));
          if (ticket !== epoch) return;
          if (saved?.playerId !== entry.id || saved.familyId !== familyId) throw Error('The family change could not be confirmed. Try again.');
          saving = false;
          if (version !== loadVersion && !editor.isConnected) {
            loadRegisteredPlayers(); render(); return;
          }
          registered = registered.map(player => player.id === entry.id ? {...player,familyId} : player);
          if (registryLoading || version !== loadVersion) loadRegisteredPlayers();
          buildDirectory(); render();
          const confirmed = detail.querySelector('.profile-family-link');
          if (confirmed?.dataset.familyId === (familyId || '')) {
            let message = destination ? (currentId ? 'Moved to ' : 'Linked to ') + destination.label + '.' : 'Family link removed.';
            if (currentId && destination && saved.transferred) {
              const {bookings,payments} = saved.transferred;
              message += ' ' + bookings + (bookings === 1 ? ' booking' : ' bookings') + ' and ' + payments + (payments === 1 ? ' payment' : ' payments') + ' moved.';
            }
            confirmed.querySelector('[role="status"]').textContent = message;
            confirmed.querySelector(familyId ? 'a' : 'button').focus();
          }
        } catch (error) {
          if (ticket !== epoch) return;
          saving = false;
          query.disabled = choice.disabled = save.disabled = cancel.disabled = false;
          status.textContent = error.message || 'Could not confirm the family change. Try again.';
          if (error.issues?.length) {
            const list = node('ul'), money = new Intl.NumberFormat('en-CA', {style:'currency',currency:'CAD',currencyDisplay:'code'});
            for (const issue of error.issues) {
              const item = node('li');
              item.append(node('strong',[issue.reference || issue.id,Number.isFinite(issue.amount) ? money.format(issue.amount) : ''].filter(Boolean).join(' · ')),node('p',issue.reason));
              list.append(item);
            }
            const books = node('a', 'Review this family in Books');
            books.href = '#view=books&balance=family-' + encodeURIComponent(currentId);
            review.append(list,books); review.hidden = false;
          }
          if (error.pendingMove?.expectedFamilyId === currentId && !unlinking) {
            const waiting = options.find(option => option.id === error.pendingMove.familyId);
            if (waiting) {
              const resume = button('Resume move to ' + waiting.label, () => {
                query.value = ''; filterOptions(); choice.value = waiting.id; save.disabled = false;
                editor.requestSubmit(save);
              });
              review.append(resume); review.hidden = false;
            }
          }
          render();
          if (editor.isConnected) save.focus();
          if (error.status === 409 && !error.issues && !error.pendingMove) loadRegisteredPlayers();
        }
      });
      try {
        const families = await new Promise((resolve, reject) => window.dispatchEvent(new CustomEvent('coach:family-link-options', {
          detail:{playerId:entry.id,resolve,reject}
        })));
        if (!editor.isConnected) return;
        const choices = families.map(family => ({...family,label:[family.name,family.hint].filter(Boolean).join(' · ')}));
        if (currentId) {
          const current = choices.find(family => family.id === currentId);
          if (!current) { loadRegisteredPlayers(); throw Error('This family is unavailable. Check the current link and try again.'); }
          currentLabel = current.label;
          prompt.textContent = unlinking ? 'Remove ' + entry.name + ' from ' + currentLabel + '?' : 'Current family · ' + currentLabel;
        }
        options = choices.filter(family => family.id !== currentId);
        if (unlinking) {
          status.textContent = 'The player will appear separately in Families.';
          save.disabled = false;
        } else filterOptions();
      } catch (error) {
        if (!editor.isConnected) return;
        close(); status.textContent = error.message || 'Could not load families. Try again.';
      }
    }
    return section;
  }
  function renderDetail(entry) {
    const previousSessions = detail.querySelector('#profile-registered-sessions');
    const previousAnalysis = detail.querySelector('.player-match-panels');
    const previousFamily = detail.querySelector('.profile-family-link');
    const familyFocus = previousFamily?.contains(document.activeElement) && document.activeElement;
    const keepSessionsOpen = previousSessions?.open && previousSessions.dataset.playerId === entry.id;
    detail.replaceChildren();
    detail.append(profileBack(entry.id));
    const header = node('div', '', 'profile-heading'), name = node('h2', entry.name); name.tabIndex = -1;
    header.append(name); detail.append(header);
    const registryPlayer = context.profile.familyAccess && registered.find(player => player.id === entry.id);
    const knownLink = registryPlayer && !registryPlayer.familyLinkUnavailable && !directoryError && (!registryLoading || previousFamily?.dataset.playerId === entry.id);
    if (knownLink) {
      const same = previousFamily?.dataset.playerId === entry.id && previousFamily.dataset.familyId === (entry.familyId || '');
      detail.append(same ? previousFamily : familyControls(entry));
      if (familyFocus) (same ? familyFocus : detail.querySelector('.profile-family-actions button')).focus({preventScroll:true});
    } else if (context.profile.familyAccess && entry.familyId) {
      const family = node('a', 'Open family profile'); family.href = '#view=families&family=' + encodeURIComponent(entry.familyId); detail.append(family);
    } else if (registryPlayer?.familyLinkUnavailable) {
      const families = node('a', 'Open Families'); families.href = '#view=families'; detail.append(families);
    }
    detail.append(previousAnalysis?.dataset.playerId === entry.id ? previousAnalysis : matchAnalysis(entry));
    if (context.profile.familyAccess) detail.append(paidBookings(entry));
    if (!entry.rows.length) {
      detail.append(node('p','No sessions on the current roster.'));
      return;
    }
    const groups = new Map(); for (const row of entry.rows) groups.set(scopeKey(row.session), scopeLabel(row.session));
    if (!groups.has(group)) { const next = entry.rows.find(row => row.session.status !== 'Cancelled' && row.session.date >= today()) || entry.rows.at(-1); group = scopeKey(next.session); }
    header.append(node('p', [entry.age && 'Age ' + entry.age, groups.get(group)].filter(Boolean).join(' · '), 'small'));
    const rows = entry.rows.filter(row => scopeKey(row.session) === group), history = rows.filter(row => row.session.status !== 'Cancelled' && row.session.date <= today());
    const stats = node('div', '', 'profile-stats');
    for (const [value, label] of [['Present', 'Marked present'], ['Absent', 'Marked absent'], ['Not marked', 'Not marked']]) {
      const stat = node('div'); stat.append(node('strong', String(history.filter(row => (row.player.actualAttendance || 'Not marked') === value).length)), node('span', label)); stats.append(stat);
    }
    const status = node('p'); status.setAttribute('role', 'status');
    const open = button('Open player notes', () => openNotes(entry, rows)); open.id = 'profile-open-notes'; open.disabled = pending || saving || context.busy || !rows.some(row => row.session.status !== 'Cancelled');
    const add = button('Add private note', () => openComposer(entry, rows, 'General'), 'button'); add.id = 'profile-add-note'; add.disabled = open.disabled;
    const goalAction = button('Add development goal', () => openComposer(entry, rows, 'Goal')); goalAction.id = 'profile-add-goal'; goalAction.disabled = open.disabled;
    const actions = node('div', '', 'profile-actions'); actions.setAttribute('role', 'group'); actions.setAttribute('aria-label', 'Player notes and goals');
    const assessments = button('Player Assessments', () => window.dispatchEvent(new CustomEvent('coach:open-player-assessments', {detail:{player:{id:entry.id,name:entry.name}}})));
    assessments.disabled = pending || saving || context.busy;
    actions.append(add, goalAction, open, assessments, status); detail.append(actions); renderComposer();
    detail.append(parentContact(entry.id,rows[0].session.id));
    const currentDate = today();
    const upcoming = entry.rows.filter(({session}) => session.date >= currentDate && !['Cancelled', 'Completed'].includes(session.status));
    const registrations = node('details', '', 'profile-section profile-registrations');
    registrations.id = 'profile-registered-sessions'; registrations.dataset.playerId = entry.id;
    registrations.open = !!keepSessionsOpen;
    registrations.append(node('summary', 'Registered sessions · ' + upcoming.length + ' upcoming'));
    if (upcoming.length) {
      const list = node('ul', '', 'profile-session-list');
      for (const {session, player} of upcoming) {
        const item = node('li'), link = node('a', '', 'profile-session-link'), description = node('span', '', 'profile-session-description');
        if (saving || pending || context.busy) {
          link.setAttribute('role', 'link');
          link.setAttribute('aria-disabled', 'true');
        } else {
          link.href = '#view=plan&session=' + encodeURIComponent(session.id) + '&section=attendance';
          link.addEventListener('click', event => {
            if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
            if (!leaveDraft()) event.preventDefault();
          });
        }
        description.append(node('strong', [dateLabel(session.date), session.time].filter(Boolean).join(' · ')));
        const info = [session.label, session.location, player.status].filter(Boolean).join(' · ');
        if (info) description.append(node('span', info, 'small'));
        link.append(description, node('span', 'Roster', 'profile-session-action'));
        item.append(link); list.append(item);
      }
      registrations.append(list);
    } else registrations.append(node('p', 'No upcoming dates on your accessible rosters.', 'small'));
    detail.append(registrations);
    detail.append(stats, node('p', 'Attendance through today.', 'small'));
    const notes = observations(entry, rows), columns = node('div', '', 'profile-columns');
    const goals = notes.filter(note => note.category === 'Goal'), progress = node('div', '', 'profile-goal-progress');
    progress.setAttribute('aria-label', 'Development goal progress');
    for (const [state, label] of [['planned','Planned'],['in-progress','In progress'],['achieved','Achieved']]) progress.append(node('span', goals.filter(note => (note.goal?.status || 'planned') === state).length + ' ' + label.toLowerCase(), 'goal-progress goal-progress-' + state));
    if (goals.length) detail.append(progress);
    columns.append(notesSection('Development goals', notes.filter(note => note.category === 'Goal'), 'No goals saved for this group yet.'), notesSection('Coaching observations', notes.filter(note => note.category !== 'Goal'), 'No player notes saved for this group yet.'));
    detail.append(columns);
    const historyBox = node('details', '', 'profile-history'); historyBox.append(node('summary', 'Attendance history · ' + history.length + ' recorded dates'));
    for (const row of [...history].reverse()) {
      const item = node('div', '', 'profile-history-row'); item.append(node('span', dateLabel(row.session.date) + ' · ' + row.session.time), node('strong', row.player.actualAttendance || 'Not marked')); historyBox.append(item);
    }
    if (!history.length) historyBox.append(node('p', 'No past attendance records for this group yet.', 'empty-state'));
    detail.append(historyBox, node('p', 'Only your accessible records are shown. Notes reflect the latest loaded history; refresh the roster for updates.', 'small'));
  }
  function render() {
    if (!context?.profile) return;
    const entry = directory.find(row => row.id === selected);
    const focusHeading = detail.querySelector('h2') === document.activeElement;
    document.getElementById('player-create').hidden = !!selected || !!deletedView || !context.profile.familyAccess;
    views.hidden = !!selected || !context.profile.familyAccess;
    activeTab.setAttribute('aria-pressed', String(!deletedView)); deletedTab.setAttribute('aria-pressed', String(!!deletedView));
    activeTab.disabled = deletedTab.disabled = saving;
    deletedPanel.hidden = !deletedView;
    toolbar.hidden = count.hidden = cards.hidden = !!selected || !!deletedView; detail.hidden = !selected;
    retryRegistry.hidden = !!selected || !!deletedView || !directoryError;
    if (deletedView) { cards.replaceChildren(); detail.replaceChildren(); renderDeleted(deletedView); return; }
    deletedList.replaceChildren(); deletedStatus.textContent = '';
    if (selected) cards.replaceChildren();
    if (entry) { renderDetail(entry); renderDeleteAction(entry); }
    else if (selected) renderMissingPlayer();
    else { detail.replaceChildren(); renderList(); }
    if (focusHeading && selected) detail.querySelector('h2')?.focus({preventScroll:true});
  }
  search.addEventListener('input', renderList); filter.addEventListener('change', renderList);
  window.addEventListener('coach:player-created', event => {
    if (context?.tab !== 'profiles' || !context.profile?.familyAccess) return;
    const record = event.detail;
    loadVersion++; registryLoading = false;
    if (!registered.some(player => player.id === record.id)) registered.push(record);
    buildDirectory();
    if (openPlayer(record.id)) notifySelection();
    loadRegisteredPlayers(false);
  });
  window.addEventListener('coach:family-membership-changed', () => {
    if (context?.tab === 'profiles' && context.profile?.familyAccess) loadRegisteredPlayers();
  });
  window.addEventListener('coach:context', event => {
    const next = event.detail, key = next?.profile ? [next.profile.email, next.profile.role, next.profile.sessionVersion].join(':') : '';
    const identityChanged = key !== identity || context?.profile?.familyAccess !== next?.profile?.familyAccess;
    if (identityChanged) {
      changeReportViewScope(next?.profile?.familyAccess ? key : '');
      deletedProfiles.clear(); visibilitySource = null; epoch++; discard(); saving = false; identity = key;
      selected = group = ''; directory = []; scopeBySession.clear(); rosterSource = null; search.value = '';
      filter.replaceChildren(); cards.replaceChildren(); detail.replaceChildren(); count.textContent = ''; pending = false;
    }
    const enteringProfiles=context?.tab!=='profiles' && next?.tab==='profiles';
    const leavingProfiles=context?.tab==='profiles' && next?.tab!=='profiles';
    if (leavingProfiles || identityChanged) {
      if (deletedView?.restoring) saving = false;
      deletedView = null; deletedList.replaceChildren(); deletedStatus.textContent = ''; views.hidden = deletedPanel.hidden = true;
      if (identityChanged || fromFamilies || !directory.some(entry => entry.id === selected && entry.rows.length)) { selected = group = ''; fromFamilies = false; }
      removal = null;
      registered=[]; loadVersion++; directoryError=false; registryLoading=false; rosterSource=null;
    }
    context = next;
    if (!next?.profile) { detail.hidden = true; return; }
    if (next.tab !== 'profiles') {
      if (leavingProfiles) { cards.replaceChildren(); detail.replaceChildren(); count.textContent = ''; }
      if (leavingProfiles || (rosterSource && rosterSource !== next.sessions)) {
        directory=[]; scopeBySession.clear(); rosterSource=null; filter.replaceChildren();
      }
      return;
    }
    const refreshProfiles=rosterSource !== next.sessions;
    if (refreshProfiles) {
      buildDirectory(); rosterSource = next.sessions;
    }
    if (next.profile.familyAccess && (enteringProfiles || refreshProfiles)) loadRegisteredPlayers(false);
    if (deletedView && refreshProfiles && !saving) loadDeletedProfiles(deletedView);
    render();
  });
  window.dispatchEvent(new CustomEvent('coach:request-context'));
})();

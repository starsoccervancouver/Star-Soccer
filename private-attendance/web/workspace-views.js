/* Presentation-only views over the authorized group snapshot. No storage or requests. */
(() => {
  'use strict';
  const states = new Map(), mounts = new Map(); let identity = '';
  const defaultMode = () => ['grid','list','calendar'].includes(document.body.dataset.deskSessionView) ? document.body.dataset.deskSessionView : 'grid';
  const make = (tag, text = '', cls = '') => { const el = document.createElement(tag); el.textContent = text; el.className = cls; return el; };
  const localDateFormat = new Intl.DateTimeFormat('en-CA', { timeZone: window.CoachClub?.timeZone || 'America/Vancouver', year:'numeric', month:'2-digit', day:'2-digit' });
  const today = () => localDateFormat.format(new Date());
  const parsed = date => /^\d{4}-\d{2}-\d{2}$/.test(date || '') && Number.isFinite(Date.parse(date + 'T12:00:00Z')) && new Date(date + 'T12:00:00Z').toISOString().slice(0,10) === date;
  const shortDayFormat = new Intl.DateTimeFormat('en-CA', {timeZone:'UTC',weekday:'short',month:'short',day:'numeric'});
  const monthFormat = new Intl.DateTimeFormat('en-CA', {timeZone:'UTC',month:'long',year:'numeric'});
  const fullDateFormat = new Intl.DateTimeFormat('en-CA', {timeZone:'UTC',weekday:'long',month:'long',day:'numeric',year:'numeric'});
  const longDayFormat = new Intl.DateTimeFormat('en-CA', {timeZone:'UTC',weekday:'long',month:'long',day:'numeric'});
  const format = (date, formatter) => formatter.format(new Date(date + 'T12:00:00Z'));
  const startMinute = session => { const text=String(session.time||''),first=text.split(/[–—-]/)[0],match=first.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);if(!match)return 1440;const suffix=(match[3]||text.match(/am|pm/gi)?.at(-1)||'').toLowerCase(),hour=Number(match[1]);return (suffix?hour%12+(suffix==='pm'?12:0):hour)*60+Number(match[2]||0); };
  function mountNavigation() {
    const nav = document.getElementById('navigation'); if (!nav || nav.querySelector('.desk-nav-more')) return;
    const toggle = make('button', 'More', 'desk-nav-more'), items = make('div', '', 'desk-nav-more-items'), media = matchMedia('(max-width: 900px)');
    toggle.type = 'button'; toggle.setAttribute('aria-expanded', 'false'); toggle.setAttribute('aria-controls', 'desk-nav-more-items'); items.id = 'desk-nav-more-items';
    for (const button of nav.querySelectorAll('button[data-tab]')) if (!['home', 'plan', 'books'].includes(button.dataset.tab)) items.append(button);
    nav.append(toggle, items);
    const close = () => { toggle.setAttribute('aria-expanded', 'false'); items.hidden = media.matches; };
    const sync = () => { toggle.hidden = !media.matches; close(); };
    toggle.addEventListener('click', () => { const open = toggle.getAttribute('aria-expanded') !== 'true'; toggle.setAttribute('aria-expanded', String(open)); items.hidden = !open; });
    nav.addEventListener('click', event => {
      const destination = event.target.closest('button[data-tab]');
      if (!destination || !media.matches || items.hidden) return;
      if (destination.getAttribute('aria-current') !== 'page') return;
      close();
      if (items.contains(destination)) document.getElementById('page-title')?.focus({preventScroll:true});
    });
    nav.addEventListener('focusout', event => { if (event.relatedTarget && !nav.contains(event.relatedTarget)) close(); });
    nav.addEventListener('keydown', event => { if (event.key === 'Escape' && !items.hidden && media.matches) { close(); toggle.focus(); } });
    document.addEventListener('click', event => { if (!nav.contains(event.target)) close(); });
    new MutationObserver(() => toggle.classList.toggle('nav-active', !!items.querySelector('[aria-current="page"]'))).observe(items, {subtree:true, attributes:true, attributeFilter:['aria-current']});
    window.addEventListener('coach:context', event => { toggle.disabled = !!event.detail?.busy; if (!event.detail?.profile) close(); });
    media.addEventListener('change', sync); sync();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountNavigation, {once:true}); else mountNavigation();
  // Keep a single next-session action, including when a phone rotates.
  const phone = window.matchMedia('(max-width: 700px)');
  function clearNext() {
    document.querySelector('#panel-home > [data-coach-views="next"]')?.remove();
  }
  phone.addEventListener('change', () => {
    const entry = mounts.get('overview');
    if (entry) mount(entry.host, entry.key, entry.options);
  });
  function mount(host, key, options) {
    if (!host) return;
    const { groups, locked = false, onOpen } = options;
    mounts.set(key, {host, key, options});
    const state = states.get(key) || { mode:defaultMode(), date:today(), month:today().slice(0,7) }; states.set(key, state);
    host.querySelectorAll(':scope > [data-coach-views]').forEach(el => el.remove());
    host.dataset.coachView = state.mode;
    const render = focus => { mount(host, key, { groups, locked, onOpen }); if (focus) host.querySelector('[data-view-action="' + focus + '"]')?.focus({ preventScroll:true }); };
    const button = (text, action, run) => { const b = make('button', text, 'secondary'); b.type='button'; b.dataset.viewAction=action; b.disabled=locked; b.addEventListener('click', () => { if (!locked) run(); }); return b; };
    const toolbar = make('div', '', 'coach-view-switch'); toolbar.dataset.coachViews='toolbar'; toolbar.setAttribute('role','group'); toolbar.setAttribute('aria-label','Display view');
    toolbar.append(make('span', 'View', 'coach-view-label'));
    for (const mode of ['calendar','list','grid']) { const b=button(mode[0].toUpperCase()+mode.slice(1), mode, () => { state.mode=mode; render(mode); }); b.setAttribute('aria-pressed', String(state.mode===mode)); toolbar.append(b); }
    const anchor=host.querySelector(':scope > .coaching-agenda, :scope > #planner-days');
    if (anchor) anchor.before(toolbar); else host.append(toolbar);
    if (key === 'overview') {
      clearNext();
      const next = window.CoachPlanner?.nextSession(groups.flatMap(group => group.sessions));
      const group = next && groups.find(item => item.sessionIds.includes(next.id));
      if (group) {
        const resume = button('', 'continue-group', () => onOpen(next.id)); resume.className = 'coach-next-group'; resume.dataset.coachViews = 'next'; resume.dataset.nextSessionId = next.id;
        const home = host.closest('#panel-home');
        if (phone.matches && home) {
          const date = next.date === today() ? 'Today' : format(next.date, shortDayFormat);
          resume.append(make('span', window.CoachPlanner.inProgress?.(next) ? 'In progress' : 'Next session', 'coach-next-label'),
            make('span', date, 'coach-next-date'),
            make('strong', next.label || group.label),
            make('span', [next.time, next.location].filter(Boolean).join(' · '), 'coach-next-detail'));
          home.prepend(resume);
        } else {
          resume.append(make('span', 'Continue to next group\u00a0→', 'coach-next-label'), make('strong', group.label), make('span', format(next.date,shortDayFormat), 'coach-next-date'));
          toolbar.before(resume);
        }
      }
    }
    if (state.mode !== 'calendar') return;
    const calendar=make('section','','coach-calendar'); calendar.dataset.coachViews='calendar'; calendar.setAttribute('aria-label','Session calendar'); toolbar.after(calendar);
    const unique=new Map(); for(const group of groups) for(const session of group.sessions) if(parsed(session.date)&&!unique.has(session.id)) unique.set(session.id,{session,group});
    const rows=[...unique.values()].sort((a,b)=>a.session.date.localeCompare(b.session.date)||startMinute(a.session)-startMinute(b.session)||a.session.id.localeCompare(b.session.id));
    const rowsByDate=new Map();
    for(const row of rows){
      const date=row.session.date;
      if(!rowsByDate.has(date))rowsByDate.set(date,[]);
      rowsByDate.get(date).push(row);
    }
    const currentDay=today();
    const monthStart=state.month+'-01', heading=make('div','','coach-calendar-heading');
    heading.append(make('h3',format(monthStart,monthFormat)));
    const move = step => { const date=new Date(monthStart+'T12:00:00Z'); date.setUTCMonth(date.getUTCMonth()+step); state.month=date.toISOString().slice(0,7); state.date=rows.find(row=>row.session.date.startsWith(state.month))?.session.date||state.month+'-01'; render(step<0?'previous':'next'); };
    const previous=button('←','previous',()=>move(-1)); previous.setAttribute('aria-label','Previous month');
    const next=button('→','next',()=>move(1)); next.setAttribute('aria-label','Next month');
    heading.append(previous,button('Today','today',()=>{state.date=today();state.month=state.date.slice(0,7);render('today');}),next);calendar.append(heading);
    const grid=make('div','','coach-calendar-grid'); grid.setAttribute('role','group'); grid.setAttribute('aria-label',format(monthStart,monthFormat)+' dates');
    for(const day of ['Mon','Tue','Wed','Thu','Fri','Sat','Sun']) grid.append(make('span',day,'coach-calendar-weekday'));
    const start=new Date(monthStart+'T12:00:00Z'),offset=(start.getUTCDay()+6)%7,last=new Date(Date.UTC(start.getUTCFullYear(),start.getUTCMonth()+1,0,12)).getUTCDate();
    for(let i=0;i<offset;i++){const blank=make('span','','coach-calendar-blank');blank.setAttribute('aria-hidden','true');grid.append(blank);}
    for(let day=1;day<=last;day++) {
      const date=state.month+'-'+String(day).padStart(2,'0'),count=rowsByDate.get(date)?.length||0;
      const b=button('',date,()=>{state.date=date;render(date);});b.className='coach-calendar-day';b.dataset.date=date;
      b.setAttribute('aria-label',format(date,fullDateFormat)+' · '+count+' session'+(count===1?'':'s'));b.setAttribute('aria-pressed',String(state.date===date));
      if(date===currentDay)b.setAttribute('aria-current','date');b.append(make('strong',String(day)));if(count)b.append(make('span',String(count),'coach-calendar-count'));grid.append(b);
    }
    calendar.append(grid);
    const detail=make('section','','coach-calendar-detail'); detail.setAttribute('aria-live','polite');
    detail.append(make('h3',format(state.date,longDayFormat)));
    const selected=rowsByDate.get(state.date)||[];
    for(const {session,group} of selected){const row=make('article','','coach-calendar-session'),copy=make('div');copy.append(make('strong',group.label),make('p',[session.time,session.location,session.status==='Cancelled'?'Cancelled · read only':''].filter(Boolean).join(' · '),'small'));const open=button('Open session','open-'+session.id,()=>onOpen(session.id));open.dataset.sessionId=session.id;row.append(copy,open);detail.append(row);}
    if(!selected.length)detail.append(make('p','No assigned sessions on this date.','empty-state'));calendar.append(detail);
  }
  function setDefaultView(mode) {
    if (!['grid','list','calendar'].includes(mode)) return;
    for (const state of states.values()) state.mode = mode;
    document.querySelectorAll('[data-coach-view]').forEach(host => { host.dataset.coachView=mode; });
    for (const {host, key, options} of [...mounts.values()]) mount(host, key, options);
  }
  function unmount(key) {
    const entry=mounts.get(key);
    if(!entry)return;
    if (key === 'overview') clearNext();
    mounts.delete(key);
    entry.host.querySelectorAll(':scope > [data-coach-views]').forEach(el=>el.remove());
  }
  window.CoachViews=Object.freeze({mount,unmount,setDefaultView});
  window.addEventListener('coach:context',event=>{const profile=event.detail?.profile,key=profile?[profile.email,profile.role,profile.sessionVersion].join(':'):'';if(key===identity)return;identity=key;states.clear();mounts.clear();document.querySelectorAll('[data-coach-views]').forEach(el=>el.remove());document.querySelectorAll('[data-coach-view]').forEach(el=>delete el.dataset.coachView);});
})();

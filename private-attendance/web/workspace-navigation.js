/* Shareable private workspace locations; access is checked by the authenticated app. */
(() => {
  'use strict';
  for (const link of document.querySelectorAll('.desk-skip')) {
    link.addEventListener('click', event => {
      const target = document.getElementById(link.hash.slice(1));
      if (!target) return;
      event.preventDefault();
      target.focus();
    });
  }
  const views = new Set(['home','plan','profiles','assessments','families','books','ledger','attention','library','coaches','settings','team','activity','legacy']);
  const parse = hash => {
    const p = new URLSearchParams(hash.replace(/^#/, '')), view = p.get('view')==='reports'?'attention':p.get('view');
    if (!views.has(view)) return null;
    if (p.has('booking')) {
      const ledgerRecord=p.get('booking');
      return view==='ledger'&&p.size===2&&/^rec[A-Za-z0-9]{14}$/.test(ledgerRecord)?{view,ledgerRecord}:null;
    }
    if(p.has('field')&&(view!=='families'||!p.has('family')||p.size!==3||!['email','phone','name'].includes(p.get('field'))))return null;
    if(p.has('seat')&&(view!=='plan'||!p.get('session')||p.get('section')!=='attendance'||p.size!==4||!/^rec[A-Za-z0-9]{14}$/.test(p.get('seat'))))return null;
    if (p.has('record')) {
      const ledgerRecord=p.get('record');
      return view==='ledger'&&p.size===2&&/^[a-f0-9]{32}$/.test(ledgerRecord)?{view,ledgerRecord}:null;
    }
    if (p.has('item')) {
      const kind=p.get('filter'),id=p.get('item');
      const validId=/^[\w-]{43}$/.test(id)||kind==='inquiries'&&/^[a-f0-9]{10,32}$/.test(id);
      return p.get('view')==='reports'&&p.size===3&&['inquiries','registrations','payments','other'].includes(kind)&&validId
        ? {view,reportView:'open',reportKind:kind,reportItem:id} : null;
    }
    if (p.has('player')) {
      const playerId = p.get('player');
      return view === 'profiles' && p.size === 2 && /^rec[A-Za-z0-9]{14}$/.test(playerId) ? {view, playerId} : null;
    }
    const sessionId = p.get('session'), section = p.get('section') || 'plan';
    if (view === 'books' && section === 'payments') return p.size === 2 ? {view,bookTarget:'payments'} : null;
    if (p.has('balance') || p.has('receipt')) {
      const bookTarget=p.get('balance');
      if(p.has('receipt')){
        const receiptId=p.get('receipt');
        return view==='books'&&p.size===3&&/^(family|player)-rec[A-Za-z0-9]{14}$/.test(bookTarget)&&/^rec[A-Za-z0-9]{14}$/.test(receiptId)?{view,bookTarget,receiptId}:null;
      }
      if(view!=='books'||p.size!==2||!/^(family|booking|player)-rec[A-Za-z0-9]{14}$/.test(bookTarget))return null;
      return {view,bookTarget};
    }
    if (view==='attention') {
      const pane=p.get('section')||'open', filter=p.get('filter')||'all';
      if(sessionId || p.has('family') || !['open','roster','completed'].includes(pane)) return null;
      if(pane==='roster')return ['all','attendance','observations','details','registrations'].includes(filter)?{view,reportView:pane,reviewFilter:filter}:null;
      return ['all','inquiries','registrations','payments','other','advertising'].includes(filter)?{view,reportView:pane,reportKind:filter}:null;
    }
    if (sessionId && (view !== 'plan' || !/^rec[a-zA-Z0-9]{14}$/.test(sessionId)) || !['plan','attendance','notes'].includes(section)) return null;
    const familyId = p.get('family');
    if (p.has('family') && (view !== 'families' || !/^rec[a-zA-Z0-9]{14}$/.test(familyId))) return null;
    return {view, sessionId:sessionId || null, familyId, section,
      ...(p.has('field')?{contactField:p.get('field')}:{ }),...(p.has('seat')?{seat:p.get('seat')}:{ })};
  };
  const hashFor = route => { const p = new URLSearchParams({view:route.view==='attention'?'reports':route.view}); if(route.view==='ledger'&&route.ledgerRecord)p.set(/^rec/.test(route.ledgerRecord)?'booking':'record',route.ledgerRecord); if (route.sessionId) { p.set('session', route.sessionId); p.set('section', route.section);if(route.seat&&route.section==='attendance')p.set('seat',route.seat); } if (route.view==='attention' && route.reportView!=='open') {
    p.set('section',route.reportView); if(route.reportView==='roster' && route.reviewFilter!=='all') p.set('filter',route.reviewFilter);
  }
  if(route.view==='attention'&&route.reportView!=='roster'&&route.reportKind&&route.reportKind!=='all'){
    p.set('filter',route.reportKind);
    if(route.reportItem)p.set('item',route.reportItem);
  } if(route.view==='books'&&route.bookTarget==='payments')p.set('section','payments');
  else if(route.view==='books'&&route.bookTarget){p.set('balance',route.bookTarget);if(route.receiptId)p.set('receipt',route.receiptId);} if (route.familyId) { p.set('family', route.familyId); if(route.contactField)p.set('field',route.contactField); } if (route.playerId) p.set('player', route.playerId); return '#' + p; };
  let context = null, saved = '', applying = false, pending = parse(window.CoachInitialRoute || '');
  function current() {
    if (!context?.profile) return null;
    return {view:context.tab,contactField:context.contactField,seat:context.seat,ledgerRecord:context.ledgerRecord,bookTarget:context.bookTarget,receiptId:context.receiptId,reportView:context.reportView,reportKind:context.reportKind,reportItem:context.reportItem,reviewFilter:context.reviewFilter,familyId:context.tab === 'families' ? context.familyId : null,playerId:context.tab === 'profiles' ? window.CoachProfiles?.currentPlayer() : null,sessionId:context.tab === 'plan' && window.CoachPlanner?.isFocused() ? context.session?.id : null,section:context.workspaceView || 'plan'};
  }
  function remember(replace = false) {
    const route = current(); if (!route || !views.has(route.view) || applying || pending) return;
    const hash = hashFor(route); if (hash === saved) return;
    const prior=parse(saved);
    if(route.familyId&&route.familyId===prior?.familyId&&prior.contactField&&!route.contactField)replace=true;
    const state = replace ? history.state : {fromFamilyDirectory:!!(route.familyId || route.playerId) && saved === '#view=families'};
    history[replace || !saved ? 'replaceState' : 'pushState'](state, '', location.pathname + location.search + hash); saved = hash;
  }
  function apply(route, initial = false, push = false) {
    if (!route || applying || (!initial && !context?.profile)) return false;
    let opened = false;
    applying = true;
    const fromFamilyDirectory = push ? context?.tab === 'families' : history.state?.fromFamilyDirectory === true;
    window.dispatchEvent(new CustomEvent('coach:navigate-route', {detail:{...route, fromFamilyDirectory, resolve:accepted => {
      applying = false;
      opened = accepted;
      if (push) { if (accepted) remember(); }
      else if (!accepted && saved) history.replaceState(null, '', location.pathname + location.search + saved);
      else { saved = ''; remember(true); }
    }}}));
    return opened;
  }
  // Remember only validated report routes and opaque row keys. Search text
  // and family contact values must never be placed in a URL.
  const back=document.getElementById('queue-return');
  function syncReturn(){
    if(!back)return;
    const source=history.state?.queue;
    back.hidden=!context?.profile||context.tab==='attention'||parse(source||'')?.view!=='attention';
    if(!back.hidden){
      back.href=source;
      back.textContent=parse(source).reportView==='roster'?'← Back to roster review':'← Back to inbox';
    }else back.removeAttribute('href');
  }
  back?.addEventListener('click',event=>{
    if(event.button||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
    event.preventDefault();history.back();
  });
  window.CoachNavigation = {
    openReviewTarget(hash,row){
      const route=parse(hash);
      if(!route||context?.tab!=='attention'||!saved)return false;
      const queue=saved;
      history.replaceState({...history.state,reviewFocus:row},'',location.href);
      if(!apply(route,false,true)||saved===queue)return false;
      history.replaceState({...history.state,queue},'',location.href);
      syncReturn();
      return true;
    },
    parse,
    openFamilyPlayer(playerId) {
      return context?.tab === 'families' && context.profile?.familyAccess && apply({view:'profiles', playerId}, false, true);
    },
    openAssessmentPlayer(playerId) {
      return context?.tab === 'assessments' && apply({view:'profiles', playerId}, false, true);
    },
    signInFragment() {
      return pending ? hashFor(pending) : '';
    },
    openInitial(route = pending) {
      pending = null;
      return apply(route, true);
    }
  };
  window.addEventListener('coach:context', event => {
    context = event.detail;
    if (!context?.profile) { saved = ''; syncReturn(); return; }
    remember();syncReturn();
  });
  window.addEventListener('coach:focus-changed', () => remember());
  window.addEventListener('coach:profile-selection', () => remember());
  window.addEventListener('popstate', () => { if (!context?.profile) return; const route = parse(location.hash); if (route) apply(route); else if (saved) history.replaceState(null, '', location.pathname + location.search + saved); });
  window.addEventListener('hashchange', () => { if (!context?.profile || location.hash === saved || applying) return; const route = parse(location.hash); if (route) apply(route); else if (saved) history.replaceState(null, '', location.pathname + location.search + saved); });
})();

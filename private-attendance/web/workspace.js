(()=>{'use strict';
 let sessionAssessmentCues=[];
 const $=id=>document.getElementById(id),node=(tag,value='',cls='')=>{const e=document.createElement(tag);e.textContent=String(value??'');if(cls)e.className=cls;return e;};
 const club=window.CoachClub||{timeZone:'America/Vancouver',trainingDays:[3,4,5,0]};
 const preferenceKey='coach-desk-display-v1',startViews=['home','attendance','notes','plan','profiles','assessments','library'];
 const preferenceDefaults=()=>({start:'home',textSize:'standard',sessionView:'grid'});
 const cleanPreferences=value=>{
  if(!value||typeof value!=='object'||Array.isArray(value)||!Object.keys(value).every(k=>['start','textSize','sessionView','density','reduceMotion'].includes(k))||!startViews.includes(value.start)||value.density!==undefined&&!['comfortable','compact'].includes(value.density)||value.reduceMotion!==undefined&&typeof value.reduceMotion!=='boolean'||value.textSize!==undefined&&!['standard','large'].includes(value.textSize)||value.sessionView!==undefined&&!['grid','list','calendar'].includes(value.sessionView))return preferenceDefaults();
  return {start:value.start==='notes'?'profiles':value.start==='attendance'?'plan':value.start,textSize:value.textSize||'standard',sessionView:value.sessionView||'grid'};
 };
 let preferences=preferenceDefaults();try{preferences=cleanPreferences(JSON.parse(localStorage.getItem(preferenceKey)));}catch{}
 function applyPreferences(){const changed=document.body.dataset.deskSessionView!==preferences.sessionView;document.body.dataset.deskTextSize=preferences.textSize;document.body.dataset.deskSessionView=preferences.sessionView;if(changed)window.CoachViews?.setDefaultView(preferences.sessionView);}
 applyPreferences();
 const settingsTabs=['settings','team','activity','legacy'];
 const fragment=new URLSearchParams(location.hash.slice(1));let googleFailure=location.hash==='#google-error',enrollment=fragment.get('enroll'),googleEnabled=false;
 window.CoachInitialRoute=fragment.has('view')?location.hash:'';
 const returnState=fragment.get('view')==='books'&&fragment.has('receipt')&&history.state?.fromPayments?{fromPayments:true}:
  fragment.get('view')==='reports'&&fragment.has('item')&&history.state?.fromOverviewReport?{fromOverviewReport:true}:
  window.CoachInitialRoute&&history.state?.fromFamilyDirectory?{fromFamilyDirectory:true}:null;
 history.replaceState(window.CoachInitialRoute&&history.state?.queue?{...returnState,queue:history.state.queue}:returnState,'',location.pathname);
 let contactField='',reviewSeat='',homePanel='',contactRevision=0;
 function clearReviewUI(){
  contactField=reviewSeat=homePanel='';contactRevision++;
  for(const id of ['home-drilldown','review-update']){$(id).hidden=true;$(id).replaceChildren();}
  $('queue-return').hidden=true;$('queue-return').removeAttribute('href');
 }
 let hasOpenedGroup=false,workspaceView='plan',noteFolder='',groupSource=null,groupCache=[];
 let generation=0,csrf='',profile=null,data=null,selected='',tab=preferences.start,notes=[],tasks=[],users=[],editingNote=null,editingUser=null,plan={version:0,content:{}},saveBusy=false,loadingDesk=false,planSession=null,planLoad=0,attendanceView='upcoming',attendancePastDay='all',taskView='open';const attendanceCommands=new Map(),attendancePending=new Map(),attendanceErrors=new Map();
 const titles={ledger:['Fieldesk','Operations Ledger',''], assessments:['Player development','Player Assessments',''],books:['Fieldesk','Books',''],attention:['Fieldesk','Reports',''],families:['','Families',''],coaches:['Your coaching team','Coaching team',''],profiles:['Player development','Player profiles',''],library:['Your coaching toolkit','Drills & resources',''],home:['Fieldesk','Your week',''],attendance:['On the field','Attendance','Parent replies and actual attendance stay separate.'],notes:['Player development','Player notes & goals','Private observations, useful goals and coaching progress.'],plan:['Your training groups','Choose your group',''],tasks:['Follow through','Tasks & follow-ups','Your preparation, equipment and player follow-ups.'],settings:['Your workspace','Settings & profile',''],team:['Owner controls','Team & access','Approve accounts, assign sessions and control full access.'],activity:['Accountability','Activity log','Recent attendance, notes, planning and permission updates.'],legacy:['Admin-only history','Existing coaching records','Unattributed notes stay restricted to full-access accounts.']};
 const clubDateFormat = new Intl.DateTimeFormat('en-CA',{timeZone:club.timeZone,year:'numeric',month:'2-digit',day:'2-digit'});
 const sessionDayFormat = new Intl.DateTimeFormat('en-CA',{timeZone:'UTC',weekday:'short',month:'short',day:'numeric'});
 const timestampFormat = new Intl.DateTimeFormat('en-CA',{timeZone:club.timeZone,month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
 const monthDayFormat = new Intl.DateTimeFormat('en-CA',{timeZone:'UTC',month:'short',day:'numeric'});
 const timeFormat = new Intl.DateTimeFormat('en-CA',{timeZone:club.timeZone,hour:'numeric',minute:'2-digit'});
 const dateWithYearFormat = new Intl.DateTimeFormat('en-CA',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'});
 const completedDateFormat = new Intl.DateTimeFormat('en-CA',{timeZone:'America/Vancouver',dateStyle:'medium'});
 const today=()=>clubDateFormat.format(new Date()),day=v=>sessionDayFormat.format(new Date(v+'T12:00:00Z')),when=v=>v?timestampFormat.format(new Date(v)):'—';
 const full=()=>['owner','admin'].includes(profile?.role),session=()=>selected?data?.sessions.find(s=>s.id===selected):undefined,empty=text=>node('p',text,'empty-state');
 function allGroups(){if(groupSource!==data?.sessions){groupSource=data?.sessions;groupCache=window.CoachGroups?.groups(groupSource||[])||[];}return groupCache;}
 function selectedGroup(){const key=window.CoachGroups?.key(session());return key?allGroups().find(group=>group.key===key)||null:null;}
 function groupRows(){const group=selectedGroup();if(group?.verified)return group.sessions;const row=session();if(!row)return EMPTY_ROWS;if(fallbackRow!==row){fallbackRow=row;fallbackRows=[row];}return fallbackRows;}
 const EMPTY_ROWS=Object.freeze([]);let fallbackRow=null,fallbackRows=EMPTY_ROWS;
 function folderNotes(){const ids=new Set(groupRows().map(s=>s.id));return notes.filter(n=>ids.has(n.session_id)&&(n.player_id||'')===noteFolder);}
 function renderWorkspaceView(){
  const active=tab==='plan'&&!!window.CoachPlanner?.isFocused();
  $('panel-attendance').hidden=!active||workspaceView!=='attendance';
  const visibleId=$('panel-attendance').hidden?'':selected;
  if(visibleRosterId!==visibleId){
   visibleRosterId=visibleId;
   if(visibleId)checkRosterInBackground();
  }
  if($('panel-attendance').hidden)for(const card of $('roster').querySelectorAll('.visit-payment'))card.remove();
  $('panel-notes').hidden=!active||workspaceView!=='notes';$('session-plan-section').hidden=!active||workspaceView!=='plan';$('planner-save').hidden=workspaceView!=='plan';syncSessionPlayerControl(active);document.querySelectorAll('[data-session-view]').forEach(b=>{b.setAttribute('aria-pressed',String(b.dataset.sessionView===workspaceView));b.disabled=saveBusy||loadingDesk||plannerBusy()||tacticsBusy();});}
 function setWorkspaceView(view){if(!['attendance','plan','notes'].includes(view)||saveBusy||loadingDesk||plannerBusy()||tacticsBusy())return false;
  if(workspaceView==='plan'&&view!=='plan'&&window.CoachAssessments?.hasPracticeEdits()){
   if(!confirm('Discard the unsaved practice result?'))return false;
   window.CoachAssessments.discardPractice();
  }
  stopDictation();workspaceView=view;if(view==='attendance')renderAttendance();if(view==='notes')renderNotes();if(view==='plan')loadPlan();renderWorkspaceView();publishCoachContext();document.dispatchEvent(new Event('coach:dictation-state'));return true;}
 function notice(text,error=false){if(!error){$('global-error').hidden=true;$('global-error').textContent='';}const el=error?$('global-error'):$('notice');el.textContent=text;el.hidden=false;if(!error)setTimeout(()=>{el.hidden=true;},5000);}
 async function api(path,body,includeDesk=false,openingOverview=false,balanceTarget='',rosterMode='',balanceCheckedAt){
  const flow=generation;
  const headers=includeDesk?{'X-Coach-Desk':'full'}:{};
  if(path.startsWith('needs-attention/')&&body&&'cursor' in body&&!body.history)headers['X-Coach-Report-History']='first-page';
  if(path==='families'&&familyMode!=='session')headers['X-Coach-Family-View']='names';
  if(path==='session-books'&&body?.view==='payments')headers['X-Coach-Books-View']='payments';
  if(balanceTarget)headers['X-Coach-Balance']=balanceTarget;
  if(balanceTarget&&Number.isFinite(balanceCheckedAt))headers['X-Coach-Balance-Checked']=String(balanceCheckedAt);
  if(rosterMode)headers['X-Coach-Roster']=rosterMode;
  if(openingOverview&&path==='session-books')headers['X-Coach-Refresh']='unpaid';
  else if(openingOverview){headers['X-Coach-Overview']='unpaid';headers['X-Coach-Start']='balances-first';}
  if(path==='booking-payment'){
   if(Number.isFinite(displayedUnpaid?.checkedAt))headers['X-Coach-Payment-Balance']='payer';
   const estimate=paymentSaves.get(body?.id)?.expectedDueCents;
   if(body?.items&&!body.receiptId&&Number.isSafeInteger(estimate)&&estimate>=0)headers['X-Coach-Expected-Owing-Cents']=String(estimate);
  }
  const options={credentials:'same-origin',headers};
  if(path==='booking-payment')options.priority='high';
  if(body!==undefined){
   headers['Content-Type']='application/json';
   headers['X-CSRF-Token']=csrf;
   options.method='POST';
   options.body=JSON.stringify(body);
   if(['booking-payment','attendance'].includes(path)&&new Blob([options.body]).size<64000)options.keepalive=true;
  }
  return readResponse(await fetch('/workspace/api/'+path,options),path,flow,body);
 }
 async function readResponse(response,path,flow,body){
  const v=await response.json();
  if(!response.ok){
   if(response.status===401&&flow===generation&&!path.startsWith('auth/'))showLogin();
   const e=new Error(v.message||'That action could not be completed.');e.code=v.error;e.status=response.status;
   if(path==='bootstrap'&&e.code==='WORKSPACE_DAILY_LIMIT'&&Number.isSafeInteger(v.resetAt))e.resetAt=v.resetAt;
   if(path==='attendance'&&e.code==='ATTENDANCE_CHANGED'&&['Present','Absent','Not marked'].includes(v.currentStatus))e.currentStatus=v.currentStatus;
   if(path==='family-parent-name'&&Array.isArray(v.candidates))e.candidates=v.candidates;
   if(path==='families/link-player'&&flow===generation){
    if(e.code==='FAMILY_TRANSFER_REVIEW'&&Array.isArray(v.issues))e.issues=v.issues;
    if(v.pendingMove?.playerId===body.playerId)e.pendingMove=v.pendingMove;
   }
   if(response.status>=500&&/^[a-f0-9]{32}$/.test(v.requestId||''))e.message+=' Support reference: '+v.requestId;
   throw e;
  }
  if(flow!==generation)throw Error('Your session changed. Please try again.');
  return v;
 }
 const plannerDirty=()=>!!window.CoachPlanner?.isDirty()||!!window.CoachLibrary?.isDirty()||!!window.CoachResources?.isDirty()||!!window.CoachProfiles?.isDirty()||!!window.CoachAssessments?.isDirty();
 const plannerBusy=()=>!!window.CoachPlanner?.isBusy()||!!window.CoachLibrary?.isBusy()||!!window.CoachResources?.isBusy()||!!window.CoachProfiles?.isBusy()||!!window.CoachAssessments?.isBusy();
 const discardPlanner=()=>{window.CoachPlanner?.discard();window.CoachLibrary?.discard();window.CoachResources?.discard();window.CoachProfiles?.discard();window.CoachAssessments?.discard();};
 const tacticsDirty=()=>!!window.CoachTactics?.isDirty();
 const tacticsBusy=()=>!!window.CoachTactics?.isBusy();
 const discardTactics=()=>window.CoachTactics?.discard();
 // Modules share the authenticated transport. Never expose session tokens or
 // allow a late diagram response to cross account/session boundaries.
 window.addEventListener('coach:tactics-request',async event=>{
  const v=event.detail||{},write=!['list','source-list'].includes(v.operation),sourceRead=v.operation==='source-list';
  if(typeof v.resolve!=='function'||typeof v.reject!=='function')return;
  if(!['list','source-list','save','archive'].includes(v.operation)||!profile||!session()||v.payload?.sessionId!==selected||tab!=='plan'||saveBusy||loadingDesk||write&&session().status==='Cancelled'||sourceRead&&!groupRows().some(s=>s.id===v.payload?.sourceSessionId&&s.id!==selected)){v.reject(new Error('Choose an available session and wait for other changes to finish.'));return;}
  const selectedAtStart=selected,identityAtStart=profile.email,flow=generation;
  const controls=write?[...$('plan-form').querySelectorAll('input,textarea,select,button')].map(control=>[control,control.disabled]):[];
  if(write){stopDictation();saveBusy=true;controls.forEach(([control])=>control.disabled=true);renderAttendanceNavigation();}
  try{const result=await api('diagrams/'+(sourceRead?'list':v.operation),sourceRead?{sessionId:v.payload.sourceSessionId}:v.payload);if(flow!==generation||selected!==selectedAtStart||profile?.email!==identityAtStart)throw Error('Your session changed. Open this board again.');v.resolve(result);}
  catch(error){v.reject(error);}
  finally{if(write){saveBusy=false;if(flow===generation){controls.forEach(([control,disabled])=>control.disabled=disabled);renderAttendanceNavigation();}}}
 });
 function stopDictation(){document.dispatchEvent(new Event('coach:dictation-stop'));}
 window.addEventListener('coach:team-request',async event=>{
  const v=event.detail||{};if(typeof v.resolve!=='function'||typeof v.reject!=='function')return;
  if(!['list','notes'].includes(v.operation)||!profile||!full()||tab!=='coaches'||saveBusy||loadingDesk){v.reject(new Error('Open Coaching team with full access and wait for other changes to finish.'));return;}
  const flow=generation,identityAtStart=[profile.email,profile.role,profile.sessionVersion].join(':');
  try{const result=await api(v.operation==='list'?'coaching-team':'coaching-team/notes',v.operation==='list'?undefined:{email:v.payload?.email});if(flow!==generation||!profile||identityAtStart!==[profile.email,profile.role,profile.sessionVersion].join(':')||tab!=='coaches')throw Error('Your workspace changed. Reopen Coaching team.');v.resolve(result);}catch(error){v.reject(error);}
 });
 window.addEventListener('coach:resources-request',async event=>{
  const v=event.detail||{},write=v.operation!=='list';if(typeof v.resolve!=='function'||typeof v.reject!=='function')return;
  if(!['list','save','archive'].includes(v.operation)||!profile||tab!=='library'||saveBusy||loadingDesk){v.reject(new Error('Open Drills & resources and wait for other changes to finish.'));return;}
  const flow=generation,identityAtStart=profile.email;if(write){stopDictation();saveBusy=true;renderAttendanceNavigation();}
  try{const result=await api('resources/'+v.operation,v.payload||{});if(flow!==generation||profile?.email!==identityAtStart)throw Error('Your sign-in changed. Reopen your resources.');v.resolve(result);}
  catch(error){v.reject(error);}finally{if(write){saveBusy=false;if(flow===generation)renderAttendanceNavigation();}}
 });
 window.addEventListener('coach:library-request',async event=>{
  const v=event.detail||{},write=v.operation!=='list';
  if(typeof v.resolve!=='function'||typeof v.reject!=='function')return;
  if(!['list','save','archive'].includes(v.operation)||!profile||!['plan','library'].includes(tab)||tab==='plan'&&!session()||saveBusy||loadingDesk){v.reject(new Error('Open your drill library and wait for other changes to finish.'));return;}
  const flow=generation,selectedAtStart=selected,identityAtStart=profile.email;
  const controls=write?[...$('plan-form').querySelectorAll('input,textarea,select,button')].map(control=>[control,control.disabled]):[];
  if(write){stopDictation();saveBusy=true;controls.forEach(([control])=>control.disabled=true);renderAttendanceNavigation();}
  try{const result=await api('drills/'+v.operation,v.payload||{});if(flow!==generation||selected!==selectedAtStart||profile?.email!==identityAtStart)throw Error('Your session changed. Reopen the drill archive.');v.resolve(result);}
  catch(error){v.reject(error);}
  finally{if(write){saveBusy=false;if(flow===generation){controls.forEach(([control,disabled])=>control.disabled=disabled);renderAttendanceNavigation();}}}
 });
 window.addEventListener('coach:planner-navigate',event=>{
  const v=event.detail||{};if(typeof v.resolve!=='function')return;
  if(!['home','sessions'].includes(v.destination)||tab!=='plan'||saveBusy||loadingDesk||tacticsBusy()||plannerBusy())return v.resolve(false);
  if(v.destination==='home'){go('home');return v.resolve(tab==='home');}
  if((noteDirty()||planDirty()||tacticsDirty()||plannerDirty())&&!confirm('Return to groups and discard unsaved changes?'))return v.resolve(false);
  stopDictation();resetNote();restorePlanDraft();discardTactics();discardPlanner();window.CoachPlanner?.exitFocus();renderWorkspaceView();v.resolve(true);
 });
 let lastCoachContext;
 // Typing changes the unsaved indicator, not the roster or saved plan. Avoid
 // rebuilding all the supporting panels for each subsequent keystroke.
 function publishCoachContext(force=false){const next=data&&profile?{session:session(),sessions:data.sessions,personalInquiryInbox:!!data.personalInquiryInbox,groupSessions:groupRows(),selectedGroup:selectedGroup(),workspaceView,noteFolder,notes,tasks,profile,selected,tab,contactField,seat:reviewSeat,ledgerRecord:tab==='ledger'&&ledgerTrail.at(-1)?.view==='record'?ledgerTrail.at(-1).id:null,assessmentCues:planSession===selected?sessionAssessmentCues:null,reportView,reviewFilter,reportKind,reportItem,bookTarget,receiptId:bookReceiptId,familyId:activeFamilyId,plan,notePlayer:$('note-player').value,planDirty:planDirty(),planReady:planSession===selected&&!$('plan-focus').disabled&&session()?.status!=='Cancelled',busy:saveBusy||loadingDesk}:null;if(!force&&(next===lastCoachContext||next&&lastCoachContext&&Object.keys(next).every(key=>next[key]===lastCoachContext[key])))return;lastCoachContext=next;window.dispatchEvent(new CustomEvent('coach:context',{detail:next}));publishStatus();}
 function openCoachingSession(sessionId,next,view){if(saveBusy||loadingDesk||plannerBusy()||tacticsBusy()||!profile||!data||!['home','attendance','notes','plan'].includes(next))return false;const target=data.sessions.find(item=>item.id===sessionId);if(!target||!allowSessionChange(sessionId))return false;const targetView=view||(['attendance','notes'].includes(next)?next:workspaceView);if(selected!==sessionId){const same=window.CoachGroups?.sameGroup(session(),target);if(!same)noteFolder='';resetNote();resetRosterFilters();}selected=sessionId;workspaceView=targetView;$('show-all').checked=true;go('plan',true);if(workspaceView==='attendance')renderAttendance();if(workspaceView==='notes')renderNotes();publishCoachContext();const opened=tab==='plan'&&selected===sessionId;if(opened){hasOpenedGroup=true;window.CoachPlanner?.focusSession(sessionId);renderWorkspaceView();}return opened;}
 window.addEventListener('coach:profile-open',event=>{const v=event.detail||{};if(typeof v.resolve!=='function')return;const target=data?.sessions.find(row=>row.id===v.sessionId);if((tab!=='profiles'&&(tab!=='coaches'||!full()))||!target?.players.some(player=>player.playerId===v.playerId)||!openCoachingSession(v.sessionId,'notes'))return v.resolve(false);noteFolder=v.playerId;resetNote();$('note-search').value='';$('note-category-filter').value='all';$('note-review-filter').checked=false;renderSelector();renderNotes();if(v.goal){$('note-category').value='Goal';window.CoachGoals?.reset('note');$('note-body').focus();}publishCoachContext();v.resolve(true);});
 window.addEventListener('coach:focus-changed',()=>{renderWorkspaceView();document.dispatchEvent(new Event('coach:dictation-state'));});
 window.addEventListener('coach:navigate-route',event=>{const v=event.detail||{};if(typeof v.resolve!=='function')return;if(!profile||!data||saveBusy||loadingDesk||plannerBusy()||tacticsBusy()||!['home','plan','profiles','assessments','families','books','ledger','attention','library','coaches','settings','team','activity','legacy'].includes(v.view)||!supportedPanel(v.view)||v.view==='families'&&!profile.familyAccess||v.view==='books'&&!canViewBooks()||v.view==='ledger'&&(!data?.nativeLedgerAvailable||profile.role!=='owner')||v.view==='team'&&profile.role!=='owner'||['activity','legacy','coaches'].includes(v.view)&&!full())return v.resolve(false);if(v.sessionId){if(v.view!=='plan'||!data.sessions.some(s=>s.id===v.sessionId))return v.resolve(false);if(v.seat&&!data.sessions.some(s=>s.id===v.sessionId&&s.players.some(p=>p.attendanceId===v.seat)))return v.resolve(false);
   if(v.seat)resetRosterFilters();
   const opened=openCoachingSession(v.sessionId,'plan',v.section);
   if(opened&&v.seat){
    reviewSeat=v.seat;publishCoachContext();
    const slot=[...$('roster').children].find(el=>el.dataset.seat===reviewSeat);
    if(slot){slot.tabIndex=-1;slot.focus();slot.scrollIntoView({block:'center'});}
   }
   return v.resolve(opened);}if(v.view==='plan'&&window.CoachPlanner?.isFocused()){if((noteDirty()||planDirty()||tacticsDirty()||plannerDirty())&&!confirm('Return to groups and discard unsaved changes?'))return v.resolve(false);resetNote();restorePlanDraft();discardTactics();discardPlanner();window.CoachPlanner?.exitFocus();}go(v.view,false,v.familyId,v);
  if(v.view==='profiles')return v.resolve(tab==='profiles'&&(window.CoachProfiles?.openPlayer(v.playerId||'',v.fromFamilyDirectory)??!v.playerId));
  renderWorkspaceView();v.resolve(tab===v.view&&(tab!=='attention'||reportItem===(v.reportItem||''))&&(tab!=='books'||bookTarget===(v.bookTarget||'')&&bookReceiptId===(v.receiptId||'')));});
 window.addEventListener('coach:request-context',()=>{if(!data||!profile)return;const next=tab==='plan'&&!selected&&data&&!saveBusy&&!loadingDesk&&window.CoachPlanner?.nextSession(data.sessions);if(next){selected=next.id;$('show-all').checked=true;render();}else publishCoachContext(true);});
 async function saveQuickNote(event){
  const v=event.detail||{},payload=v.payload,fromProfile=event.type==='coach:profile-note-save',targetRow=fromProfile?data?.sessions.find(row=>row.id===payload?.sessionId):session();
  if(typeof v.resolve!=='function'||typeof v.reject!=='function')return;
  if(!profile||tab!==(fromProfile?'profiles':'plan')||!targetRow||targetRow.status==='Cancelled'||saveBusy||loadingDesk||tacticsBusy()||!fromProfile&&payload?.sessionId!==selected||fromProfile&&!payload?.playerId||payload?.playerId&&!targetRow.players.some(p=>p.playerId===payload.playerId)||typeof payload.body!=='string'||!payload.body.trim()||payload.body.length>6000){v.reject(new Error('Choose a player in this session and wait for other changes to finish.'));return;}
  const flow=generation,identity=profile.email,target=targetRow.id,known=new Set(notes.map(n=>n.id));
  const request={id:null,sessionId:target,playerId:payload.playerId||null,category:payload.category,body:payload.body,goal:payload.goal||null,reviewDate:fromProfile?payload.reviewDate||null:null,expectedVersion:0};
  saveBusy=true;stopDictation();renderAttendanceNavigation();publishCoachContext();
  try{
   let result;
   try{result=await api('notes/save',request);}
   catch(error){
    if(error.code)throw error;
    // A lost response must not create a second note when retried.
    try{const readback=await api('desk'),matches=(readback.notes||[]).filter(n=>!known.has(n.id)&&n.session_id===target&&(n.player_id||null)===request.playerId&&n.author_email===identity&&n.body===request.body&&n.category===request.category&&(n.review_date||null)===request.reviewDate&&JSON.stringify(n.goal||null)===JSON.stringify(request.goal?{successMeasure:request.goal.successMeasure||'',status:request.goal.status||'planned',evidence:request.goal.evidence||'',drillId:request.goal.drillId||null}:null));if(matches.length===1)result={note:matches[0]};}catch{}
    if(!result){const uncertain=new Error('The save could not be verified. Close this draft, refresh the roster and review the notes before adding it again.');uncertain.uncertain=true;throw uncertain;}
   }
   if(flow!==generation||profile?.email!==identity||!fromProfile&&selected!==target)throw Error('Your account or session changed. Reload the notes to check the save.');
   notes=[result.note,...notes.filter(n=>n.id!==result.note.id)];renderNotes();renderHome();v.resolve(result.note);
  }catch(error){v.reject(error);}
  finally{saveBusy=false;if(flow===generation){renderAttendanceNavigation();publishCoachContext();}}
 }
 window.addEventListener('coach:planner-note-save',saveQuickNote);
 window.addEventListener('coach:parent-contact',event=>{
  const {sessionId,playerId,resolve,reject}=event.detail;
  if(tab!=='profiles'||!profile)return reject(Error('Reopen the player profile.'));
  api('parent-contact',{sessionId,playerId}).then(resolve,reject);
 });
 window.addEventListener('coach:profile-note-save',saveQuickNote);
 window.addEventListener('coach:open-session',event=>{const v=event.detail||{};const accepted=openCoachingSession(v.sessionId,v.tab,v.workspaceView);if(typeof v.resolve==='function')v.resolve(accepted);});
 window.addEventListener('coach:add-note',event=>{const v=event.detail||{},target=data?.sessions.find(item=>item.id===v.sessionId);if(!target?.players.some(player=>player.playerId===v.playerId))return;if(noteDirty()&&!confirm('Start a new note and discard the current unsaved note?'))return;if(!openCoachingSession(v.sessionId,'notes'))return;noteFolder=v.playerId;resetNote();renderSelector();renderNotes();$('note-player').value=v.playerId;$('note-body').focus();publishCoachContext();});
 window.addEventListener('coach:insert-plan',event=>{
  const v=event.detail||{};if(saveBusy||loadingDesk||tab!=='plan'||planSession!==selected||session()?.status==='Cancelled'||!['warmup','technical','game','equipment'].includes(v.target)||typeof v.text!=='string'||!v.text.trim())return;
  const field=$('plan-'+v.target);if(field.disabled)return;
  if(v.target==='equipment'){const next=field.value.trim()?field.value.trimEnd()+'\n\n'+v.text.trim():v.text.trim();if(next.length>field.maxLength)return notice('Shorten these equipment notes before adding them.',true);stopDictation();field.value=next;field.dispatchEvent(new Event('input',{bubbles:true}));v.inserted=true;return;}
  if(!window.CoachPlanBlocks?.canAddDrill(v))return notice('This activity could not be added. Check the 16-activity limit, duration and instruction length.',true);
  stopDictation();if(!window.CoachPlanBlocks.addDrill(v))return;v.inserted=true;
  notice(v.diagram?'Activity and diagram added. Save the shared plan when ready.':'Activity added to your sequence. Save the shared plan when ready.');
 });
 window.addEventListener('coach:copy-plan',async event=>{const sourceId=event.detail?.sourceSessionId;if(saveBusy||loadingDesk||tab!=='plan'||planSession!==selected||!data?.sessions.some(item=>item.id===sourceId&&item.status!=='Cancelled')||sourceId===selected)return;if(planDirty()&&!confirm('Replace this draft preparation with the selected session plan? The reflection stays unchanged.'))return;stopDictation();const targetId=selected,controls=[...$('plan-form').querySelectorAll('input,textarea,select,button')];saveBusy=true;controls.forEach(control=>control.disabled=true);renderAttendanceNavigation();try{const response=await api('session',{sessionId:sourceId}),content=response.plan?.content||{};if(!planKeys.slice(0,5).some(key=>String(content[key]||'').trim())&&!content.activities?.length)return notice('No saved preparation plan for that session.',true);if(selected!==targetId)return;for(const key of planKeys.slice(0,5))$('plan-'+key).value=String(content[key]||'').slice(0,$('plan-'+key).maxLength);window.CoachPlanBlocks?.copy(content);syncDraftIndicators();notice('Preparation copied to this draft. Review it and save when ready.');}catch(error){notice(error.message,true);}finally{saveBusy=false;controls.forEach(control=>control.disabled=false);renderAttendanceNavigation();}});
 let ledgerRevision=0,ledgerTrail=[];
 function resetLedger(){
  ledgerRevision++;ledgerTrail=[];$('ledger-output').replaceChildren();$('ledger-filter').reset();
  $('ledger-kind').replaceChildren(new Option('Upcoming and review',''));$('nav-ledger').hidden=true;
 }
 function campTools(output,record,revision){
  if(profile?.role!=='owner')return;
  const el=(tag,text='')=>{const x=document.createElement(tag);x.textContent=text;return x;};
  const pane=el('details'),form=el('form'),status=el('p');
  pane.className='ledger-corrections';status.setAttribute('role','status');
  pane.append(el('summary','Camp bookings & payments'),form,status);output.append(pane);
  const current=()=>revision===ledgerRevision&&tab==='ledger'&&pane.isConnected;
  let loaded=false;
  pane.ontoggle=async()=>{
   if(!pane.open||loaded)return;
   loaded=true;status.textContent='Checking bookings and sessions…';
   let data;
   try{data=await api('v1/ledger/camp-change',{action:'options'});}
   catch{loaded=false;status.textContent='Could not load camp details. Close and reopen to retry.';return;}
   if(!current())return;
   const fields=el('div'),submit=el('button','Preview change');
   function add(key,label,type,required=true,parent=fields){
    const list=Array.isArray(type),x=el(list?'select':'input'),wrapper=el('label',label);
    x.name=key;x.required=required;
    if(list){
     if(key!=='action'&&key!=='sessions')x.append(new Option('Choose…',''));
     for(const r of type)x.append(new Option(r.label,r.id));
    }else{x.type=type;if(type==='number'){x.min='0';x.step='0.01';}}
    wrapper.append(x);parent.append(wrapper);return x;
   }
   const action=add('action','Action',[{id:'package',label:'Create or combine a camp package'},
    {id:'restore',label:'Restore paid camp drop-ins from a cancelled package'},
    {id:'shared',label:'Split one transfer between two camp families'},
    {id:'price',label:'Correct a package price'},{id:'deposit',label:'Match a deposited transfer'},
    {id:'date',label:'Confirm a missing bank deposit date'},{id:'move',label:'Move a verified allocation'}],true,form);
   submit.type='submit';form.append(fields,status,submit);
   if(['Bookings','Email Intake'].includes(record?.kind))action.value='deposit';
   if(record?.kind==='Payment Allocations')action.value='move';
   if(record?.kind==='Payments'&&data.undated.some(p=>p.id===record.source_id))action.value='date';
   let command,busy=false;
   const reset=()=>{command=null;submit.textContent='Preview change';status.textContent=action.value==='restore'?'Preview before saving. The listed visits will be marked present. No email will be sent.':'No email will be sent. Attendance marks stay unchanged.';};
   function render(){
    fields.replaceChildren();reset();
    const act=action.value;
    if(act==='date'){
     const payment=add('paymentId','Verified transfers missing a date',data.undated);
     if(record?.kind==='Payments')payment.value=record.source_id;
     add('depositDate','Deposit date shown by the bank','date');
     status.textContent=data.undated.length?'A fully allocated payment can qualify for a receipt draft. Nothing will be sent.':'No allocated transfers are awaiting a bank date.';
    }else if(act==='shared'||act==='restore'){
     const shared=act==='shared';
     add('bookingId',shared?'Paying family’s drop-in':'Cancelled camp package',shared?data.owing:data.cancelled);
     if(shared)add('secondId','Other family’s drop-in',data.owing);
     const entry=el('textarea'),label=el('label','Owner-confirmed deposits · session date, deposit date, CAD, Interac reference, Gmail message ID. '+(shared?'Enter one transfer covering both outstanding visits.':'Enter one line per attended visit. Only those dates will be marked present.'));
     entry.name='lines';entry.required=true;entry.rows=shared?2:5;entry.maxLength=1500;
     entry.placeholder='YYYY-MM-DD, YYYY-MM-DD, 60, reference, message ID';
     label.append(entry);fields.append(label);
    }else if(act==='package'){
     const p=add('playerId','Player',data.players);
     if(record?.kind==='Players')p.value=record.source_id;
     const sessions=add('sessions','Select all dates in one block',data.sessions);
     sessions.multiple=true;sessions.size=7;
    }else{
     if(act==='move'){
      const line=add('allocationId','Original allocation',data.allocations);
      if(record?.kind==='Payment Allocations')line.value=record.source_id;
     }
     const booking=add('bookingId',act==='move'?'Correct booking':'Booking',data.bookings);
     if(record?.kind==='Bookings')booking.value=record.source_id;
    }
    if(act==='package'||act==='price')add('feeCents',act==='package'?'Package fee in CAD (blank for pricing review)':'Correct fee in CAD','number',act==='price');
    if(act==='deposit'){
     const msg=add('messageId','Deposited Gmail message ID','text');
     if(record?.kind==='Email Intake')msg.value=record.label;
     add('reference','Interac reference','text');
     add('amountCents','Amount received in CAD','number').min='0.01';
     add('depositDate','Verified bank deposit date (blank if unknown)','date',false);
     add('sentId','Existing sent receipt Gmail ID (optional)','text',false);
    }
    add('reason','Reason for the change','text').maxLength=300;
   }
   action.onchange=render;form.oninput=reset;render();
   form.onsubmit=async event=>{
    event.preventDefault();if(busy||!current())return;
    const values=new FormData(form),input={id:command?.id||crypto.randomUUID()};
    for(const [key,value] of values){
     if(key==='sessions')input.sessions=values.getAll(key);
     else if(key.endsWith('Cents'))input[key]=value===''?null:Math.round(Number(value)*100);
     else if(value.trim())input[key]=value.trim();
    }
    if(command)input.preview=command.preview;
    busy=true;const controls=[...form.elements];controls.forEach(x=>x.disabled=true);
    try{
     const result=await api('v1/ledger/camp-change',input);
     if(!current())return;
     if(result.saved){
      homeUnpaidState='idle';resetBooks();resetFamilyRecords();rosterCheckedAt=0;
      notice('Camp change saved. Check the booking in Operations Ledger.');
      showLedger({view:'record',id:result.recordId});
     }else{
      command={id:input.id,preview:result.preview};
      status.textContent=result.summary;submit.textContent='Apply this change';
     }
    }catch(e){
     if(!current())return;
     if(e.status===409||e.status===400)reset();
     status.textContent=command?'Save not confirmed. Retry without changing the form to check the same change.':
      'Check capacity, active roster links, the original deposit and the agreed amount. '+(e.code||e.message);
    }finally{busy=false;controls.forEach(x=>x.disabled=false);}
   };
  };
 }
 function showLedger(query={view:'overview'},back=false){
  if(profile?.role!=='owner'||!data?.nativeLedgerAvailable||tab!=='ledger')return;
  const revision=++ledgerRevision,output=$('ledger-output');
  if(!back)ledgerTrail.push(query);
  publishCoachContext();
  function element(tag,text){const el=document.createElement(tag);el.textContent=text;return el;}
  function action(title,fn){const b=element('button',title);b.type='button';b.onclick=fn;return b;}
  const price=new Intl.NumberFormat('en-CA',{style:'currency',currency:'CAD'});
  const moneyRows=items=>items.map(row=>({...row,label:[row.label,row.cents==null?'Unknown':price.format(row.cents/100)].filter(Boolean).join(' · ')}));
  function group(title,items){
   const section=element('section','');section.className='ledger-group';section.append(element('h3',title));
   if(!items.length)section.append(element('p','No matching records.'));
   for(const row of items)section.append(action([row.label,row.reason||row.day,row.status].filter(Boolean).join(' · '),()=>showLedger({view:'record',id:row.id})));
   output.append(section);
  }
  output.replaceChildren(element('p','Loading ledger…'));
  output.setAttribute('aria-busy','true');
  api('v1/ledger/query',query).then(result=>{
   if(revision!==ledgerRevision||tab!=='ledger')return;
   output.replaceChildren();
   if(result.checkpointChecked)output.append(element('p','Ledger snapshot · '+new Date(result.checkpointChecked).toLocaleString()));
   if(ledgerTrail.length>1)output.append(action('Back',()=>{ledgerTrail.pop();showLedger(ledgerTrail.at(-1),true);}));
   else if(query.view==='record')output.append(action('Ledger overview',()=>showLedger()));
   if(result.live&&(result.tables||['Players','Bookings','Email Intake','Payment Allocations','Payments'].includes(result.record?.kind)))campTools(output,result.record,revision);
   if(result.tables){
    $('ledger-kind').replaceChildren(new Option('Upcoming and review',''),...result.tables.map(t=>new Option(t.kind,t.kind)));
    output.append(action(result.live||result.checkpointChecked?'Ledger Books':'Staging Books',()=>showLedger({view:'books'})));
    if(result.outstanding?.length)group('Outstanding sessions',moneyRows(result.outstanding.slice(0,5)));
    group('Upcoming sessions',result.sessions);group('Open follow-ups',result.attention);
    if(result.issues)output.append(action('Review '+result.issues+' import findings',()=>showLedger({view:'issues'})));
   }else if(result.owing){
    group('Outstanding sessions',moneyRows(result.owing));group('Payment receipts',moneyRows(result.receipts));
   }else if(result.record){
    output.append(element('h3',result.record.label),element('p',result.record.kind));
    const focusField=({Bookings:'Booking type','Recurring Enrollments':'Weekly attendance email preference'})[result.record.kind];
    if(focusField){
     const value=result.details.find(cell=>cell.field===focusField)?.value;
     output.append(element('strong',focusField+' · '+(value||'Not recorded')));
     if(!value)output.append(element('p',result.record.kind==='Bookings'?
      'Read only. Check the original agreement before requesting a booking correction. The rate is unchanged.':
      'Read only. Confirm the guardian’s check-in preference before requesting a change. Calendar invitations are separate.'));
    }
    for(const cell of result.details)if(cell.field!==focusField)output.append(element('p',cell.field+' · '+cell.value));
    for(const cell of result.money)output.append(element('p',cell.field+' · '+(cell.cents===null?'Unknown':new Intl.NumberFormat('en-CA',{style:'currency',currency:'CAD'}).format(cell.cents/100))));
    if(['Payments','Bookings'].includes(result.record.kind))appendRecordHistory(output,result.record.kind.toLowerCase(),result.record.id);
    if(result.live&&result.record.kind==='Payments'&&result.record.status==='Verified'&&
     result.details.some(c=>c.field==='Method'&&c.value==='E-transfer')&&
     result.details.some(c=>c.field==='Direction'&&c.value==='Incoming')){
     const form=element('form',''),label=element('label','Original Gmail message ID'),input=element('input','');
     input.type='text';input.required=true;input.pattern='[a-fA-F0-9]{16}';input.autocomplete='off';
     label.append(input);form.append(label);
     const submit=element('button','Link Gmail notice'),status=element('p','');
     status.setAttribute('role','status');form.append(submit,status);output.append(form);
     form.onsubmit=async event=>{
      event.preventDefault();submit.disabled=true;
      try{
       await api('owner-review-decision',{kind:'receipt-evidence',id:input.value.trim(),receiptId:result.record.source_id});
       if(revision===ledgerRevision)showLedger(query,true);
      }catch{status.textContent='Could not link the notice. Check the exact Gmail ID, bank reference and receipt.';}
      finally{submit.disabled=false;}
     };
    }
    group('Linked records',result.items);
    const heading=output.querySelector('h3');heading.tabIndex=-1;heading.focus();
   }else{
    group(query.kind||'Import findings',result.items);
    if(query.view==='list'&&result.items.length)output.append(action('Export this page',()=>{
     const blob=new Blob([JSON.stringify(result.items,null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),a=document.createElement('a');
     a.href=url;a.download='ledger-page.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    }));
   }
   if(result.next)output.append(element('p','Showing '+result.items.length+' records. More results are available.'));
   if(result.next)output.append(action('Next page',()=>showLedger({...query,after:result.next})));
  }).catch(error=>{
   if(revision!==ledgerRevision||tab!=='ledger')return;
   if(error.status===403){output.replaceChildren(element('p','Only the owner can view ledger records.'));return;}
   if(error.status===404){output.replaceChildren(element('p','This ledger record is unavailable.'));return;}
   output.replaceChildren(element('p','Records could not be checked. '+error.message),action('Try again',()=>showLedger(query,true)));
  }).finally(()=>{if(revision===ledgerRevision)output.removeAttribute('aria-busy');});
 }
 $('ledger-search').setAttribute('aria-describedby','ledger-search-help');
 $('ledger-kind').addEventListener('change',()=>{
  const kind=$('ledger-kind').value;
  $('ledger-search-help').textContent=!kind?'Choose a table to search.':
   ['Payments','Bookings'].includes(kind)?'Search by guardian, player, label, date (YYYY-MM-DD) or exact reference.':
   ['Families','Players'].includes(kind)?'Search by name or record label.':'Search by record label or indexed date (YYYY-MM-DD).';
 });
 $('ledger-filter').addEventListener('submit',event=>{
  event.preventDefault();ledgerTrail=[];
  const kind=$('ledger-kind').value,search=$('ledger-search').value.trim(),status=$('ledger-status').value.trim();
  if(!kind&&(search||status)){
   $('ledger-search-help').textContent='Choose a table first. Select Payments to find a receipt by guardian or player.';
   $('ledger-kind').focus();return;
  }
  showLedger(kind?{view:'list',kind,search,status}:{view:'overview'});
 });
 function clearPrivate(){clearReviewUI();window.CoachSessionCreator?.clear();resetLedger();$('books-export').hidden=true;$('books-export').open=false;$('books-export-form').reset();$('books-export-status').textContent='';for(const id of ['player-create','family-create'])$(id).querySelector('form')?.reset();sessionAssessmentCues=[];for(const panel of ['team','activity','legacy'])resetSettingsRead(panel);rosterCheck=null;rosterCheckedAt=0;visibleRosterId='';addPlayerSession='';addPlayerBusy=false;resetSessionPlayer();$('session-add-player').hidden=true;resetBooks();$('nav-books').hidden=true;$('home-unpaid').hidden=true;$('panel-books').hidden=true;clearAttention();$('nav-attention').hidden=true;$('panel-attention').hidden=true;$('nav-families').hidden=true;$('panel-families').hidden=true;mailChecked=false;$('gmail-sync-settings').hidden=true;$('gmail-sync-status').textContent='';$('gmail-sync-disconnect').hidden=true;resetFamilyRecords();window.CoachPlanBlocks?.clear();planSaveState='idle';rosterLoadFailed=false;window.dispatchEvent(new CustomEvent('coach:status',{detail:null}));hasOpenedGroup=false;stopDictation();for(const id of ['profile-avatar','profile-name','profile-email','profile-role','profile-scope','profile-signin','preferences-status','identity','role','session','note-player','note-title','plan-updated','roster','note-list','home-followups','user-list','assignments','legacy-list','activity-list','task-list','home-stats','home-priorities','note-results','task-summary','attendance-stats','attendance-days','attendance-slot','attendance-history','attendance-week-range','attendance-freshness','roster-search-count'])$(id).replaceChildren();for(const id of ['note-form','plan-form','task-form','user-form'])$(id).reset();data=null;selectorState=null;dateControls=null;groupSource=null;groupCache=[];fallbackRow=null;fallbackRows=EMPTY_ROWS;noteFolder='';workspaceView='plan';notes=[];tasks=[];users=[];editingNote=null;noteUncertain=false;editingUser=null;plan={version:0,content:{}};$('note-search').value='';$('note-category-filter').value='all';$('note-review-filter').checked=false;taskView='open';resetRosterFilters();$('roster-search-clear').hidden=true;clearPrintRoster();planSession=null;planLoad++;planPendingSession=null;resetTaskDraft();$('task-search').value='';$('task-scope').value='all';syncDraftIndicators();attendanceCommands.clear();clearPendingAttendance();attendanceErrors.clear();confirmedAttendance.clear();attendanceRevision=0;saveBusy=false;attendanceView='upcoming';attendancePastDay='all';$('attendance-past-day').value='all';$('settings-navigation').hidden=true;publishCoachContext();}
 const planKeys=['focus','warmup','technical','game','equipment','reflection'];
 const planActivityFingerprint=value=>JSON.stringify(value,(_,item)=>item&&typeof item==='object'&&!Array.isArray(item)?Object.fromEntries(Object.keys(item).sort().map(key=>[key,item[key]])):item);
 let planSaveState='idle',rosterLoadFailed=false;
 let rosterCheck=null,rosterCheckedAt=0,visibleRosterId='';
 function publishStatus(){window.dispatchEvent(new CustomEvent('coach:status',{detail:profile&&data?{observedAt:data.observedAt,pendingSync:data.pendingSync||0,pendingAttendance:data.pendingAttendanceSync||0,refreshing:loadingDesk||!!rosterCheck,refreshFailed:rosterLoadFailed,planSaveState,planUpdatedAt:plan.updated_at||null,planVersion:plan.version||0,planReady:planSession===selected,planDirty:planDirty(),planning:tab==='plan'&&workspaceView==='plan'}:null}));}
 let noteUncertain=false;
 function noteDirty(){return noteUncertain||!!$('note-body').value.trim()||!!window.CoachGoals?.isDirty('note');}
 function planDirty(){return planSession===selected&&(planKeys.some(key=>$('plan-'+key).value!==(plan.content[key]||''))||!!window.CoachPlanBlocks?.isDirty());}
 function syncDraftIndicators(){$('note-state').hidden=!noteDirty();$('plan-state').hidden=!planDirty();publishCoachContext();publishStatus();}
 function restorePlanDraft(){stopDictation();for(const key of planKeys)$('plan-'+key).value=plan.content[key]||'';window.CoachPlanBlocks?.load(plan.content,session());planSaveState='idle';syncDraftIndicators();}
 function resetRosterFilters(){$('roster-search').value='';$('roster-status-filter').value='all';$('attendance-summary').open=false;$('attendance-progress').textContent='';}
 function clearPrintRoster(){document.body.classList.remove('printing-roster');$('print-roster-sheet').replaceChildren();}
 function printRoster(){const current=session();if(!current||saveBusy||loadingDesk)return;const sheet=$('print-roster-sheet');sheet.replaceChildren();sheet.append(node('p',club.showClubBrand!==false&&club.name?club.name+' · Private roster':'Private roster','eyebrow'),node('h1',day(current.date)+' · '+current.date),node('p',current.time+' · '+current.location),node('p','Expected: '+current.expected+' · Reserved: '+current.capacityUsed+' / '+current.capacity+' · Roster read '+when(data.observedAt)));const table=node('table'),head=node('thead'),header=node('tr'),body=node('tbody');for(const label of ['Player','Session preparation','Coach-marked attendance'])header.append(node('th',label));head.append(header);for(const player of current.players){const row=node('tr');row.append(node('td',player.name),node('td',player.status||'Not yet asked'),node('td',player.actualAttendance||'Not marked'));body.append(row);}table.append(head,body);sheet.append(table,node('p','Parent replies help prepare the session. Physical attendance is recorded separately by the coach.','small'));if(!current.players.length)sheet.append(node('p','No named players are recorded for this session.'));document.body.classList.add('printing-roster');try{window.print();}catch{clearPrintRoster();notice('The print dialog could not open. Please try again in your browser.',true);}}
 function showLogin(){generation++;clearPrivate();profile=null;$('app').hidden=true;$('login').hidden=false;$('boot').hidden=true;const enroll=!!enrollment&&!googleEnabled;$('google-signin').hidden=!googleEnabled;$('signin-copy').hidden=googleEnabled;$('access-copy').hidden=googleEnabled;$('passkey-options').hidden=false;$('passkey-options').open=!googleEnabled;$('passkey-summary').hidden=!googleEnabled;$('passkey-security-copy').hidden=googleEnabled;$('signin-form').hidden=enroll;$('enroll-options').hidden=!enroll;$('signin-recovery').hidden=true;$('signin-title').textContent=enroll?'Set up your coach sign-in':'Sign in to your workspace';$('signin-copy').textContent=googleEnabled?'Use your approved Google account.':enroll?'Choose this device or your phone to save your passkey.':'Use your approved email and passkey.';if(googleFailure){googleFailure=false;notice('Google sign-in did not finish, or that account is not approved for Fieldesk. Try again with your approved Google account.',true);}}
 function showSignedInRecovery(){$('app').hidden=true;$('login').hidden=false;$('boot').hidden=true;$('google-signin').hidden=true;$('passkey-options').hidden=true;$('signin-form').hidden=true;$('enroll-options').hidden=true;$('signin-recovery').hidden=false;$('passkey-security-copy').hidden=true;$('signin-copy').hidden=false;$('signin-title').textContent='Your sign-in worked';$('signin-copy').textContent='You are signed in. The roster could not load yet. Retry below to open Fieldesk.';}
 let retryTimer,openingSignIn=false;
 function showUnavailable(error){
  clearTimeout(retryTimer);
  showSignedInRecovery();
  $('global-error').hidden=true;
  $('access-copy').hidden=true;
  $('signin-title').textContent='Fieldesk is temporarily unavailable';
  const wait=error.resetAt-Date.now();
  if(wait>0&&wait<=86460000){
   const at=new Intl.DateTimeFormat(undefined,{weekday:'short',hour:'numeric',minute:'2-digit',timeZoneName:'short'}).format(error.resetAt);
   $('signin-copy').textContent='The daily database limit resets '+at+'. Leave this page open and we’ll try again then.';
   retryTimer=setTimeout(()=>openWorkspace(),wait+3000);
  }else{
   $('signin-copy').textContent='We couldn’t reach Fieldesk to check your sign-in. Please try again shortly.';
  }
 }
 async function signInWithGoogle(automatic=false){
  const button=$('google-signin-button');button.disabled=true;$('global-error').hidden=true;
  try{
   if(!automatic){
    const b=await api('bootstrap');csrf=b.csrfToken;googleEnabled=!!b.googleEnabled;
    if(b.profile){profile=b.profile;button.disabled=false;return loadDesk();}
   }
   if(!googleEnabled)throw Error('Google sign-in is not available yet. Please try again shortly.');
   const returnFragment=window.CoachNavigation?.signInFragment()??window.CoachInitialRoute;
   const options=returnFragment?{returnFragment}:{};
   if(automatic)options.automatic=true;
   const result=await api('auth/google/start',options),url=new URL(result.url);
   if(url.origin!=='https://accounts.google.com'||url.pathname!=='/o/oauth2/v2/auth'||url.username||url.password||url.hash)throw Error('The sign-in destination could not be verified. Please try again.');
   if(automatic)location.replace(url.href);
   else location.assign(url.href);
  }catch(e){
   button.disabled=false;
   if(e.status>=500||e instanceof TypeError)return showUnavailable(e);
   if(automatic)return showLogin();
   notice(e.message||'Google sign-in could not start. Please try again.',true);
  }
 }
 function passkeyError(e,method){if(e.name==='NotAllowedError')return method==='phone'?'Your phone did not complete setup. Enable Bluetooth on your phone and computer, then try again in a normal Edge, Chrome or Safari browser. No USB security key is required.':'Your device did not complete sign-in. Try again with your device PIN, fingerprint or face, or choose Use my phone during setup. Open the page in a normal Edge, Chrome or Safari browser.';if(e.name==='NotSupportedError')return 'This browser or device cannot use that passkey option. Try Use my phone, or open the setup link in a normal Edge, Chrome or Safari browser. No USB security key is required.';if(e.name==='InvalidStateError')return 'A passkey may already be set up on this device. Choose Already set up? Sign in instead, or try your registered passkey.';return e.message;}
 async function authenticate(enroll,method='device'){$('global-error').hidden=true;const buttons=[$('enroll-button'),$('enroll-phone-button'),$('signin-button'),$('existing-signin-button')];buttons.forEach(b=>b.disabled=true);try{if(!window.PublicKeyCredential||!window.SimpleWebAuthnBrowser)throw Error('Passkeys need a supported browser. Open this setup link in a normal Edge, Chrome or Safari browser. You can use your device or phone; no USB security key is required.');const bootstrap=await api('bootstrap');csrf=bootstrap.csrfToken;let result;if(enroll){const challenge=await api('auth/register-options',{token:enrollment,method}),response=await SimpleWebAuthnBrowser.startRegistration({optionsJSON:challenge.options});result=await api('auth/register-finish',{challengeId:challenge.challengeId,response},false,opensOverview());enrollment=null;}else{const challenge=await api('auth/login-options',{email:$('signin-email').value.trim()}),response=await SimpleWebAuthnBrowser.startAuthentication({optionsJSON:challenge.options});result=await api('auth/login-finish',{challengeId:challenge.challengeId,response},false,opensOverview());}csrf=result.csrfToken;profile=result.profile;await loadDesk(false,null,result.balanceSnapshot,result.paymentRecordingAvailable);}catch(e){notice(passkeyError(e,enroll?method:null),true);}finally{buttons.forEach(b=>b.disabled=false);}}
 function stat(label,value){const e=node('div','','desk-stat');e.append(node('span',label),node('strong',value));return e;}
 function playerName(id){return data?.sessions.flatMap(s=>s.players).find(p=>p.playerId===id)?.name||'Session observation';}
 function sessionIncluded(row,showAll,date){return row.status!=='Cancelled'&&(showAll||row.date>=date&&(row.capacityUsed>0||profile?.role==='coach'));}
 function chosenSessions(){
  const showAll=$('show-all').checked,date=today();
  return (data?.sessions||[]).filter(row=>sessionIncluded(row,showAll,date));
 }
 const trainingDays=club.trainingDays.map(number=>({number,label:['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'][number]})),weekday=date=>new Date(date+'T12:00:00Z').getUTCDay(),addDate=(date,count)=>{const d=new Date(date+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+count);return d.toISOString().slice(0,10);},monthDay=date=>monthDayFormat.format(new Date(date+'T12:00:00Z'));
 function attendanceSessions(view=attendanceView,pastDay=attendancePastDay){
  const start=today(),end=addDate(start,6),past=view==='past';
  const rows=(data?.sessions||[]).filter(s=>{
   if(past?s.date>=start:s.date<start||s.date>end)return false;
   if(!/^\d{4}-\d{2}-\d{2}$/.test(s.date))return false;
   const dayNumber=weekday(s.date);
   return club.trainingDays.includes(dayNumber)&&(!past||pastDay==='all'||String(dayNumber)===pastDay);
  });
  return rows.sort((a,b)=>(past?b.date.localeCompare(a.date):a.date.localeCompare(b.date))||String(a.time||'').localeCompare(String(b.time||''))||a.id.localeCompare(b.id));
 }
 function attendanceDefault(rows,view=attendanceView){if(rows.some(s=>s.id===selected&&(view==='past'||s.status!=='Cancelled')))return selected;const active=rows.filter(s=>view==='past'||s.status!=='Cancelled');return (view==='past'?active[0]:active.find(s=>s.capacityUsed>0)||active[0])?.id||'';}
 function allowSessionChange(next){if(saveBusy||loadingDesk||tacticsBusy()||plannerBusy())return false;if(next!==selected)stopDictation();if(next!==selected&&(noteDirty()||planDirty()||tacticsDirty()||plannerDirty()||taskDirty())){if(!confirm('Change sessions and discard unsaved notes, plans, tactics or follow-ups?'))return false;resetNote();restorePlanDraft();discardTactics();discardPlanner();resetTaskDraft();}return true;}
 function chooseAttendanceSession(id){if(!attendanceSessions().some(s=>s.id===id)||!allowSessionChange(id))return renderAttendanceNavigation();if(id!==selected){resetNote();resetRosterFilters();}selected=id;render();}
 function setAttendanceView(view,pastDay=attendancePastDay){const rows=attendanceSessions(view,pastDay),next=attendanceDefault(rows,view);if(!allowSessionChange(next)){ $('attendance-past-day').value=attendancePastDay;return;}if(next!==selected){resetNote();resetRosterFilters();}attendanceView=view;attendancePastDay=pastDay;selected=next;render();}
 let selectorState=null;
 function renderSelector(){
  const sessionSelect=$('session'),playerSelect=$('note-player');
  if(!selectorState||selectorState.rows!==data.sessions||selectorState.selected!==selected||selectorState.folder!==noteFolder){
   const available=selectedGroup()?.sessions||[];
   sessionSelect.replaceChildren(...(available.length?available.map(row=>new Option(day(row.date)+' · '+row.time+' · '+row.location,row.id)):[new Option('No assigned sessions to show')]));
   const players=session()?.players||[],options=players.map(player=>new Option(player.name,player.playerId));
   if(noteFolder&&!players.some(player=>player.playerId===noteFolder))options.push(new Option(playerName(noteFolder),noteFolder));
   playerSelect.replaceChildren(new Option('Session observation',''),...options);
   selectorState={rows:data.sessions,selected,folder:noteFolder};
  }
  sessionSelect.value=selected;playerSelect.value=noteFolder;
  sessionSelect.disabled=saveBusy;$('show-all').disabled=saveBusy;
  if(selectorState.observedAt!==data.observedAt){
   $('freshness').textContent='Roster read '+when(data.observedAt);
   selectorState.observedAt=data.observedAt;
  }
 }
 let dateControls=null;
 function renderAttendanceDates(){
  const start=today(),locked=saveBusy||loadingDesk;
  renderRosterFreshness();
  if(dateControls&&dateControls.sessions===data.sessions&&dateControls.selected===selected&&dateControls.view===attendanceView&&
     dateControls.pastDay===attendancePastDay&&dateControls.start===start&&dateControls.locked===locked&&dateControls.role===profile.role)return;
  dateControls={sessions:data.sessions,selected,view:attendanceView,pastDay:attendancePastDay,start,locked,role:profile.role};
  const past=attendanceView==='past',end=addDate(start,6),chosen=session();
  const upcoming=attendanceSessions('upcoming'),rows=past?attendanceSessions('past'):upcoming;
  $('attendance-upcoming').setAttribute('aria-pressed',String(!past));
  $('attendance-past').setAttribute('aria-pressed',String(past));
  $('attendance-upcoming-wrap').hidden=past;
  $('attendance-history-wrap').hidden=!past;
  $('attendance-week-range').textContent=day(start)+' – '+day(end)+' · next 7 days';
  $('attendance-days').replaceChildren(...trainingDays.map(d=>{
   const date=addDate(start,(d.number-weekday(start)+7)%7),onDate=upcoming.filter(s=>s.date===date),active=onDate.filter(s=>s.status!=='Cancelled');
   const button=node('button','','attendance-day');
   button.type='button';button.dataset.weekday=String(d.number);button.dataset.date=date;button.disabled=locked||!active.length;
   button.setAttribute('aria-pressed',String(!past&&chosen?.date===date));
   let state;
   if(!onDate.length)state=profile?.role==='coach'?'No assigned session':'No session recorded';
   else if(!active.length)state='Cancelled';
   else{
    const expected=active.every(s=>Number.isInteger(s.expected)&&s.expected>=0)?active.reduce((n,s)=>n+s.expected,0):null;
    state=(active.length>1?active.length+' sessions · ':'')+(expected===null?'Check roster':expected+' expected');
   }
   button.append(node('strong',d.label),node('span',monthDay(date),'attendance-day-date'),node('span',state,'attendance-day-state'));
   if(active.length===1)button.append(node('span',active[0].time||'Time to confirm','attendance-day-time'));
   button.addEventListener('click',()=>{
    const target=active.find(s=>s.id===selected)||active.find(s=>s.capacityUsed>0)||active[0];
    if(target)chooseAttendanceSession(target.id);
   });
   return button;
  }));
  const slots=upcoming.filter(s=>s.date===chosen?.date);
  $('attendance-slot-wrap').hidden=past||slots.length<2;
  $('attendance-slot').replaceChildren(...slots.map(s=>{
   const option=new Option(s.time+' · '+s.location+(s.status==='Cancelled'?' · Cancelled':''),s.id);
   option.disabled=s.status==='Cancelled';return option;
  }));
  $('attendance-slot').value=selected;
  $('attendance-history').replaceChildren(...rows.map(s=>new Option(day(s.date)+' · '+s.time+' · '+s.location+(s.status==='Cancelled'?' · Cancelled':''),s.id)));
  if(!rows.length)$('attendance-history').append(new Option('No past sessions recorded',''));
  $('attendance-history').value=selected;$('attendance-past-day').value=attendancePastDay;
  for(const id of ['attendance-upcoming','attendance-past','attendance-slot','attendance-history','attendance-past-day']){
   $(id).disabled=locked||(id==='attendance-history'&&!rows.length);
  }
 }
 function renderAttendanceNavigation(showDates=false){
  if(!data)return;
  if(showDates||(tab==='plan'&&workspaceView==='attendance'))renderAttendanceDates();
  const locked=saveBusy||loadingDesk;
  document.querySelectorAll('#navigation button,#settings-navigation button,#open-profile,.note-actions button').forEach(button=>button.disabled=locked);
  for(const id of ['refresh','session','show-all','logout'])$(id).disabled=locked;
  $('print-roster').disabled=locked||!session();
  renderWorkspaceView();publishCoachContext();
 }
 function homeAction(title, detail, action, tone='') {
  const row=node('button','','priority-action '+tone),copy=node('span');row.type='button';row.disabled=saveBusy||loadingDesk;
  copy.append(node('strong',title),node('span',detail,'small'));row.append(copy,node('span','→','priority-arrow'));
  row.addEventListener('click',()=>{if(!saveBusy&&!loadingDesk)action();});return row;
 }
 function reviewDueNote(note){if(saveBusy||loadingDesk)return;if(!note||!openCoachingSession(note.session_id,'notes'))return;noteFolder=note.player_id||'';resetNote();renderSelector();$('note-review-filter').checked=true;$('note-category-filter').value='all';$('note-search').value='';renderNotes();publishCoachContext();
  const card=[...$('note-list').querySelectorAll('.note-card')].find(el=>el.dataset.noteId===note.id);
  if(card){card.tabIndex=-1;card.focus();}}
 function reviewSnoozed(issue){return !!issue.reviewKey&&data?.reviewSnoozes?.includes(issue.reviewKey);}
 async function snoozeReviews(keys,snoozed){
  if(!keys.length||profile.role!=='owner')return;
  const flow=generation,unique=[...new Set(keys)];
  $('roster-snooze-visible').disabled=true;
  try{
   for(let index=0;index<unique.length;index+=256){
    const result=await api('roster-review/snooze',{keys:unique.slice(index,index+256),snoozed});
    if(flow!==generation||profile?.role!=='owner')return;
    data.reviewSnoozes=result.reviewSnoozes;
   }
   $('roster-snooze-status').textContent=snoozed?'Snoozed until you restore these items.':'Restored to review.';
  }catch{if(flow===generation)notice('Could not update all review items. Refresh and try again.',true);}
  finally{if(flow===generation&&data){renderHome();renderRosterReviews();$('roster-snooze-visible').disabled=false;}}
 }
 const recordKey=id=>/^rec[A-Za-z0-9]{14}$/.test(id);
 function queueLink(label,href,key){
  const link=node('a',label,'button secondary queue-link');
  link.href=href;link.dataset.queueKey=key||href;
  link.addEventListener('click',event=>{
   if(event.button||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
   event.preventDefault();
   if(!window.CoachNavigation?.openReviewTarget(href,link.dataset.queueKey))notice('This record is unavailable. Check your access and try again.',true);
  });
  return link;
 }
 function focusQueueItem(){
  const key=history.state?.reviewFocus;
  if(!key||tab!=='attention')return;
  const target=[...$('panel-attention').querySelectorAll('[data-queue-key]')].find(el=>el.dataset.queueKey===key);
  if(!target&&((reportView==='roster'&&reviewFilter==='registrations')||attentionRunning))return;
  const state={...history.state};delete state.reviewFocus;history.replaceState(state,'',location.href);
  (target||$(reportView==='roster'?'roster-review-type':'report-search')).focus();
 }
 function rosterDetailsLink(action,s,key){
  const id=action?.id;
  if(action?.href&&!data.nativeLedgerLive){
   const link=node('a',action.label+(/airtable/i.test(action.label)?'':' · Airtable'),'button secondary');
   link.href=action.href;link.target='_blank';link.rel='noopener noreferrer';return link;
  }
  if(profile.familyAccess&&recordKey(id)&&action.table==='families'){
   const field=['email','phone','name'].includes(action.field)?'&field='+action.field:'';
   return queueLink(action.label,'#view=families&family='+id+field,key);
  }
  if(action?.table==='players'&&recordKey(id))return queueLink(action.label,'#view=profiles&player='+id,key);
  if(action?.table==='attendance'&&recordKey(action.attendanceId||id))
   return queueLink('Open attendance','#view=plan&session='+s.id+'&section=attendance&seat='+(action.attendanceId||id),key);
  if(action?.recordId&&/^[a-f0-9]{32}$/.test(action.recordId)){
   if(data.nativeLedgerLive&&profile.role==='owner')return queueLink(action.label,'#view=ledger&record='+action.recordId,key);
   return node('small','Ask the owner to review this record.');
  }
  const button=node('button','Review roster','secondary');button.type='button';
  button.onclick=()=>openCoachingSession(s.id,'attendance');
  return button;
 }
 function rosterReviews(includeSnoozed=false){
  const date=today(),sessions=new Set(data.sessions.map(s=>s.id)),attendance=new Map(),details=new Map();
  const cutoff=addDate(date,-28);
  const recent=data.sessions.filter(s=>s.status!=='Cancelled'&&s.date>=cutoff&&(s.date<date||s.date===date&&s.status==='Completed'))
   .sort((a,b)=>b.date.localeCompare(a.date));
  for(const session of recent){
   for(const player of session.players){
    if(player.actualAttendance&&player.actualAttendance!=='Not marked'||player.response==='no'||player.status==='Unavailable')continue;
    if(player.response!=='yes'&&!['Attending','Confirmed by registration','Booking confirmed'].includes(player.status)&&!['pass','camp'].includes(player.kind))continue;
    const key=player.playerId||player.attendanceId;
    if(key&&!attendance.has(key))attendance.set(key,{session,player});
   }
  }
  if(full())for(const group of allGroups())for(const session of group.sessions){
   if(session.status==='Cancelled')continue;
   for(const issue of session.issues||[]){
    const snoozed=reviewSnoozed(issue);
    if(snoozed&&!includeSnoozed)continue;
    const matches=session.players.filter(p=>issue.playerId?p.playerId===issue.playerId:p.name===issue.player);
    const players=matches.filter(p=>p.actualAttendance!=='Absent'&&(p.actualAttendance==='Present'||
     session.date>=date&&p.response!=='no'&&p.status!=='Unavailable'));
    if(matches.length&&!players.length||!matches.length&&session.date<date)continue;
    const action=profile.familyAccess&&/^https:\/\/airtable\.com\/app[A-Za-z0-9]{14}\/tbl[A-Za-z0-9]{14}\/rec[A-Za-z0-9]{14}$/.test(issue.action?.href)?issue.action:null;
    const destination=profile.familyAccess&&issue.action?.table&&recordKey(issue.action.id)?issue.action:data.nativeLedgerLive?null:action;
    const person=issue.playerId||(players.length===1?players[0].playerId:null);
    const sharedRoster=!matches.length&&['Names and contact details pending','Capacity needs review before any confirmation'].includes(issue.reason)&&session.programId;
    const target=destination?.table?destination.table+'|'+destination.id:issue.reason.startsWith('Parent email')&&action?action.href:person||sharedRoster||issue.reviewKey||action?.href||session.id;
    const key=JSON.stringify([issue.reason,target,snoozed]);
    if(!details.has(key))details.set(key,{reason:issue.reason,explanation:issue.explanation,names:new Set(),keys:new Set(),snoozed,session,action:destination});
    const entry=details.get(key);
    entry.names.add(sharedRoster?group.label:issue.player);if(issue.reviewKey)entry.keys.add(issue.reviewKey);
    if(session.date>=date&&(entry.session.date<date||session.date<entry.session.date)||session.date<date&&entry.session.date<session.date){
     entry.session=session;entry.action=destination;entry.explanation=issue.explanation;
    }
   }
  }
  return {
   attendance:[...attendance.values()],details:[...details.values()],
   due:notes.filter(n=>n.review_date&&n.review_date<=date&&sessions.has(n.session_id)).sort((a,b)=>a.review_date.localeCompare(b.review_date)),
  };
 }
 function openReview(filter){go('attention',false,null,{reportView:'roster',reviewFilter:filter});if(tab==='attention')$('roster-review-type').focus();}
 function updateHomeAttention(){
  $('home-attention').hidden=$('home-unpaid').hidden;
  $('home-reviews').hidden=!$('home-priorities').childElementCount&&$('home-report-shortcuts').hidden&&$('home-mail-summary').hidden&&$('home-registration-review').hidden;
 }
 function renderHomeStats(week,due){
  const panel=$('home-drilldown'),stats=$('home-stats'),groups=allGroups();
  const previous=document.activeElement?.dataset?.homeScope;
  const tile=(key,label,count)=>{
   const b=node('button','','desk-stat');b.type='button';b.dataset.homeScope=key;
   b.append(node('span',label),node('strong',count));
   b.setAttribute('aria-controls',key==='notes'?'report-roster-panel':'home-drilldown');
   if(key!=='notes')b.setAttribute('aria-expanded',String(homePanel===key));
   b.onclick=()=>{
    if(key==='notes'){openReview('observations');return;}
    homePanel=homePanel===key?'':key;renderHome();
    if(homePanel)$('home-drilldown-title').focus();
    else stats.querySelector('[data-home-scope="'+key+'"]').focus();
   };
   return b;
  };
  stats.replaceChildren(tile('week','Sessions · next 7 days',week.length),tile('groups','Training groups',groups.length),tile('notes','Notes to review',due.length));
  if(previous)stats.querySelector('[data-home-scope="'+previous+'"]')?.focus({preventScroll:true});
  panel.hidden=!homePanel;panel.replaceChildren();if(!homePanel)return;
  const isWeek=homePanel==='week',title=node('h2',isWeek?'Sessions · '+day(today())+' – '+day(addDate(today(),6)):'All training groups');
  title.id='home-drilldown-title';title.tabIndex=-1;
  const close=node('button','Close','secondary');close.type='button';close.onclick=()=>stats.querySelector('[data-home-scope="'+homePanel+'"]').click();
  const heading=node('div','','scope-heading');heading.append(title,close);
  panel.append(heading,node('p',isWeek?
   (profile.role==='coach'?'Assigned dates':'All accessible dates')+' · Includes camps and private lessons. Cancelled dates are excluded.':
   'Includes past groups. Open a date to see the roster.','small'));
  const section=node('div','','scope-list'),prior=node('div','','scope-list');
  function item(s,label,history=false){
   const button=node('button','','secondary');button.type='button';button.dataset.session=s.id;
   const stamp=s.date===today()?'Today':day(s.date);
   button.append(node('strong',label||s.label||s.location||'Session'),node('span',[stamp,s.time,s.location,s.status].filter(Boolean).join(' · '),'small'));
   button.onclick=()=>{if(openCoachingSession(s.id,'attendance'))$('page-title').focus();};
   (history?prior:section).append(button);
  }
  if(isWeek)for(const s of week)item(s,s.label||window.CoachGroups?.label(s));
  else for(const group of groups){
   const next=window.CoachPlanner?.nextSession(group.sessions);
   item(next||group.sessions.at(-1),group.label,!next);
  }
  panel.append(section);
  if(prior.children.length)panel.append(node('h3','Past groups'),prior);
  if(!section.children.length&&!prior.children.length)panel.append(empty(isWeek?'No sessions in this week.':'No training groups available.'));
 }
 function renderHome(){
  if(!data)return;const s=session(),date=today(),end=addDate(date,6),{attendance,due,details}=rosterReviews();
  // A weekly date is independent of the recurring training-day shortcuts.
  const rows=data.sessions.filter(r=>r.date>=date&&r.date<=end&&/^\d{4}-\d{2}-\d{2}$/.test(r.date)&&!/^cancelled$/i.test(r.status));
  const week=window.CoachPlanner?.sortSessions?.(rows)||rows.sort((a,b)=>a.date.localeCompare(b.date));
  renderHomeStats(week,due);
  $('next-title').textContent=s?day(s.date):'Your next coaching session';
  $('next-details').textContent=s?s.time+' · '+s.location:'Choose a session or ask the owner to assign your coaching dates.';
  $('next-expected').textContent=s?'Prepare for up to '+s.expected+' players · '+s.capacityUsed+' / '+s.capacity+' reserved places.':'Your assigned sessions will appear here.';
  $('go-attendance').disabled=!s||saveBusy||loadingDesk||s.status==='Cancelled'||!trainingDays.some(d=>d.number===weekday(s.date))||s.date>end;
  $('go-plan').disabled=!s||saveBusy||loadingDesk||s.status==='Cancelled';
  const priorities=$('home-priorities');priorities.replaceChildren();
  if(attendance.length)priorities.append(homeAction('Finish attendance',attendance.length+' expected player'+(attendance.length===1?'':'s')+' to mark',()=>openReview('attendance'),'priority-amber'));
  if(due.length)priorities.append(homeAction('Review coaching observations',due.length+' note'+(due.length===1?'':'s')+' due',()=>openReview('observations')));
  if(details.length)priorities.append(homeAction('Review roster details',details.length+' to review · '+details[0].reason,()=>openReview('details')));
  $('home-followups').replaceChildren();
  updateHomeAttention();

 }
 function renderAttendance(){
  renderAttendanceNavigation(true);
  const s=session(),query=$('roster-search').value.trim().toLocaleLowerCase(),players=s?.players||[],statusFilter=$('roster-status-filter').value,filtered=!!query||statusFilter!=='all',visible=players.filter(p=>(!query||String(p.name||'').toLocaleLowerCase().includes(query))&&(statusFilter==='all'||(p.actualAttendance||'Not marked')===statusFilter||attendancePending.has(s.id+'|'+p.attendanceId)||attendanceErrors.has(s.id+'|'+p.attendanceId)));
  $('roster-search').disabled=saveBusy||loadingDesk||!players.length;
  $('roster-status-filter').disabled=saveBusy||loadingDesk||!players.length;
  $('roster-search-clear').hidden=!query;
  $('roster-search-clear').disabled=saveBusy;
  $('roster-search-count').textContent=filtered?visible.length+' of '+players.length+' players shown':players.length+' '+(players.length===1?'player':'players');
  const present=players.filter(p=>p.actualAttendance==='Present').length,absent=players.filter(p=>p.actualAttendance==='Absent').length;
  $('attendance-summary').hidden=!s;
  $('attendance-progress').textContent=players.length?(present+absent)+' of '+players.length+' marked':'No named players';
  $('attendance-stats').replaceChildren(stat('Expected roster',s?.expected||0),stat('Parent replied Yes',s?.counts.yes||0),stat('Registered pass / camp',s?.counts.confirmed||0),stat('Marked present',present),stat('Marked absent',absent));
  $('roster-title').textContent=s?day(s.date)+' roster':attendanceView==='past'?'No past session selected':'No upcoming session recorded';
  const markingHelp=s?.status==='Cancelled'?'This session was cancelled. Its attendance record is read-only.':s&&s.date>today()?'Attendance marking opens on the session day.':'';
  $('marking-help').textContent=markingHelp;$('marking-help').hidden=!markingHelp;
  renderRosterPlayers(s,players,new Set(visible),query);
  if(filtered&&!visible.length)$('roster').append(empty('No players match these filters. Clear the search or choose All players to see the full roster.'));
  else if(!s?.players.length)$('roster').append(empty(!s?(attendanceView==='past'?'Choose a previous session above to review its attendance.':'The next seven days only appear here. Previous sessions are in Past attendance.'):s.capacityUsed?'Expected players still need individual roster records.':'No named players recorded for this session.'));
 }
 const rosterPaint=new WeakMap();
 function renderRosterPlayers(session,players,visible,query){
  const roster=$('roster'),sessionId=session?.id||'';
  const locked=saveBusy||loadingDesk||data?.attendanceWritesEnabled===false||session?.status==='Cancelled';
  const future=data?.independentAcademy?session?.attendanceOpen!==true:!!session&&session.date>today();
  roster.querySelector(':scope > .empty-state')?.remove();
  if(roster.dataset.session!==sessionId){roster.replaceChildren();roster.dataset.session=sessionId;}
  const previous=new Map(Array.from(roster.children,slot=>[slot.dataset.seat+'|'+slot.dataset.player,slot]));
  const slots=players.map(p=>{
   const key=(p.attendanceId||'')+'|'+(p.playerId||''),slot=previous.get(key)||node('div','','roster-slot');
   previous.delete(key);slot.dataset.seat=p.attendanceId||'';slot.dataset.player=p.playerId||'';
   return slot;
  });
  for(const removed of previous.values())removed.remove();
  for(const [i,slot] of slots.entries()){
   const next=roster.children[i]||null;
   if(next!==slot){
    if(slot.parentNode===roster&&roster.moveBefore)roster.moveBefore(slot,next);
    else roster.insertBefore(slot,next);
   }
  }
  players.forEach((p,i)=>{
   const slot=roster.children[i],oldRow=slot.querySelector('.roster-row'),card=slot.querySelector('.visit-payment');
   if(card&&(p.actualAttendance!=='Present'||session.status==='Cancelled'||!canViewBooks()))card.remove();
   slot.hidden=!!query&&!String(p.name||'').toLocaleLowerCase().includes(query);
   if(!visible.has(p)){oldRow?.remove();return;}
   const rowKey=sessionId+'|'+p.attendanceId,save=attendancePending.get(rowKey),pending=!!save&&save.command.playerId===p.playerId;
   // New roster snapshots replace player objects. Local marks update attendance on the current object.
   const previousPaint=oldRow&&rosterPaint.get(oldRow),error=attendanceErrors.get(rowKey),checkFailed=pending&&!!save.checkFailed;
   if(previousPaint&&previousPaint.player===p&&previousPaint.session===session&&previousPaint.status===p.actualAttendance&&
      previousPaint.locked===locked&&previousPaint.future===future&&previousPaint.save===save&&
      previousPaint.checkFailed===checkFailed&&previousPaint.error===error)return;
   const row=node('div','','roster-row'),info=node('div'),controls=node('div','','attendance-controls');
   rosterPaint.set(row,{player:p,session,status:p.actualAttendance,locked,future,save,checkFailed,error});
   controls.setAttribute('role','group');controls.setAttribute('aria-label','Attendance for '+p.name);
   const badgeClass={Present:'status-present',Absent:'status-absent','Not marked':'status-unmarked'}[p.actualAttendance]||'status-unmarked';
   info.append(node('strong',p.name),node('span',(p.actualAttendance||'Not marked')+(pending?' · Saving…':''),'attendance-status '+badgeClass),
    node('p',(p.age?'Age '+p.age+' · ':'')+(({dropin:'Weekly drop-in',pass:'Four-session pass',camp:'Camp',private:'Private lesson'})[p.kind]||'Booking type to review')+' · '+p.status));
   for(const status of ['Present','Absent','Not marked']){
    const current=p.actualAttendance===status,b=node('button',status,current?'current'+(status==='Absent'?' absent':status==='Not marked'?' unmarked':''):'');
    b.type='button';b.disabled=locked||pending||status!=='Not marked'&&future;
    b.setAttribute('aria-pressed',String(current));
    b.onclick=async()=>{
     if(b.disabled||loadingDesk)return;
     const result=current&&status==='Present'?{status:'Present'}:await markAttendance(p,status,session);
     const currentSession=data?.sessions.find(row=>row.id===sessionId),currentPlayer=currentSession?.players.find(row=>row.attendanceId===p.attendanceId&&row.playerId===p.playerId);
     if(status!=='Present'||result?.status!=='Present'||!canViewBooks()||selected!==sessionId||
        !slot.isConnected||$('panel-attendance').hidden||currentPlayer?.actualAttendance!=='Present'||currentSession.status==='Cancelled')return;
     const open=slot.querySelector('.visit-payment');
     if(open){open.scrollIntoView({block:'nearest'});return;}
     reviewVisitPayment(slot,currentPlayer,currentSession);
    };
    controls.append(b);
   }
   row.dataset.attendanceId=p.attendanceId;row.setAttribute('aria-busy',String(pending));
   if(checkFailed){
    const retry=node('button','Check again','secondary');retry.type='button';
    retry.disabled=locked;
    retry.onclick=()=>{clearTimeout(save.timer);save.timer=null;scheduleAttendanceCheck(save,0);};
    info.append(node('p','Waiting for the ledger to confirm.','small'));controls.append(retry);
   }
   if(error)info.append(node('p',error,'attendance-save-error'));
   row.append(info,controls);
   if(oldRow)oldRow.replaceWith(row);else slot.prepend(row);
  });
 }
 let addPlayerSession='',addPlayerLoaded=false,addPlayerLoading=false,addPlayerRequest=0,addPlayerCommand=null,addPlayerBusy=false;
 function resetSessionPlayer(){
  addPlayerRequest++;addPlayerLoaded=false;addPlayerLoading=false;addPlayerCommand=null;
  $('session-add-player').open=false;$('session-add-player-form').reset();
  $('session-add-player-choice').replaceChildren(new Option('Select player',''));
  $('session-add-player-family').replaceChildren(new Option('No family linked yet',''));
  delete $('session-add-player').dataset.defaultRate;delete $('session-add-player').dataset.recurring;
  $('session-add-player-name-label').hidden=true;$('session-add-player-family-label').hidden=true;
  $('session-add-player-name').required=false;$('session-add-player-status').textContent='';
  $('session-add-player-retry').hidden=true;
  $('session-add-player-submit').textContent='Add player';
 }
 function syncSessionPlayerControl(active){
  const available=active&&profile?.role==='owner'&&data?.rosterEditingAvailable===true&&session()?.status!=='Cancelled';
  const current=available?session()?.id||'':'';
  if(current!==addPlayerSession){resetSessionPlayer();addPlayerSession=current;}
  $('session-add-player').hidden=!current;
 }
 function setSessionPlayerFields(disabled){
  for(const field of $('session-add-player-form').elements)field.disabled=disabled;
  if(!disabled&&!$('session-add-player').dataset.recurring)$('session-add-player-mode').querySelector('[value="permanent"]').disabled=true;
 }
 function showNewPlayerFields(){
  const isNew=$('session-add-player-choice').value==='new';
  $('session-add-player-name-label').hidden=!isNew;$('session-add-player-family-label').hidden=!isNew;
  $('session-add-player-name').required=isNew;
  const selectedOption=$('session-add-player-choice').selectedOptions[0];
  const rate=$('session-add-player-rate');
  rate.value=selectedOption?.dataset.rate??$('session-add-player').dataset.defaultRate??'';
 }
 async function loadSessionPlayers(){
  if(!addPlayerSession||addPlayerLoaded||addPlayerLoading||addPlayerBusy)return;
  addPlayerLoading=true;
  const ticket=++addPlayerRequest,flow=generation,id=addPlayerSession;
  const choice=$('session-add-player-choice'),family=$('session-add-player-family'),previousChoice=choice.value,previousFamily=family.value;
  setSessionPlayerFields(true);$('session-add-player-retry').hidden=true;$('session-add-player-status').textContent='Loading players…';
  try{
   const result=await api('session-roster/options',{sessionId:id});
   if(ticket!==addPlayerRequest||flow!==generation||id!==addPlayerSession)return;
   const families=new Map(result.families.map(item=>[item.id,item.name]));
   choice.replaceChildren(new Option('Select player',''),...result.players.map(item=>{
    const option=new Option(item.name+(item.familyId&&families.has(item.familyId)?' · '+families.get(item.familyId):''),item.id);
    if(Number.isFinite(item.agreedRate))option.dataset.rate=item.agreedRate.toFixed(2);
    return option;
   }),new Option('Add a new player','new'));
   family.replaceChildren(new Option('No family linked yet',''),...result.families.map(item=>new Option(item.name,item.id)));
   if(previousChoice && Array.from(choice.options).some(option=>option.value===previousChoice))choice.value=previousChoice;
   if(previousFamily && families.has(previousFamily))family.value=previousFamily;
   $('session-add-player').dataset.recurring=result.recurring?'yes':'';
   if(!result.recurring)$('session-add-player-mode').querySelector('[value="dropin"]').checked=true;
   $('session-add-player').dataset.defaultRate=Number.isFinite(result.rate)?result.rate.toFixed(2):'';
   $('session-add-player-rate').readOnly=result.rateLocked===true;
   $('session-add-player-status').textContent=previousChoice?'The session rate changed. Review the rate and tap Add player again.':
    result.recurring?'':'Permanent enrollment is available for repeating weekly sessions.';
   addPlayerLoaded=true;setSessionPlayerFields(false);showNewPlayerFields();
  }catch(error){
   if(ticket===addPlayerRequest&&flow===generation){
    $('session-add-player-status').textContent=error.message;
    $('session-add-player-retry').hidden=false;$('session-add-player-retry').disabled=false;
   }
  }finally{if(ticket===addPlayerRequest)addPlayerLoading=false;}
 }
 $('session-add-player').addEventListener('toggle',()=>{if($('session-add-player').open)loadSessionPlayers();});
 $('session-add-player-retry').addEventListener('click',loadSessionPlayers);
 $('session-add-player-choice').addEventListener('change',showNewPlayerFields);
 $('session-add-player-form').addEventListener('submit',async event=>{
  event.preventDefault();
  if(addPlayerBusy||!addPlayerLoaded||!addPlayerSession||!session()||saveBusy||loadingDesk)return;
  const form=$('session-add-player-form'),choice=$('session-add-player-choice').value;
  if(!form.reportValidity())return;
  if(!addPlayerCommand){
   const rate=$('session-add-player-rate').valueAsNumber;
   addPlayerCommand={id:crypto.randomUUID(),sessionId:addPlayerSession,mode:$('session-add-player-mode').querySelector('input:checked').value,
    rateCents:Math.round(rate*100),...(choice==='new'?{newName:$('session-add-player-name').value.trim(),...($('session-add-player-family').value?{familyId:$('session-add-player-family').value}:{})}:{playerId:choice})};
  }
  const playerName=choice==='new'?$('session-add-player-name').value.trim():$('session-add-player-choice').selectedOptions[0]?.textContent||'';
  const flow=generation,id=addPlayerSession,button=$('session-add-player-submit');
  addPlayerBusy=true;saveBusy=true;setSessionPlayerFields(true);button.disabled=true;
  $('session-add-player-status').textContent='Adding player…';
  try{
   const result=await api('session-roster/add',addPlayerCommand);
   if(flow!==generation||id!==addPlayerSession)return;
   addPlayerCommand=null;
   let message=result.recurring?'Permanent enrollment saved. Added to '+result.added+' '+(result.added===1?'session':'sessions')+'.':
    result.added?'Player added to this session.':'The player is already on this session.';
   if(result.reviewDates?.length)message+=' Review these dates: '+result.reviewDates.map(day).join(', ')+'.';
   if(result.historicalReview)message+=' The historical session needs a billing review.';
   try{
    const attendanceRead=beginAttendanceRead();
    rosterCheck=null;
    const fresh=await api('refresh',{},true);
    if(flow!==generation||id!==addPlayerSession)return;
    data.sessions=mergeAttendanceRead(fresh,attendanceRead).sessions;data.observedAt=fresh.observedAt;
    rosterCheckedAt=Date.now();
   }catch{message+=' Refresh the roster to see the latest changes.';}
   if(choice==='new'&&result.playerId&&!Array.from($('session-add-player-choice').options).some(option=>option.value===result.playerId)){
    $('session-add-player-choice').add(new Option(playerName,result.playerId));
   }
   if(Number.isFinite(result.sessionRate)){
    $('session-add-player').dataset.defaultRate=result.sessionRate.toFixed(2);
    $('session-add-player-rate').readOnly=true;
   }
   form.reset();showNewPlayerFields();button.textContent='Add player';
   $('session-add-player-status').textContent=message;
  }catch(error){
   if(flow!==generation||id!==addPlayerSession)return;
   const retry=!error.code||error.code==='ROSTER_UNAVAILABLE';
   if(error.code==='ROSTER_RATE_CHANGED')addPlayerLoaded=false;
   if(!retry)addPlayerCommand=null;
   $('session-add-player-status').textContent=error.message+(retry?' Tap Retry to finish adding this player.':'');
   button.textContent=retry?'Retry':'Add player';
  }finally{
   if(flow===generation&&id===addPlayerSession){
    addPlayerBusy=false;saveBusy=false;
    setSessionPlayerFields(!!addPlayerCommand);button.disabled=false;
    renderAttendance();renderSelector();publishCoachContext();
    if(!addPlayerLoaded&&!addPlayerCommand)loadSessionPlayers();
   }
  }
 });
 let attendanceRevision=0;
 const confirmedAttendance=new Map();
 function beginAttendanceRead(){return attendanceRevision;}
 const attendanceHintKey='coach-attendance-receipts-v1',attendanceHintChecks=new Map();
 function attendanceHints(){
  try{
   const rows=JSON.parse(sessionStorage.getItem(attendanceHintKey)||'[]');
   return Array.isArray(rows)?rows.filter(row=>Array.isArray(row)&&typeof row[0]==='string'&&/^[A-Za-z0-9_-]{16,100}$/.test(row[0])&&row[1]>Date.now()):[];
  }catch{return [];}
 }
 function attendanceHint(id,remember){
  try{
   const rows=attendanceHints().filter(([commandId])=>commandId!==id);
   if(remember)rows.push([id,Date.now()+12*60*60*1000]);
   if(rows.length)sessionStorage.setItem(attendanceHintKey,JSON.stringify(rows));
   else sessionStorage.removeItem(attendanceHintKey);
  }catch{}
  if(!remember){clearTimeout(attendanceHintChecks.get(id)?.timer);attendanceHintChecks.delete(id);}
 }
 function clearPendingAttendance(){
  try{sessionStorage.removeItem(attendanceHintKey);}catch{}
  for(const check of attendanceHintChecks.values())clearTimeout(check.timer);
  attendanceHintChecks.clear();
  for(const pending of attendancePending.values()){clearTimeout(pending.timer);pending.resolve?.();}
  attendancePending.clear();
 }
 const attendanceStatus=value=>['Present','Absent','Not marked'].includes(value);
 const attendanceKey=command=>command.sessionId+'|'+command.attendanceId;
 function trackAttendance(command,serverStatus){
  clearTimeout(attendanceHintChecks.get(command.commandId)?.timer);attendanceHintChecks.delete(command.commandId);
  const pending={command,serverStatus,delay:1000,sending:false,checking:false,timer:null};
  attendancePending.set(attendanceKey(command),pending);attendanceCommands.set(attendanceKey(command),command);
  return pending;
 }
 function rosterPlayer(desk,command){
  return desk?.sessions.find(s=>s.id===command.sessionId)?.players.find(p=>p.playerId===command.playerId&&p.attendanceId===command.attendanceId);
 }
 function isTracked(pending){return attendancePending.get(attendanceKey(pending.command))===pending;}
 function paintAttendanceSave(){
  if(!data)return;
  if(tab==='plan'&&workspaceView==='attendance')renderAttendance();
  if(tab==='home')renderHome();
  if(tab==='attention'&&reportView==='roster')renderRosterReviews();
 }
 function scheduleAttendanceCheck(pending,delay){
  if(pending.command.camp)return;
  if(!isTracked(pending)||pending.checking||pending.timer!==null)return;
  pending.timer=setTimeout(()=>{
   pending.timer=null;
   checkAttendanceSave(pending);
  },delay);
 }
 function finishAttendanceSave(pending,status,error=null,allowRetry=false){
  if(!isTracked(pending))return;
  const command=pending.command,key=attendanceKey(command);
  clearTimeout(pending.timer);attendancePending.delete(key);attendanceHint(command.commandId,false);
  const currentPlayer=rosterPlayer(data,command);
  if(currentPlayer)currentPlayer.actualAttendance=attendanceStatus(status)?status:pending.serverStatus;
  if(!allowRetry)confirmedAttendance.set(key,{commandId:command.commandId,playerId:command.playerId,status:attendanceStatus(status)?status:null,revision:++attendanceRevision,version:currentPlayer?.attendanceVersion});
  if(!allowRetry)attendanceCommands.delete(key);
  if(error){
   attendanceErrors.set(key,error);notice(error,true);
  }else{
   attendanceErrors.delete(key);
   if(data){delete data.unpaid;delete data.openingBalanceRead;}
   homeUnpaidState='idle';
   if(currentPlayer&&!attendanceErrors.size&&selected===command.sessionId&&tab==='plan'){
    notice(command.status===status?currentPlayer.name+' marked '+status.toLowerCase()+'.':currentPlayer.name+'’s attendance changed after your earlier action. Current status: '+status.toLowerCase()+'.');
   }
  }
  paintAttendanceSave();
  pending.resolve?.(error?undefined:{saved:true,status});
 }
 function completedAttendanceReceipt(pending,result){
  if(result.state==='confirmed'&&attendanceStatus(result.status))finishAttendanceSave(pending,result.status);
  else if(result.state==='failed')finishAttendanceSave(pending,result.currentStatus,result.message||'Couldn’t save attendance. Review this player’s mark.');
  else return false;
  return true;
 }
 async function sendAttendanceSave(pending){
  if(!isTracked(pending)||pending.sending)return;
  pending.sending=true;
  try{
   const result=await api('attendance',pending.command);
   if(!isTracked(pending))return;
   if(!result.saved||!attendanceStatus(result.status))throw Error('Save not confirmed.');
   finishAttendanceSave(pending,result.status);
   return result;
  }catch(error){
   if(!isTracked(pending))return;
   if(error.status<500&&error.status!==429||error.code==='ATTENDANCE_WRITES_DISABLED'){
    finishAttendanceSave(pending,error.currentStatus,error.message);
   }
   // A lost response can still mean the original mark reached Airtable.
  }finally{
   pending.sending=false;
   scheduleAttendanceCheck(pending,0);
  }
 }
 async function checkAttendanceSave(pending){
  if(!isTracked(pending)||pending.checking)return;
  pending.checking=true;
  try{
   const result=await api('attendance/status',{commandId:pending.command.commandId});
   if(!isTracked(pending))return;
   if(completedAttendanceReceipt(pending,result))return;
   if(pending.checkFailed){pending.checkFailed=false;paintAttendanceSave();}
   if(result.state==='pending'&&result.retry===true){
    // Only a known, interrupted command can resume automatically.
    await sendAttendanceSave(pending);
   }
  }catch(error){
   if(!isTracked(pending))return;
   if(error.status===404&&!pending.sending){
    finishAttendanceSave(pending,null,'Save not confirmed. Tap a status to retry.',true);
   }else if(error.status===403){
    finishAttendanceSave(pending,null,'Your access to this attendance record changed. Refresh the roster.');
    checkRosterInBackground(true);
   }else if(!pending.checkFailed&&error.status!==404){
    pending.checkFailed=true;paintAttendanceSave();
   }
  }finally{
   pending.checking=false;
   scheduleAttendanceCheck(pending,Math.max(pending.delay,attendancePending.size*1000));
   pending.delay=Math.min(pending.delay*2,15000);
  }
 }
 function resumeAttendanceChecks(){
  for(const pending of attendancePending.values()){
   clearTimeout(pending.timer);pending.timer=null;
   scheduleAttendanceCheck(pending,0);
  }
 }
 window.addEventListener('online',resumeAttendanceChecks);
 window.addEventListener('pageshow',event=>{if(event.persisted)resumeAttendanceChecks();});
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)resumeAttendanceChecks();});
 // Only an opaque receipt id survives reload in this tab. The server supplies the
 // mark and its exact roster row after checking the signed-in coach's permissions.
 function recoverAttendanceHints(){
  const tracked=new Set(Array.from(attendancePending.values(),p=>p.command.commandId));
  for(const [id] of attendanceHints()){
   if(tracked.has(id)||attendanceHintChecks.has(id))continue;
   const check={started:Date.now(),revision:beginAttendanceRead(),delay:1000,timer:null};
   attendanceHintChecks.set(id,check);
   async function read(){
    try{
     const result=await api('attendance/status',{commandId:id});
     if(attendanceHintChecks.get(id)!==check)return;
     const command=result.command;
     if(command?.commandId!==id||!attendanceStatus(command.status)||!attendanceStatus(command.expectedStatus)){attendanceHint(id,false);return;}
     const player=rosterPlayer(data,command);
     const key=attendanceKey(command),recent=confirmedAttendance.get(key);
     if(!player||attendancePending.has(key)||recent&&recent.revision>check.revision){attendanceHint(id,false);return;}
     const pending=trackAttendance(command,player.actualAttendance);
     if(!completedAttendanceReceipt(pending,result)){
      player.actualAttendance=command.status;
      paintAttendanceSave();scheduleAttendanceCheck(pending,0);
     }
    }catch(error){
     if(attendanceHintChecks.get(id)!==check)return;
     if(error.status===403||error.status===404&&Date.now()-check.started>=60000){attendanceHint(id,false);return;}
    }finally{
     if(attendanceHintChecks.get(id)===check){
      check.timer=setTimeout(read,check.delay);check.delay=Math.min(check.delay*2,15000);
     }
    }
   }
   check.timer=setTimeout(read,0);
  }
 }
 function mergeAttendanceRead(desk,readRevision){
  if(!attendancePending.size&&!confirmedAttendance.size&&!desk.pendingAttendance?.length){recoverAttendanceHints();return desk;}
  const saved=new Map((desk.pendingAttendance||[]).map(command=>[attendanceKey(command),command]));
  for(const session of desk.sessions)for(const player of session.players){
   const key=session.id+'|'+player.attendanceId,confirmed=confirmedAttendance.get(key),command=saved.get(key);
   const newer=confirmed&&confirmed.playerId===player.playerId&&confirmed.revision>readRevision;
   if(newer&&confirmed.status && (!desk.independentAcademy || confirmed.version>=player.attendanceVersion)){
    player.actualAttendance=confirmed.status;
    if(desk.independentAcademy)player.attendanceVersion=confirmed.version;
   }
   let pending=attendancePending.get(key);
   if(!pending&&command&&command.playerId===player.playerId&&attendanceStatus(command.status)&&
      !newer&&confirmed?.commandId!==command.commandId){
    pending=trackAttendance(command,player.actualAttendance);
    attendanceErrors.delete(key);
    scheduleAttendanceCheck(pending,0);
   }
   if(pending&&pending.command.playerId===player.playerId){
    pending.serverStatus=player.actualAttendance;
    player.actualAttendance=pending.command.status;
   }
  }
  recoverAttendanceHints();
  return desk;
 }
 async function markAttendance(p,status,target=session()){
  if(!target||target.status==='Cancelled'||data?.attendanceWritesEnabled===false)return;
  const rowKey=target.id+'|'+p.attendanceId;
  if(saveBusy||attendancePending.has(rowKey)||loadingDesk||p.actualAttendance===status)return;
  const previousStatus=p.actualAttendance||'Not marked';
  let command=attendanceCommands.get(rowKey);
  if(data?.independentAcademy){
   if(!target.attendanceOpen)return;
   if(!command?.camp||command.status!==status||command.expectedVersion!==p.attendanceVersion||command.playerId!==p.playerId){
    command={camp:true,commandId:crypto.randomUUID(),sessionId:target.id,attendanceId:p.attendanceId,playerId:p.playerId,
     status,expectedVersion:p.attendanceVersion};
   }
   const {camp,commandId,...fields}=command;
   const save=trackAttendance(command,previousStatus);
   attendanceErrors.delete(rowKey);
   p.actualAttendance=status;
   paintAttendanceSave();
   try{
    const result=await api('camp-attendance',{...fields,requestId:commandId});
    if(!isTracked(save))return;
    const current=rosterPlayer(data,command);
    if(current&&current.attendanceVersion<=result.version){
     current.attendanceVersion=result.version;
     current.updatedAt=result.updatedAt;
     current.actualAttendance=result.status;
    }
    finishAttendanceSave(save,current?.actualAttendance||result.status);
    if(current)window.CoachSessionCreator?.sync(target.id,current);
    return result;
   }catch(error){
    if(!isTracked(save))return;
    const refresh=error.status>=400&&error.status<500&&error.status!==429;
    finishAttendanceSave(save,null,refresh?'Attendance changed. Refresh the roster to check it.':
      'Couldn’t verify this mark. Tap it again to retry.',!refresh);
    if(refresh)void loadDesk(true);
   }
   return;
  }
  if(!command||command.status!==status||command.expectedStatus!==previousStatus||command.playerId!==p.playerId){
   command={commandId:crypto.randomUUID(),sessionId:target.id,attendanceId:p.attendanceId,playerId:p.playerId,status,expectedStatus:previousStatus};
  }
  attendanceHint(command.commandId,true);
  const pending=trackAttendance(command,previousStatus);
  attendanceErrors.delete(rowKey);p.actualAttendance=status;
  const currentPlayer=rosterPlayer(data,command);if(currentPlayer)currentPlayer.actualAttendance=status;
  const finished=new Promise(resolve=>{pending.resolve=resolve;});
  paintAttendanceSave();
  sendAttendanceSave(pending);
  return finished;
 }

 function renderNoteList(target,list,actions=true){target.replaceChildren(...list.map(n=>{const card=node('article','','note-card'),head=node('div');card.dataset.noteId=n.id;head.append(node('span',n.category,'tag'+(n.category==='Goal'?' goal':'')));if(n.review_date)head.append(node('span','Review '+day(n.review_date),'tag'));card.append(head,node('h3',playerName(n.player_id)),node('p',(n.author_email===profile.email?'Your note':n.author_email)+' · '+when(n.updated_at),'note-meta'),node('p',n.body,'note-body'));const goalCard=window.CoachGoals?.renderCard(n);if(goalCard)card.append(goalCard);if(actions){const buttons=node('div','','note-actions'),edit=node('button','Edit','secondary'),archive=node('button','Archive','secondary');edit.type=archive.type='button';edit.disabled=archive.disabled=saveBusy||loadingDesk;edit.addEventListener('click',()=>{if(saveBusy||loadingDesk)return;if(editingNote?.id===n.id){$('note-body').focus();return;}if(n.session_id!==selected){if(!allowSessionChange(n.session_id))return;}else if(noteDirty()&&!confirm('Edit this note and discard the current unsaved note?'))return;stopDictation();noteUncertain=false;editingNote=n;noteFolder=n.player_id||'';selected=n.session_id;$('show-all').checked=true;renderSelector();$('note-player').value=n.player_id||'';$('note-category').value=n.category;$('note-body').value=n.body;$('note-review').value=n.review_date||'';window.CoachGoals?.load('note',n);$('note-title').textContent=n.author_email===profile.email?'Edit your coaching note':'Edit note by '+n.author_email;$('note-cancel').hidden=false;renderAttendance();loadPlan();renderNotes();publishCoachContext();window.CoachPlanner?.focusSession(selected);renderWorkspaceView();$('note-body').focus();});archive.addEventListener('click',async()=>{if(saveBusy||loadingDesk)return;if(!confirm('Archive this note? It will leave the active notes list.'))return;const archiveControls=[...$('note-form').querySelectorAll('input,select,textarea,button')];stopDictation();saveBusy=true;archiveControls.forEach(c=>c.disabled=true);renderAttendanceNavigation();try{await api('notes/archive',{id:n.id,expectedVersion:n.version});notes=notes.filter(x=>x.id!==n.id);if(editingNote?.id===n.id)resetNote();notice('Note archived.');}catch(e){notice(e.message,true);}finally{saveBusy=false;archiveControls.forEach(c=>c.disabled=false);renderNotes();renderHome();renderAttendanceNavigation();}});buttons.append(edit,archive);card.append(buttons);}return card;}));if(!list.length)target.append(empty('No notes yet. A short observation is a good place to start.'));}
 function renderNotes(){const q=$('note-search').value.trim().toLowerCase(),category=$('note-category-filter').value,review=$('note-review-filter').checked,available=folderNotes();const filtered=available.filter(n=>(!q||(n.body+' '+n.category+' '+n.author_email).toLowerCase().includes(q))&&(category==='all'||n.category===category)&&(!review||n.review_date&&n.review_date<=today())).sort((a,b)=>String(b.updated_at).localeCompare(String(a.updated_at)));const player=noteFolder?playerName(noteFolder):'Group';$('notes-heading').textContent=player+' notes';$('note-results').textContent=filtered.length+' of '+available.length+' notes in this folder'+(notes.length>=200?' · Latest 200 accessible notes loaded.':'');renderNoteList($('note-list'),filtered);const canCompose=!!session()&&session().status!=='Cancelled'&&(!noteFolder||session().players.some(p=>p.playerId===noteFolder));$('note-folder-help').textContent=session()?.status==='Cancelled'?'This cancelled date is read-only. Choose another date to add a note.':canCompose?'Notes stay in this folder for this training group.':'This player is not on the selected date’s roster. Choose one of their recorded dates to add a note.';for(const c of $('note-form').querySelectorAll('input,select,textarea,button'))c.disabled=saveBusy||loadingDesk||!canCompose||noteUncertain&&c.id!=='note-cancel';$('note-player').value=noteFolder;$('note-title').textContent=editingNote?'Edit '+player+' note':'Add '+(noteFolder?'a note for '+player:'a group note');}
 function resetNote(){stopDictation();editingNote=null;noteUncertain=false;$('note-form').reset();window.CoachGoals?.reset('note');$('note-title').textContent='Add a coaching note';$('note-cancel').hidden=true;if($('note-player'))$('note-player').value=noteFolder;syncDraftIndicators();}
 async function saveNote(e){
  e.preventDefault();if(saveBusy||loadingDesk||noteUncertain||session()?.status==='Cancelled')return;
  if(!selected||noteFolder&&!session()?.players.some(p=>p.playerId===noteFolder))return notice('Choose a date where this player is on the roster before adding a note.',true);
  stopDictation();const payload={id:editingNote?.id||null,sessionId:selected,playerId:$('note-player').value||null,category:$('note-category').value,body:$('note-body').value.trim(),goal:window.CoachGoals?.read('note')||null,reviewDate:$('note-review').value||null,expectedVersion:editingNote?.version||0};
  const controls=[...$('note-form').querySelectorAll('input,select,textarea,button')],flow=generation,identity=profile.email,author=editingNote?.author_email||identity,known=new Set(notes.map(note=>note.id));
  saveBusy=true;controls.forEach(control=>control.disabled=true);renderAttendanceNavigation();
  try{
   let result;
   try{result=await api('notes/save',payload);}
   catch(error){
    if(error.code||flow!==generation)throw error;
    // A request can commit even when its response is lost. Read once; never resend a new note automatically.
    const goal=payload.goal?{successMeasure:payload.goal.successMeasure||'',status:payload.goal.status||'planned',evidence:payload.goal.evidence||'',drillId:payload.goal.drillId||null}:null;
    try{const readback=await api('desk'),matches=(readback.notes||[]).filter(note=>(payload.id?note.id===payload.id:!known.has(note.id))&&note.version===payload.expectedVersion+1&&note.session_id===payload.sessionId&&(note.player_id||null)===payload.playerId&&note.author_email===author&&note.body===payload.body&&note.category===payload.category&&(note.review_date||null)===payload.reviewDate&&JSON.stringify(note.goal||null)===JSON.stringify(goal));if(matches.length===1)result={note:matches[0]};}catch{}
    if(!result){const uncertain=new Error('The save could not be verified. Clear this draft, refresh the roster and review the notes before adding it again.');uncertain.uncertain=true;throw uncertain;}
   }
   if(flow!==generation||profile?.email!==identity)return;
   notes=[result.note,...notes.filter(note=>note.id!==result.note.id)];resetNote();renderHome();notice('Private coaching note saved.');
  }catch(error){if(flow===generation){noteUncertain=!!error.uncertain;if(noteUncertain)$('note-cancel').hidden=false;notice(error.message,true);}}
  finally{saveBusy=false;if(flow===generation){renderNotes();renderAttendanceNavigation();syncDraftIndicators();}}
 }
 let planPendingSession=null;
 async function loadPlan(force=false){
  if(planPendingSession===selected&&selected)return;
  if(!force&&planSession===selected&&selected&&!$('plan-focus').disabled)return;
  stopDictation();const requestSession=selected,ticket=++planLoad;planPendingSession=requestSession;
  const controls=[...$('plan-form').querySelectorAll('input,textarea,select,button')];controls.forEach(e=>e.disabled=true);
  sessionAssessmentCues=[];plan={version:0,content:{}};planSession=null;planSaveState='idle';window.CoachPlanBlocks?.clear();for(const key of planKeys)$('plan-'+key).value='';$('plan-updated').textContent='';syncDraftIndicators();
  $('plan-retry').hidden=true;$('plan-load-status').hidden=false;$('plan-load-status').textContent=requestSession?'Loading this session’s plan…':'Choose a session to prepare its plan.';publishCoachContext();
  if(!requestSession){planPendingSession=null;return;}let ready=false;
  try{const r=await api('session',{sessionId:requestSession});if(ticket!==planLoad||selected!==requestSession)return;plan=r.plan;sessionAssessmentCues=r.assessmentCues||[];planSession=requestSession;window.CoachPlanBlocks?.load(plan.content,session());for(const key of planKeys)$('plan-'+key).value=plan.content[key]||'';$('plan-updated').textContent=plan.updated_at?' Last saved '+when(plan.updated_at)+' by '+plan.updated_by:'';syncDraftIndicators();$('plan-load-status').hidden=true;ready=true;}
  catch(e){if(ticket===planLoad&&selected===requestSession){$('plan-load-status').textContent='This session’s plan could not load. Your saved plan has not changed.';$('plan-retry').hidden=false;}}
  finally{if(ticket===planLoad){planPendingSession=null;controls.forEach(e=>e.disabled=!ready||session()?.status==='Cancelled');if(ready&&session()?.status==='Cancelled'){$('plan-load-status').hidden=false;$('plan-load-status').textContent='This cancelled session’s plan is read-only.';}publishCoachContext();}}
 }
 $('plan-retry').addEventListener('click',()=>{if(!saveBusy&&!loadingDesk)loadPlan();});
 async function savePlan(e){
  e.preventDefault();if(saveBusy||loadingDesk||session()?.status==='Cancelled')return;
  if(!selected||planSession!==selected)return notice('Choose a session and wait for its plan to load.',true);
  const invalid=window.CoachPlanBlocks?.validate();if(invalid)return notice(invalid,true);
  stopDictation();const content={};for(const key of planKeys)content[key]=$('plan-'+key).value;
  const activities=window.CoachPlanBlocks?.content();if(activities!==undefined)content.activities=activities;
  const sessionId=selected,expectedVersion=plan.version,identity=profile.email,flow=generation,payload={sessionId,content,expectedVersion};
  if(new TextEncoder().encode(JSON.stringify(payload)).byteLength>64000)return notice('This plan is too large to save. Shorten instructions or simplify activity diagrams, then try again.',true);
  const controls=[...$('plan-form').querySelectorAll('input,textarea,select,button')];saveBusy=true;planSaveState='saving';controls.forEach(control=>control.disabled=true);renderAttendanceNavigation();publishStatus();
  try{
   let result;
   try{result=await api('plans/save',payload);}catch(error){
    if(flow!==generation)throw error;
    // Resolve an uncertain save by reading its exact version, author and content. Never resend automatically.
    try{const check=await api('session',{sessionId}),saved=check.plan;
     if(saved?.version===expectedVersion+1&&saved.updated_by===identity&&planKeys.every(key=>(saved.content[key]||'')===(content[key]||''))&&planActivityFingerprint(saved.content.activities)===planActivityFingerprint(content.activities))result=check;
    }catch{/* Keep the editable draft; the owner can review the error. */}
    if(!result)throw error;
   }
   if(flow!==generation||selected!==sessionId)return;
   plan=result.plan;planSession=sessionId;window.CoachPlanBlocks?.load(plan.content,session());planSaveState='idle';$('plan-updated').textContent=' Last saved '+when(plan.updated_at);syncDraftIndicators();notice('Shared session plan saved.');
  }catch(error){if(flow===generation){planSaveState='error';notice(error.message+' Your draft is still here.',true);}}
  finally{saveBusy=false;if(flow===generation){controls.forEach(control=>control.disabled=false);renderAttendanceNavigation();publishCoachContext();publishStatus();}}
 }

 let editingTask=null,taskTargetCaptured=false,taskTarget=null,taskUncertain=false;
 function taskDraftSession(){return taskTargetCaptured?taskTarget:selected||null;}
 function taskDirty(){return taskUncertain||Boolean(editingTask?$('task-title').value!==editingTask.title||$('task-due').value!==(editingTask.due_date||''):$('task-title').value.trim()||$('task-due').value);}
 function captureTaskTarget(){if(!taskTargetCaptured){taskTarget=selected||null;taskTargetCaptured=true;}renderTaskEditor();}
 function resetTaskDraft(){$('task-form').reset();editingTask=null;taskTargetCaptured=false;taskTarget=null;taskUncertain=false;$('task-save-status').textContent='';renderTaskEditor();}
 function renderTaskEditor(){
  const target=data?.sessions.find(s=>s.id===taskDraftSession());
  $('task-editor-title').textContent=editingTask?'Edit follow-up':'Add a follow-up';
  $('task-submit').textContent=editingTask?'Save changes':'Add task';
  $('task-cancel').hidden=!editingTask&&!taskDirty()&&!taskUncertain;
  $('task-cancel').textContent=editingTask?'Cancel edit':'Clear draft';
  $('task-target').textContent=(editingTask?'Original session: ':taskTargetCaptured?'Draft for: ':'New task for: ')+(target?day(target.date)+' · '+target.time+' · '+target.location:taskDraftSession()?'Previously linked session':'No session linked')+(editingTask?' · '+(editingTask.status==='done'?'Completed':'Open'):'');
  for(const control of $('task-form').querySelectorAll('input,button'))control.disabled=saveBusy||loadingDesk||taskUncertain&&control.id!=='task-cancel';
 }
 function editTask(task){
  if(saveBusy||loadingDesk||taskUncertain)return;
  if(editingTask?.id===task.id){$('task-title').focus();return;}
  if(taskDirty()&&!confirm('Edit this follow-up and discard the current task draft?'))return;
  editingTask={...task};taskTarget=task.session_id||null;taskTargetCaptured=true;taskUncertain=false;
  $('task-title').value=task.title;$('task-due').value=task.due_date||'';$('task-save-status').textContent='';renderTaskEditor();$('task-title').focus();
 }
 async function persistTask(payload,onSaved){
  if(saveBusy||loadingDesk||taskUncertain)return;
  const flow=generation,identity=profile?.email,known=new Set(tasks.map(t=>t.id)),author=payload.id?tasks.find(t=>t.id===payload.id)?.author_email:identity;
  saveBusy=true;$('task-save-status').textContent='Saving follow-up…';renderTasks();renderAttendanceNavigation();
  try{
   let result;
   try{result=await api('tasks/save',payload);}
   catch(error){
    if(error.code)throw error;
    try{const readback=await api('desk'),matches=(readback.tasks||[]).filter(t=>(payload.id?t.id===payload.id&&t.version>=payload.expectedVersion+1:!known.has(t.id))&&(t.session_id||null)===(payload.sessionId||null)&&t.author_email===author&&t.title===payload.title&&(t.due_date||null)===(payload.dueDate||null)&&t.status===payload.status);if(matches.length===1)result={tasks:readback.tasks};}catch{}
    if(!result){const uncertain=new Error('The save could not be verified. Refresh the roster and review the task list before trying again.');uncertain.uncertain=true;throw uncertain;}
   }
   if(flow!==generation||profile?.email!==identity)return;
   tasks=result.tasks;onSaved();$('task-save-status').textContent='Follow-up saved.';
  }catch(error){if(flow===generation&&profile?.email===identity){taskUncertain=!!error.uncertain;$('task-save-status').textContent=error.message||'Could not save. Your task draft is still here.';notice(error.message,true);}}
  finally{saveBusy=false;if(flow===generation){renderTasks();renderHome();renderAttendanceNavigation();}}
 }
 function renderTasks(){
  if(editingTask&&!taskDirty()){const latest=tasks.find(t=>t.id===editingTask.id);if(latest&&latest.version!==editingTask.version){editingTask={...latest};taskTarget=latest.session_id||null;$('task-title').value=latest.title;$('task-due').value=latest.due_date||'';}}
  const query=$('task-search').value.trim().toLowerCase(),scope=$('task-scope').value;
  const ordered=tasks.filter(t=>(taskView==='all'||t.status===taskView)&&(scope!=='selected'||t.session_id===selected)&&(!query||[t.title,t.author_email,data?.sessions.find(s=>s.id===t.session_id)?.location].filter(Boolean).join(' ').toLowerCase().includes(query))).sort((a,b)=>(a.status==='open'?0:1)-(b.status==='open'?0:1)||(a.due_date||'9999').localeCompare(b.due_date||'9999')||String(a.created_at).localeCompare(String(b.created_at)));
  document.querySelectorAll('[data-task-filter]').forEach(b=>{b.setAttribute('aria-pressed',String(b.dataset.taskFilter===taskView));b.disabled=saveBusy||loadingDesk;});
  $('task-search-clear').hidden=!query;$('task-search-clear').disabled=saveBusy||loadingDesk;
  $('task-summary').textContent=ordered.length+' of '+tasks.length+' follow-ups · '+tasks.filter(t=>t.status==='open').length+' open · '+tasks.filter(t=>t.status==='done').length+' completed';
  renderTaskEditor();
  $('task-list').replaceChildren(...ordered.map(t=>{
   const row=node('div','','task-row '+(t.status==='done'?'done':'')),info=node('div'),actions=node('div','','task-row-actions'),edit=node('button','Edit','secondary'),b=node('button',t.status==='done'?'Reopen':'Mark done','secondary'),linked=data?.sessions.find(s=>s.id===t.session_id);
   info.append(node('strong',t.title),node('p',(t.due_date?(t.status==='open'&&t.due_date<today()?'Overdue · ':'Due ')+day(t.due_date):'No due date')+(full()&&t.author_email!==profile.email?' · '+t.author_email:''),t.status==='open'&&t.due_date&&t.due_date<today()?'task-overdue':''));
   if(linked)info.append(node('span','Session: '+day(linked.date)+' · '+linked.time,'small'));
   edit.type=b.type='button';edit.disabled=saveBusy||loadingDesk||taskUncertain;b.disabled=saveBusy||loadingDesk||taskUncertain||editingTask?.id===t.id;
   edit.addEventListener('click',()=>editTask(t));
   b.addEventListener('click',()=>persistTask({id:t.id,title:t.title,sessionId:t.session_id,dueDate:t.due_date,status:t.status==='done'?'open':'done',expectedVersion:t.version},()=>notice(t.status==='done'?'Follow-up reopened.':'Follow-up completed.')));
   actions.append(edit,b);row.append(info,actions);return row;
  }));
  if(!ordered.length)$('task-list').append(empty(query||scope==='selected'?'No follow-ups match these filters. Try all sessions or clear your search.':taskView==='done'?'No completed follow-ups yet.':taskView==='open'?'No open follow-ups. Add something to prepare above.':'No follow-ups added yet.'));
 }
 async function saveTask(event){
  event.preventDefault();if(saveBusy||loadingDesk||taskUncertain)return;const title=$('task-title').value.trim();if(!title)return;
  captureTaskTarget();const editing=editingTask;
  const payload={...(editing?{id:editing.id}:{}),title,sessionId:taskDraftSession(),dueDate:$('task-due').value||null,status:editing?.status||'open',expectedVersion:editing?.version||0};
  await persistTask(payload,()=>{resetTaskDraft();if(!editing)taskView='open';notice(editing?'Follow-up updated.':'Follow-up saved.');});
 }
 $('task-title').addEventListener('input',captureTaskTarget);$('task-due').addEventListener('input',captureTaskTarget);
 $('task-cancel').addEventListener('click',()=>{if(saveBusy||loadingDesk)return;if(taskDirty()&&!confirm('Discard this unsaved task draft?'))return;resetTaskDraft();renderTasks();});
 $('task-search').addEventListener('input',renderTasks);$('task-scope').addEventListener('change',renderTasks);
 $('task-search-clear').addEventListener('click',()=>{$('task-search').value='';renderTasks();$('task-search').focus();});
 const mailErrors={WRONG_MAILBOX:'Choose the Gmail account connected to this workspace.',GMAIL_API_DISABLED:'Enable the Gmail API in the Google Cloud project for this OAuth application, then reconnect.',GOOGLE_RECONNECT:'Reconnect Gmail to renew read access.',CONSENT_EXPIRED:'The approval expired. Start the connection again.',PAYMENT_LABELS_MISSING:'Restore the Payments - Incoming/Deposited Gmail label, then retry.',cancelled:'Google authorization was cancelled.'};
 let mailChecked=false;
 // Recheck on return from Gmail without a background timer or resetting
 // an open profile, payment editor, attendance mark or report selection.
 let lastMailboxReturn=0;
 document.addEventListener('visibilitychange',()=>{
  if(document.hidden||!data?.gmailSyncAvailable||data.independentAcademy||profile?.role!=='owner'||
     Date.now()-lastMailboxReturn<30000||!['settings','families','books','attention'].includes(tab)||
     paymentSaves.size||attendancePending.size||pendingReports.size||document.querySelector('dialog[open]')||
     document.activeElement?.matches('input,textarea,select,[contenteditable=true]'))return;
  lastMailboxReturn=Date.now();
  if(tab==='settings')mailStatus();
  if(tab==='attention'&&!reportItem&&!attentionRunning&&reportView==='open'&&!$('automation-history').open)loadAttention(true);
  if(tab==='books'&&!bookTarget&&!openingView&&!$('panel-books').querySelector('details[open]'))loadBooks();
  if(tab==='families'&&!activeFamilyId&&familyDirectoryLoaded&&!$('panel-families').querySelector('details[open]')){
   familyDirectoryReads.clear();familyDirectoryLoaded=false;familyLinksLoaded=false;showFamilyView(null);
  }
 });
 async function mailStatus(){
  if(!data?.gmailSyncAvailable||profile?.role!=='owner')return;
  const flow=generation,alert=$('mail-delivery-alert');
  try{
   const state=await api('gmail-sync/status');
   if(flow!==generation||profile?.role!=='owner')return;
   const held=state.draftAutomationError||state.draftAutomations?.senderIssue;
   const stale=state.lastCheck&&Date.now()-Date.parse(state.lastCheck)>600000;
   const problem=!state.connected?'Reconnect Gmail in Settings.':!state.labelFiling?'Gmail label filing and drafts are paused.':
    held?'Drafts need attention. '+held:state.error?'Gmail sync needs attention. Check Settings.':
    stale?'Gmail sync has not checked in for ten minutes. Check Settings.':'';
   alert.hidden=!problem;alert.textContent=problem;
   const issue=state.error||(!state.connected&&fragment.get('gmail'));
   $('gmail-sync-status').textContent=(state.connected?'Connected. '+(state.lastCheck?'Last checked '+when(state.lastCheck)+'.':'First sync pending.'):'Awaiting Google authorization.')+(issue?' '+(mailErrors[issue]||'Sync needs attention: '+issue):'');
   $('gmail-sync-status').textContent+=state.labelFiling?' Verified Gmail labels enabled.'+(state.labelError?' Filing needs attention: '+state.labelError:state.labelCheckedAt?' Last checked '+when(state.labelCheckedAt)+'.':' First check pending.'):'';
   if(state.studioDraftCheck?.requestedAt){
    const check=state.studioDraftCheck;
    $('gmail-sync-status').textContent+=(check.status==='queued'?' Studio draft check queued.':'')+(check.completedAt?' Studio last checked receipts and confirmations '+when(check.completedAt)+'.':'');
   }
   if(state.draftAutomationError)$('gmail-sync-status').textContent+=' Draft check failed. '+state.draftAutomationError;
   if(state.draftAutomations?.senderIssue)$('gmail-sync-status').textContent+=' Drafts blocked. '+state.draftAutomations.senderIssue;
   if(state.restoreCheck?.status==='armed'&&state.restoreCheck.at){
    const checkTime=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Vancouver',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}).format(new Date(state.restoreCheck.at));
    $('gmail-sync-status').textContent+=' Native backup restore check scheduled for '+checkTime+' Vancouver time.';
   }
   if(state.restoreCheck?.status==='failed'){
    alert.hidden=false;alert.textContent+=' The December 29 native backup could not be verified. Check the private backup before relying on it.';
   }
   $('gmail-sync-labels').dataset.on=String(!!state.labelFiling);$('gmail-sync-labels').textContent=state.labelFiling?'Pause verified Gmail labels':'Enable verified Gmail labels';
   $('gmail-sync-connect').textContent=state.connected?'Reconnect Gmail':'Connect Gmail';
   $('gmail-sync-disconnect').hidden=!state.connected;
  }catch(e){
   if(flow!==generation||profile?.role!=='owner')return;
   $('gmail-sync-status').textContent=e.message;
   alert.hidden=false;alert.textContent='Could not verify Gmail sync. Check Settings.';
  }
 }
 $('gmail-sync-check').addEventListener('click',mailStatus);
 async function connectMail(action){
  if(!data?.gmailSyncAvailable||profile?.role!=='owner')return;
  try{
   const result=await api('gmail-sync/'+action,{}),url=new URL(result.url);
   if(url.origin!=='https://accounts.google.com'||url.pathname!=='/o/oauth2/v2/auth')throw Error('Invalid Google authorization address.');
   location.assign(url.href);
  }catch(e){notice(e.message,true);}
 }
 $('calendar-sync-connect').addEventListener('click',()=>connectMail('connect-calendar'));
 $('calendar-sync-write').addEventListener('click',()=>connectMail('connect-calendar-write'));
 $('gmail-sync-connect').addEventListener('click',()=>connectMail($('gmail-sync-labels').dataset.on==='true'?'connect-labels':'connect'));
 $('gmail-sync-labels').addEventListener('click',async()=>{
  if($('gmail-sync-labels').dataset.on!=='true')return connectMail('connect-labels');
  try{await api('gmail-sync/stop-labels',{});await mailStatus();}catch(e){notice(e.message,true);}
 });
 $('gmail-sync-disconnect').addEventListener('click',async()=>{
  if(!confirm('Stop syncing and remove this Gmail connection from Fieldesk?'))return;
  try{await api('gmail-sync/disconnect',{});await mailStatus();}catch(e){notice(e.message,true);}
 });
 let familyDirectory=[], familyMode='grid', activeFamilyId=null, familyDirectoryLoaded=false, familyLinksLoaded=false, lastFamilyLink=null;
 const familyDirectoryReads=new Map();
 let familyReadAt=0;
 function showReadStatus(element,message='',loading=false){
  element.hidden=!message;
  element.dataset.loading=String(loading);
  element.textContent=message;
 }
 function renderFamilyDirectory(){
  const container=$('family-directory');
  const openGroups=new Set([...container.querySelectorAll('details[open]')].map(d=>d.dataset.group));
  for(const b of document.querySelectorAll('[data-family-mode]'))b.setAttribute('aria-pressed',String(b.dataset.familyMode===familyMode));
  if(!familyDirectoryLoaded||(familyMode==='session'&&!familyLinksLoaded))return;
  const focusedLink=container.contains(document.activeElement)?document.activeElement.closest('a.family-choice'):null;
  container.replaceChildren();
  function collection(families,layout){
   const list=node('ul','','families-'+layout);
   for(const family of families){
    const li=node('li');
    const link=node('a',family.name,'family-choice');
    link.href=(family.unlinkedPlayer?'#view=profiles&player=':'#view=families&family=')+encodeURIComponent(family.id);
    link.addEventListener('click',event=>{
     if(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
     event.preventDefault();
     if(family.unlinkedPlayer)window.CoachNavigation.openFamilyPlayer(family.id);
     else {lastFamilyLink=link;go('families',false,family.id);}
    });
    li.append(link);
    list.append(li);
   }
   return list;
  }
  if(familyMode!=='session'){container.append(collection(familyDirectory,familyMode));return;}
  const seen=new Set(),byPlayer=new Map();
  for(const family of familyDirectory)for(const pid of family.playerIds||[]){
   if(!byPlayer.has(pid))byPlayer.set(pid,[]);
   byPlayer.get(pid).push(family);
  }
  function group(label,families){
   const details=node('details','','family-session'),summary=node('summary',label);
   summary.append(node('small',families.length+' '+(families.length===1?'family':'families')));
   details.dataset.group=label;details.open=openGroups.has(label);
   details.append(summary,families.length?collection(families,'list'):node('p','No linked families yet.','muted'));container.append(details);
  }
  for(const roster of window.CoachGroups.familyGroups(data?.sessions||[])){
   const linked=new Set();
   for(const session of roster.sessions)for(const player of session.players||[]){
    for(const family of byPlayer.get(player.playerId)||[])linked.add(family);
   }
   if(!linked.size && roster.verified===false && !roster.kind)continue;
   linked.forEach(f=>seen.add(f.id));
   group(roster.label,[...linked].sort((a,b)=>a.name.localeCompare(b.name)));
  }
  const unplaced=familyDirectory.filter(f=>!seen.has(f.id));
  if(unplaced.length)group('No linked session',unplaced);
  if(focusedLink){
   const match=Array.from(container.querySelectorAll('a.family-choice')).find(link=>link.href===focusedLink.href);
   if(match){match.closest('details').open=true;match.focus({preventScroll:true});}
  }
 }
 for(const button of document.querySelectorAll('[data-family-mode]'))button.addEventListener('click',()=>{
  if(familyMode===button.dataset.familyMode)return;
  familyMode=button.dataset.familyMode;renderFamilyDirectory();showFamilyView(null);
 });
 let followupRequest=0;
 async function loadOwnerFollowups(check=false){
  if(profile?.role!=='owner'||!data?.familyFollowupsAvailable||!(tab==='home'||tab==='attention'&&reportView==='roster'))return;
  const ticket=++followupRequest,box=$('owner-family-followups'),list=$('family-followup-items'),state=$('family-followup-state'),button=$('family-followup-check');
  const homeButton=$('home-registration-review');
  box.hidden=!(tab==='attention'&&reportView==='roster'&&['all','registrations'].includes(reviewFilter));button.disabled=true;list.replaceChildren();state.textContent='Checking registration follow-ups…';
  try{
   const result=await api('family-followups',check?{}:undefined);
   if(ticket!==followupRequest||profile?.role!=='owner')return;
   if(result.state==='ready'){
    const time=timeFormat.format(new Date(result.checkedAt));
    homeButton.hidden=!result.items.length;
    homeButton.textContent='Registration follow-ups · '+result.items.length;
    state.textContent=(result.enabled?'Hourly registration check':'One-off registration preview')+' · '+result.eligibleBookings+' eligible bookings · '+result.items.length+' to review · '+time;
    for(const item of result.items){
     const row=node('div','','roster-issue'),info=node('div');
     const legacy=/^https:\/\/airtable\.com\/app[A-Za-z0-9]{14}\/tbl[A-Za-z0-9]{14}\/(rec[A-Za-z0-9]{14})$/.exec(item.bookingUrl||'');
     const id=item.bookingId||legacy?.[1];
     info.append(node('strong',item.context||item.label||'Registration follow-up'),
      node('p',item.reason||'Review the previous confirmation and any family reply before following up.','small'),
      node('p','Confirmation sent · '+(item.sentAt&&Number.isFinite(Date.parse(item.sentAt))?when(item.sentAt):item.confirmationAt?item.confirmationAt+' '+(item.timeZone||club.timeZone):'Time not recorded'),'small'));
     row.append(info);
     if(data.nativeLedgerLive&&recordKey(id))row.append(queueLink('View booking','#view=ledger&booking='+id,id));
     else if(!data.nativeLedgerLive&&legacy){
      const link=node('a','Review booking · '+(item.label||'Follow-up')+' · Airtable','button secondary');
      link.href=item.bookingUrl;link.target='_blank';link.rel='noopener noreferrer';row.append(link);
     }else row.append(node('small','The booking link is unavailable. Refresh follow-ups.'));
     list.append(row);
    }
   }else{
    homeButton.hidden=result.state!=='unavailable';
    homeButton.textContent='Check registration follow-ups';
    state.textContent=({checking:'Registration check in progress.',off:'Hourly registration check is off.',unavailable:'Registration follow-ups unavailable. Try checking again.'})[result.state];
   }
  }catch{
   if(ticket===followupRequest){homeButton.hidden=false;homeButton.textContent='Check registration follow-ups';state.textContent='Registration follow-ups unavailable. Try checking again.';}
  }finally{if(ticket===followupRequest){button.disabled=false;updateHomeAttention();focusQueueItem();}}
 }
 $('family-followup-check').addEventListener('click',()=>loadOwnerFollowups(true));
 const categories={inquiries:'Inquiries',registrations:'Registrations',payments:'Payments',other:'Other reviews',advertising:'Advertising'};
 const reportLabel=(kind,item)=>kind==='other'&&item.paymentClaim?'Payment claim':categories[item.category||kind];
 let attentionRequest=0,attentionRunning=false,attentionTime=0,reportView='open',reviewFilter='all',reportKind='all',reportItem='',reportSaved='';
 const reportGroups=new Map(),pendingReports=new Set();
 const intakeEditor=$('match-analysis-editor'),intakeForm=$('match-analysis-form'),intakeStatus=$('match-analysis-status');
 const intakeFields=intakeForm.elements,saveIntake=intakeForm.querySelector('[type=submit]');
 const originalInquiry=$('match-analysis-original');
 const moveForm=$('match-analysis-move'),movePlayer=moveForm.elements.playerId;
 const canUseMatchIntake=()=>!!(profile?.familyAccess||data?.personalInquiryInbox);
 let intakeDraft=null;
 function closeMatchIntake(){
  intakeDraft=null;intakeEditor.hidden=true;intakeForm.hidden=true;intakeForm.reset();
  intakeFields.playerId.replaceChildren();$('match-analysis-subject').textContent='';intakeStatus.textContent='';
  originalInquiry.removeAttribute('href');originalInquiry.hidden=true;
  moveForm.hidden=true;movePlayer.replaceChildren();
 }
 function canLeaveMatchIntake(){
  return !intakeDraft||!intakeDraft.saving&&(!intakeDraft.dirty||confirm('Discard your unsaved intake changes?'));
 }
 async function intakePlayers(){
  const {players}=await api('registered-players');
  const counts=new Map();
  for(const player of players){
   const key=player.name.trim().toLowerCase();counts.set(key,(counts.get(key)||0)+1);
  }
  let families=[];
  if([...counts.values()].some(total=>total>1))families=(await api('families')).families;
  return players.map(player=>{
   let label=player.name;
   if(counts.get(player.name.trim().toLowerCase())>1){
    const family=families.find(item=>item.id===player.familyId);
    label+=' · '+[family?.name,player.id].filter(Boolean).join(' · ');
   }
   return {...player,label};
  }).sort((a,b)=>a.label.localeCompare(b.label));
 }
 function showOriginalInquiry(source){
  if(!source.href)return;
  const href=new URL(source.href,location.origin);
  const personalPath=location.pathname.replace(/\/$/,'')+'/api/coach-inquiry/'+source.messageId;
  if(href.origin==='https://mail.google.com'&&href.hash==='#all/'+source.messageId)originalInquiry.href=href.href;
  else if(href.origin===location.origin&&href.pathname.endsWith('/api/coach-inquiry/'+source.messageId))originalInquiry.href=personalPath;
  originalInquiry.hidden=!originalInquiry.hasAttribute('href');
 }
 function showIntakeRecord(draft,record){
  draft.record=record;draft.dirty=false;
  $('match-analysis-retry').hidden=true;
  const linked=!!record;
  intakeFields.playerId.value=record?.playerId||'';intakeFields.playerId.disabled=linked;
  for(const name of ['focus','details','nextAction'])intakeFields[name].value=record?.[name]||'';
  saveIntake.textContent=linked?'Save intake changes':'Link inquiry to player card';
  $('match-analysis-card').hidden=!linked;
  $('match-analysis-change').hidden=!linked||profile.role!=='owner'||draft.players.length<2;
  moveForm.hidden=true;movePlayer.replaceChildren();intakeForm.hidden=false;
  intakeStatus.textContent=linked?'Linked to '+intakeFields.playerId.selectedOptions[0].textContent+'.':
   draft.players.length?'Choose the player named in the inquiry. If you’re unsure, leave it unlinked.':'No active player cards are available to link.';
  saveIntake.disabled=!draft.players.length;
 }
 async function openMatchIntake(messageId){
  if(!canUseMatchIntake()||tab!=='attention'||reportView==='roster'||!canLeaveMatchIntake())return;
  closeMatchIntake();
  const draft={messageId,dirty:false,saving:false};intakeDraft=draft;
  $('match-analysis-heading').textContent='Match Analysis intake';intakeEditor.hidden=false;
  $('match-analysis-heading').focus();intakeStatus.textContent='Opening inquiry…';$('match-analysis-retry').hidden=true;
  try{
   const [result,registry]=await Promise.all([api('match-analysis/source',{messageId}),profile.familyAccess?intakePlayers():null]);
   if(intakeDraft!==draft)return;
   const {source,intake}=result;
   const players=registry||(result.players||[]).map(player=>{
    const duplicate=result.players.some(other=>other.id!==player.id&&other.name===player.name&&other.context===player.context);
    return {...player,label:[player.name,player.context,duplicate&&player.id].filter(Boolean).join(' · ')};
   });
   draft.source=source;draft.players=players;
   $('match-analysis-heading').textContent=source.kind==='video'?'Video Analysis':'Match Observation';
   $('match-analysis-subject').textContent=source.subject;showOriginalInquiry(source);
   $('match-analysis-details-label').textContent=source.kind==='video'?'Video link or reference':'Match date, time and field';
   intakeFields.playerId.replaceChildren(new Option('Choose a player',''),...players.map(player=>new Option(player.label,player.id)));
   if(intake&&!players.some(player=>player.id===intake.playerId))throw Error('The linked player card is currently unavailable.');
   intakeForm.querySelector('fieldset').disabled=false;intakeForm.hidden=false;
   showIntakeRecord(draft,intake);
  }catch(error){
   if(intakeDraft!==draft)return;
   intakeStatus.textContent=error.message;$('match-analysis-retry').hidden=false;
  }
 }
 intakeForm.addEventListener('input',()=>{if(intakeDraft)intakeDraft.dirty=true;});
 intakeForm.addEventListener('submit',async event=>{
  event.preventDefault();
  const draft=intakeDraft;
  if(!draft?.source||draft.saving||!canUseMatchIntake()||tab!=='attention')return;
  const payload={messageId:draft.source.messageId,playerId:intakeFields.playerId.value,version:draft.record?.version||0};
  for(const name of ['focus','details','nextAction'])payload[name]=intakeFields[name].value.trim();
  draft.saving=true;intakeForm.querySelector('fieldset').disabled=true;saveIntake.disabled=true;
  intakeStatus.textContent='Saving intake…';
  try{
   const {intake}=await api('match-analysis/link',payload);
   if(intakeDraft===draft)showIntakeRecord(draft,intake);
  }catch(error){
   if(intakeDraft!==draft)return;
   intakeStatus.textContent=error.message+' Reload the intake to see its current link.';
   $('match-analysis-retry').hidden=false;
  }finally{
   if(intakeDraft===draft){draft.saving=false;intakeForm.querySelector('fieldset').disabled=false;saveIntake.disabled=false;}
  }
 });
 $('match-analysis-close').addEventListener('click',()=>{
  if(!canLeaveMatchIntake())return;
  const id=intakeDraft?.messageId;closeMatchIntake();
  ([...$('attention-groups').querySelectorAll('[data-match-message]')].find(button=>button.dataset.matchMessage===id)||$('report-search')).focus();
 });
 $('match-analysis-retry').addEventListener('click',()=>{if(intakeDraft)openMatchIntake(intakeDraft.messageId);});
 $('match-analysis-change').addEventListener('click',()=>{
  const draft=intakeDraft;
  if(profile?.role!=='owner'||!draft?.record||draft.saving)return;
  if(draft.dirty){intakeStatus.textContent='Save your intake changes before changing the linked player.';saveIntake.focus();return;}
  const choices=draft.players.filter(player=>player.id!==draft.record.playerId);
  movePlayer.disabled=false;moveForm.querySelector('[type=submit]').disabled=false;
  movePlayer.replaceChildren(new Option('Choose a different player',''),...choices.map(player=>new Option(player.label,player.id)));
  intakeForm.hidden=true;moveForm.hidden=false;movePlayer.focus();
 });
 $('match-analysis-cancel-move').addEventListener('click',()=>{
  if(!intakeDraft?.record||intakeDraft.saving)return;
  showIntakeRecord(intakeDraft,intakeDraft.record);$('match-analysis-change').focus();
 });
 moveForm.addEventListener('submit',async event=>{
  event.preventDefault();
  const draft=intakeDraft;
  if(profile?.role!=='owner'||!draft?.record||draft.saving||moveForm.hidden)return;
  const from=draft.players.find(player=>player.id===draft.record.playerId);
  const to=draft.players.find(player=>player.id===movePlayer.value);
  if(!from||!to||from.id===to.id||!confirm('Move this inquiry from '+from.label+' to '+to.label+'?'))return;
  draft.saving=true;movePlayer.disabled=true;moveForm.querySelector('[type=submit]').disabled=true;
  intakeStatus.textContent='Moving inquiry…';
  try{
   const {intake}=await api('match-analysis/move',{messageId:draft.record.messageId,fromPlayerId:from.id,playerId:to.id,version:draft.record.version});
   if(intakeDraft===draft){showIntakeRecord(draft,intake);$('match-analysis-card').focus();}
  }catch(error){
   if(intakeDraft===draft){intakeStatus.textContent=error.message;$('match-analysis-retry').hidden=false;}
  }finally{
   if(intakeDraft===draft){draft.saving=false;movePlayer.disabled=false;moveForm.querySelector('[type=submit]').disabled=false;}
  }
 });
 $('match-analysis-card').addEventListener('click',()=>{
  const player=intakeDraft?.players?.find(item=>item.id===intakeDraft.record?.playerId);
  if(!player)return;
  go('profiles');
  if(tab==='profiles')window.CoachProfiles.openIntakePlayer(player);
 });
 window.addEventListener('coach:review-match-intake',event=>{
  if(!canUseMatchIntake()||tab!=='profiles')return;
  go('attention',false,null,{reportView:'open'});openMatchIntake(event.detail.messageId);
 });
 function reportRouteId(item){
  // The first half identifies the record. Keep the completion signature with its action.
  const token=/^([\w-]{43})\.[\w-]{43}$/.exec(item.completionToken||'');
  if(token)return token[1];
  return data?.personalInquiryInbox&&/^[a-f0-9]{10,32}$/.test(item.key)?item.key:'';
 }
 function clearAttention(keepView=false){
  $('mail-delivery-alert').hidden=true;$('mail-delivery-alert').textContent='';
  if(!keepView)closeMatchIntake();
  $('roster-visit-payments').replaceChildren();
  followupRequest++;$('owner-family-followups').hidden=true;$('family-followup-state').textContent='';$('family-followup-items').replaceChildren();
  attentionRequest++;attentionRunning=false;attentionTime=0;reportGroups.clear();pendingReports.clear();
  if(!keepView){reportView='open';reviewFilter='all';}
  $('home-registration-review').hidden=true;$('home-registration-review').textContent='Review registration follow-ups';$('roster-review-list').replaceChildren();$('roster-review-type').replaceChildren();
  if(!keepView){reportKind='all';reportItem='';}reportSaved='';$('report-search').value='';
  $('home-report-shortcuts').hidden=true;$('home-report-shortcuts').replaceChildren();
  $('home-mail-summary').hidden=true;$('home-mail-summary').textContent='Review inbox';updateHomeAttention();
  historySearch++;$('automation-history').open=false;$('automation-history').hidden=true;$('automation-history-query').value='';$('automation-history-results').replaceChildren();
  $('owner-workflow-panel').open=false;$('owner-workflow-panel').hidden=true;$('owner-workflow-content').replaceChildren();
  for(const id of ['attention-status','attention-groups','report-filters'])$(id).replaceChildren();
 }
 function renderHomeReportShortcuts(){
  const list=$('home-report-shortcuts'),summary=$('home-mail-summary'),remaining=[];
  const focused=list.contains(document.activeElement)?document.activeElement:null;
  const cards=[];
  for(const [kind,group] of reportGroups){
   if(!group.liveOK||!group.historyOK){
    if(group.finished)remaining.push({kind,label:categories[kind]+' unavailable'});
    continue;
   }
   const open=[...group.rows.values()].filter(item=>!item.completed&&(item.category||kind)===kind);
   if(!open.length)continue;
   if(cards.length===2){remaining.push({kind,label:categories[kind]+' ('+open.length+')'});continue;}
   const latest=open.reduce((a,b)=>String(b.date||'')>String(a.date||'')?b:a);
   const card=node('div','','home-report-card'),label=kind==='payments'?'Payment emails':categories[kind];
   const category=node('a','','home-report-category');
   category.href='#view=reports&filter='+kind;category.dataset.kind=kind;category.tabIndex=0;
   category.setAttribute('aria-label','View all '+label.toLowerCase()+', '+open.length+' open');
   category.append(node('strong',label),node('span',String(open.length),'report-count'));
   const id=reportRouteId(latest);
   const subject=node(id?'a':'span','','home-report-subject');
   subject.append(node('span',latest.title||'Untitled report item'));
   if(id){
    subject.href=category.hash+'&item='+id;subject.dataset.kind=kind;subject.dataset.item=id;subject.tabIndex=0;
    subject.setAttribute('aria-label','Open '+subject.textContent+' in Reports');
   }
   card.append(category,subject);cards.push(card);
  }
  list.replaceChildren(...cards);list.hidden=!cards.length;
  if(focused){
   const targets=Array.from(list.querySelectorAll('a'));
   const next=targets.find(link=>link.hash===focused.hash)||targets.find(link=>link.dataset.kind===focused.dataset.kind);
   next?.focus({preventScroll:true});
  }
  summary.hidden=!remaining.length;
  summary.dataset.kind=remaining.length===1?remaining[0].kind:'all';
  summary.textContent=remaining.length===1?'Open report · '+remaining[0].label:['Review inbox',...remaining.map(item=>item.label)].join(' · ');
  updateHomeAttention();
 }
 function renderReports(){
  const completed=reportView==='completed',query=$('report-search').value.trim().toLowerCase();
  renderHomeReportShortcuts();
  if(tab!=='attention'||reportView==='roster')return;
  const back=$('report-item-back');
  back.hidden=!reportItem;
  $('report-search').parentElement.hidden=!!reportItem;
  if(reportItem){
   back.href='#view=reports&filter='+reportKind;
   back.textContent='← All '+(reportKind==='payments'?'payment emails':categories[reportKind].toLowerCase());
  }
  const rows=[],problems=[];
  for(const [kind,group] of reportGroups){
   if(reportItem&&kind!==reportKind)continue;
   for(const item of group.rows.values()){
    if(reportItem ? reportRouteId(item)===reportItem : !!item.completed===completed)rows.push({kind,item});
   }
   if(group.finished&&(!group.historyOK||(!completed&&!group.liveOK)))problems.push(categories[kind]);
  }
  const filters=$('report-filters'),refocusFilter=filters.contains(document.activeElement);
  filters.replaceChildren();
  for(const [key,label] of [['all','Club items'],...[...reportGroups.keys(),...(profile.role==='owner'&&reportGroups.has('inquiries')?['advertising']:[])].map(k=>[k,categories[k]])]){
   const b=node('button',label,'report-filter');b.type='button';b.setAttribute('aria-pressed',String(reportKind===key));
   if(key!=='all'){
    const groups=key==='advertising'?[reportGroups.get('inquiries'),reportGroups.get('other')].filter(Boolean):[reportGroups.get(key)],ready=groups.every(group=>group.historyOK&&(completed||group.liveOK));
    const count=rows.filter(r=>(r.item.category||r.kind)===key).length;
    if(!count&&key!==reportKind)continue;
    b.append(node('span',ready?String(count):'…','report-total'));
   }
   b.addEventListener('click',()=>{reportKind=key;renderReports();publishCoachContext();});filters.append(b);
  }
  filters.hidden=!!reportItem||filters.childElementCount<=1;
  if(refocusFilter&&!filters.hidden)filters.querySelector('[aria-pressed="true"]')?.focus({preventScroll:true});
  const visible=reportItem?rows.filter(({kind,item})=>(item.category||kind)===reportKind):rows.filter(({kind,item})=>(reportKind==='all'?item.category!=='advertising':reportKind===(item.category||kind))&&[categories[kind],reportLabel(kind,item),item.title,item.status,item.date,item.context,profile.familyAccess?item.inquiryNote:''].join(' ').toLowerCase().includes(query));
  const sortDate=item=>completed?(item.completedAt||item.date||''):(item.date||'');
  visible.sort((a,b)=>sortDate(b.item).localeCompare(sortDate(a.item))||a.item.title.localeCompare(b.item.title));
  const list=$('attention-groups'),focused=document.activeElement;
  const focusedKey=list.contains(focused)?focused.closest('.report-row')?.dataset.item:'';
  list.replaceChildren();
  for(const {kind,item} of visible){
   const row=node('div','','report-row');
   row.dataset.item=item.completionToken||item.key;
   const action=node('button',item.completed?'Reopen':'Complete','report-action');
   action.type='button';action.title=item.completed?'Reopen':'Mark complete';action.setAttribute('aria-label',action.title+': '+item.title);
   const group=reportGroups.get(kind);
   action.disabled=!group.finished||!group.liveOK||!group.historyOK||pendingReports.has(item.completionToken);action.addEventListener('click',()=>saveReport(kind,item));
   const info=node('div','','report-info'),category=node('span',reportLabel(kind,item),'report-tag report-'+kind);
   const link=node(data.personalInquiryInbox||item.href?'a':'strong',item.title,'report-subject');
   if(data.personalInquiryInbox){link.href=location.pathname.replace(/\/$/,'')+'/api/coach-inquiry/'+encodeURIComponent(item.key);}
   else if(item.href){link.href=item.href;if(new URL(link.href).hostname!=='mail.google.com')link.target='_blank';link.rel='noopener noreferrer';}
   if(reportItem&&link.tagName==='STRONG')link.tabIndex=-1;
   info.append(link,node('small',reportItem&&item.completed?'Completed':item.reopened?'Reopened for review':item.status));
   if(profile.familyAccess&&item.context)info.append(node('small',item.context));
   if(data.nativeLedgerLive&&profile.role==='owner'){
    const account=recordKey(item.familyId)?'family-'+item.familyId:recordKey(item.playerId)?'player-'+item.playerId:'';
    const receipt=confirmedReceiptHref(account,item.paymentId);
    if(receipt&&canViewBooks())info.append(queueLink(item.fullyAllocated?'View receipt':'Review allocation',receipt,reportRouteId(item)));
    else if(recordKey(item.bookingId))info.append(queueLink('View booking','#view=ledger&booking='+item.bookingId,reportRouteId(item)));
   }
   if(profile.familyAccess&&kind==='inquiries'&&item.inquiryNote){
    const note=node('div');
    note.append(node('small','Studio inquiry note (review) · '+item.inquiryNote));
    info.append(note);
   }
   const messageId=item.messageId||(data.personalInquiryInbox?item.key:'');
   if(canUseMatchIntake()&&kind==='inquiries'&&/^[a-f0-9]{10,32}$/.test(messageId)&&/^(?:re:\s*)*(?:video analysis|match observation) pilot inquiry$/i.test(item.title.trim())){
    const intake=node('button','Match Analysis intake','secondary match-intake-trigger');
    intake.type='button';intake.dataset.matchMessage=messageId;intake.onclick=()=>openMatchIntake(messageId);info.append(intake);
   }
   const date=node('time',item.date||'');
   if(/^\d{4}-\d{2}-\d{2}$/.test(item.date||'')){
    date.dateTime=item.date;date.textContent=dateWithYearFormat.format(new Date(item.date+'T12:00:00Z'));
   }
   if(item.completedAt)date.title='Completed '+completedDateFormat.format(new Date(item.completedAt));
   row.append(category,info,date);if(item.completionToken)row.append(action);list.append(row);
   if(focusedKey===row.dataset.item){
    const next=focused.classList.contains('report-action')?action:focused.matches('[data-match-message]')?info.querySelector('[data-match-message]'):link;
    if(next?.isConnected&&!next.disabled)next.focus({preventScroll:true});
   }
  }
  focusQueueItem();
  const checking=reportItem?!(reportGroups.get(reportKind)?.finished??!!attentionTime):attentionRunning;
  if(!visible.length&&!checking){
   const empty=node('div','','report-empty');
   empty.append(node('p',reportItem?'This report item is unavailable.':problems.length?'No matching items in the available results.':query?'No reports match your search.':completed?'No completed reports here yet.':'Nothing to review.'));
   if(query&&!reportItem){
    const clear=node('button','Clear search','secondary');clear.type='button';
    clear.onclick=()=>{$('report-search').value='';renderReports();$('report-search').focus();};empty.append(clear);
   }
   list.append(empty);
  }
  $('attention-refresh').disabled=attentionRunning||pendingReports.size>0;
  const status=$('attention-status');
  status.dataset.loading=String(checking);
  status.textContent=[reportSaved,checking?(visible.length?'Updating reports…':'Checking reports…'):problems.length?'Couldn’t update '+problems.join(', ')+'. Refresh to retry.':''].filter(Boolean).join(' ');
 }
 async function saveReport(kind,item){
  const request=attentionRequest,token=item.completionToken,completed=!item.completed;
  if(pendingReports.has(token))return;
  const source=location.hash;
  const fromOverview=completed&&history.state?.fromOverviewReport===true&&reportKind===kind&&reportItem===reportRouteId(item);
  const failure='Could not save that report change. Please try again.';
  let saved=false;
  pendingReports.add(token);reportSaved='';renderReports();
  try{
   const result=await api('needs-attention/'+kind,{completionToken:token,receipt:item.receipt,completed});
   if(request!==attentionRequest)return;
   if(result.completed!==completed)throw Error('Report change was not confirmed.');
   Object.assign(item,{completed,reopened:!completed,completedAt:result.completedAt||null});
   reportSaved=completed?'Moved to completed.':'Moved to inbox.';
   saved=true;
   if($('global-error').textContent===failure){$('global-error').hidden=true;$('global-error').textContent='';}
  }catch{if(request===attentionRequest)notice(failure,true);}
  if(request!==attentionRequest)return;
  pendingReports.delete(token);renderReports();
  if(tab!=='attention'||location.hash!==source||reportView==='roster')return;
  if(saved&&fromOverview&&history.state?.fromOverviewReport===true){
   window.addEventListener('popstate',()=>{
    if(tab!=='home')return;
    const cards=$('home-report-shortcuts');
    const next=cards.querySelector('a.home-report-subject[data-kind="'+kind+'"]')||cards.querySelector('a')||$('page-title');
    next.focus();
   },{once:true});
   history.back();
  }else{
   const next=$('attention-groups').querySelector('button:not(:disabled)')||$(reportView==='completed'?'report-completed':'report-open');
   next.focus();
  }
 }
 function ownerReviewControls(controls){
  const panel=document.createElement('section');panel.className='owner-review-tools';
  const section=(title,count)=>{
   const d=document.createElement('details');d.append(node('summary',title+' · '+count));panel.append(d);return d;
  };
  const source=(text,href)=>{
   const a=node('a',text);a.href=href;a.target='_blank';a.rel='noopener noreferrer';return a;
  };
  const option=(label,value)=>{const o=node('option',label);o.value=value;return o;};
  function saveButton(parent,text,command){
   const b=node('button',text,'secondary'),feedback=node('span','');b.type='button';feedback.setAttribute('role','status');
   b.onclick=async()=>{
    const payload=command();if(!payload)return;
    b.disabled=true;feedback.textContent='Saving…';
    try{await api('owner-review-decision',payload);await renderOwnerWorkflow();}
    catch{feedback.textContent='Could not save. Reopen the report to check the latest records.';b.disabled=false;}
   };
   parent.append(b,feedback);
  }
  const payments=section('Historical payment notices',controls.payments.filter(p=>p.value==='review').length+' open');
  for(const row of controls.payments){
   const block=document.createElement('fieldset');block.append(node('legend',[row.date,row.amount==null?'Amount unknown':cadFormat.format(row.amount)].filter(Boolean).join(' · ')));
   block.append(source('Original Gmail notice',row.link));
   const choice=document.createElement('select');choice.setAttribute('aria-label','Decision for notice '+row.id);
   for(const [value,label] of [['review','Keep in review'],['link','Link existing receipt'],['accounted','Already accounted for']])choice.append(option(label,value));
   choice.value=row.value;block.append(choice);
   const receipt=document.createElement('select');receipt.setAttribute('aria-label','Verified Interac receipt');receipt.append(option('Choose a receipt',''));
   for(const r of controls.receipts.filter(r=>row.amount==null||r.amount===row.amount))receipt.append(option(r.label,r.id));
   receipt.value=row.receiptId||'';receipt.hidden=choice.value!=='link';choice.onchange=()=>{receipt.hidden=choice.value!=='link';};block.append(receipt);
   const current=controls.receipts.find(r=>r.id===row.receiptId);if(current)block.append(source('Linked receipt',current.link));
   saveButton(block,'Save decision',()=>{
    if(choice.value==='link'&&!receipt.value){receipt.focus();return null;}
    return {kind:'payment',id:row.id,value:choice.value,receiptId:choice.value==='link'?receipt.value:null,revision:row.revision};
   });payments.append(block);
  }
  const camps=section('Camp cancellations',controls.camps.length);
  for(const row of controls.camps){
   const block=document.createElement('fieldset');block.append(node('legend',row.name),source('Cancelled booking',row.link),node('p',row.active+' active roster dates'+(row.confirmed?' · Registration confirmed':'')));
   const checks=[];
   for(const date of row.dates){
    const label=document.createElement('label'),input=document.createElement('input');input.type='checkbox';input.value=date;input.checked=row.selected.includes(date);
    label.append(input,document.createTextNode(date+' afternoon'));block.append(label);checks.push(input);
   }
   if(row.selected.length)block.append(node('p','Requested afternoons: '+row.selected.join(', ')));
   if(checks.length){
    block.append(node('p','Save the family’s requested dates here before placing a replacement booking.'));
    saveButton(block,'Save requested afternoons',()=>{
     const value=checks.filter(c=>c.checked).map(c=>c.value);if(!value.length){checks[0].focus();return null;}
     return {kind:'camp',id:row.id,value,revision:row.revision};
    });
   }
   camps.append(block);
  }
  const tests=section('Test records and cleanup preview',controls.tests.length);
  tests.append(node('p','Use SS-TEST- followed by a run name in a new test family’s name to mark it automatically. Each linked record below shares its family’s test ID.'));
  const labels={families:'Family',players:'Player',bookings:'Booking',attendance:'Attendance',draftLog:'Email review'};
  for(const row of controls.tests){
   const block=document.createElement('fieldset');block.append(node('legend',row.name),node('p',row.runId+' · '+(row.marked?'Excluded from owner operations totals':'Included in owner operations totals')));
   const list=document.createElement('ul');
   for(const r of row.records){const li=document.createElement('li');li.append(source(labels[r.table]+' · '+r.label,r.link));list.append(li);}block.append(list);
   saveButton(block,row.marked?'Remove test marker':'Mark as test',()=>({kind:'test',id:row.id,value:row.marked?'unmarked':'marked',revision:row.revision}));tests.append(block);
  }
  return panel;
 }
 function campAdPayments(rows){
  const detail=node('details'),cad=new Intl.NumberFormat('en-CA',{style:'currency',currency:'CAD'});
  const paid=rows.filter(row=>row.state==='Paid');
  detail.append(node('summary','Camp ad payments · '+paid.length+' fully paid of '+rows.length+' tagged'),
   node('p','By registration date in Vancouver. Tags identify the ad link used. Only verified allocations count. Refunds reduce totals.','small'));
  if(!rows.length)detail.append(node('p','No matching tagged camp registrations yet.'));
  for(const channel of new Set(rows.map(row=>row.channel))){
   const entries=rows.filter(row=>row.channel===channel);
   const total=entries.reduce((sum,row)=>sum+Math.round((row.net||0)*100),0);
   detail.append(node('h4',channel+' · '+entries.filter(row=>row.state==='Paid').length+' fully paid · '+cad.format(total/100)+' net applied'));
   for(const row of entries){
    const block=node('details'),amount=row.net==null?'':' · '+cad.format(row.net)+' of '+cad.format(row.fee);
    block.append(node('summary',row.registered+' · '+row.kind+' · '+row.state+amount),
     node('p','Campaign '+row.campaign+' · Ad '+row.ad,'small'));
    if(/^rec[A-Za-z0-9]{14}$/.test(row.booking)){
     const link=node('a','Open booking '+row.reference);
     link.href='#view=books&balance=booking-'+row.booking;
     block.append(link);
    }else block.append(node('p',row.reference+' · Check registration and booking links.'));
    for(const receipt of row.receipts){
     const href=confirmedReceiptHref('family-'+row.family,receipt.id);
     if(!href)continue;
     const link=node('a',receipt.date+' · '+receipt.method+' · '+cad.format(receipt.amount)+' applied');
     link.href=href;
     const p=node('p');p.append(link);block.append(p);
    }
    detail.append(block);
   }
  }
  return detail;
 }
 let workflowLoading=false;
 async function renderOwnerWorkflow(){
  const pane=$('owner-workflow-panel'),content=$('owner-workflow-content');if(!pane.open||data?.independentAcademy||profile?.role!=='owner'||workflowLoading)return;
  const seq=generation;workflowLoading=true;content.textContent='Checking the ledger, club mailbox and session roster…';
  try{const data=await api('owner-workflows');if(seq!==generation||profile?.role!=='owner')return;content.replaceChildren();
   const close=document.createElement('details'),heading=document.createElement('summary'),rows=data.closeout;
   heading.textContent='Close out session'+(Array.isArray(rows)?' · '+rows.length+' to review':'');close.append(heading);
   for(const row of rows||[]){
    const p=document.createElement('p'),a=document.createElement('a');
    a.href=row.link;a.textContent=[row.date,row.title].filter(Boolean).join(' · ');a.target='_blank';a.rel='noopener noreferrer';
    p.append(a,document.createTextNode(' — '+row.action));close.append(p);
   }
   if(!rows?.length)close.append(node('p',rows?'No open items for recent visits or charges missing a family.':'Session check unavailable.'));
   const release=node('p','Last successful website release · '),r=data.pagesRelease;
   if(r){
    const link=node('a',new Intl.DateTimeFormat('en-CA',{dateStyle:'medium',timeStyle:'short',timeZone:'America/Vancouver'}).format(new Date(r.finished))+' Vancouver · '+r.revision.slice(0,7));
    link.href='https://github.com/starsoccervancouver/Star-Soccer/actions/runs/'+r.id;link.target='_blank';link.rel='noopener noreferrer';release.append(link);
   }else release.append(document.createTextNode('Unavailable'));
   if(Array.isArray(data.campAds))content.append(campAdPayments(data.campAds));
   content.append(close,release);if(data.reviewControls)content.append(ownerReviewControls(data.reviewControls));
   if(/^[0-9a-f]{40}$/.test(data.coachRevision||'')){
    const build=node('p','Fieldesk running revision · '),link=node('a',data.coachRevision.slice(0,7));
    link.href='https://github.com/starsoccervancouver/Star-Soccer/commit/'+data.coachRevision;
    link.target='_blank';link.rel='noopener noreferrer';build.append(link);content.append(build);
   }
   const links=document.createElement('details'),title=document.createElement('summary');
   title.textContent='Calendar event links';links.append(title);
   for(const row of data.calendarLinks||[]){
    const p=document.createElement('p'),session=document.createElement('a');
    session.href='#view=plan&session='+encodeURIComponent(row.sessionId)+'&section=attendance';
    session.textContent=[row.date,row.time,row.venue].filter(Boolean).join(' · ');session.target='_blank';session.rel='noopener noreferrer';
    p.append(session,document.createTextNode(' — '+row.status));
    if(row.eventId){const code=document.createElement('code');code.textContent=row.eventId;p.append(document.createElement('br'),code);}
    links.append(p);
   }
   if(!data.calendarLinks?.length)links.append(document.createTextNode('No session links were returned.'));
   content.append(links);
   for(const name of ['Registrations','Payments','Sessions','Coach pay','Winter camp','Attribution']){
    const detail=document.createElement('details'),head=document.createElement('summary'),items=data.items.filter(i=>i.group===name);head.textContent=name+' · '+items.length+' to review';detail.append(head);
    for(const l of data.lines.filter(i=>i.group===name)){const p=document.createElement('p');p.textContent=l.text;detail.append(p);}
    for(const i of items){const p=document.createElement('p'),a=document.createElement('a');a.href=i.link;a.textContent=i.title;a.target='_blank';a.rel='noopener noreferrer';p.append(a,document.createTextNode(' — '+i.action));detail.append(p);}
    content.append(detail);
   }
  }catch{if(seq===generation)content.textContent='The operations report could not be read. Refresh to retry.';}finally{workflowLoading=false;}
 }
 $('owner-workflow-panel').addEventListener('toggle',renderOwnerWorkflow);
 async function loadAttention(force=false){
  if(data?.independentAcademy)return;
  if(tab==='attention'&&profile?.role==='owner'&&!attentionRunning)mailStatus();
  $('owner-workflow-panel').hidden=profile?.role!=='owner';if(force)renderOwnerWorkflow();
  if(!profile?.familyAccess&&!data?.personalInquiryInbox)return;
  if(attentionRunning||pendingReports.size||!force&&Date.now()-attentionTime<90000){
   if(tab==='attention')renderReports();
   return;
  }
  const request=++attentionRequest;attentionRunning=true;reportSaved='';
  for(const kind of ['inquiries','registrations','payments','other']){
   const allowed=data.personalInquiryInbox?kind==='inquiries':kind!=='other'||profile.role==='owner';
   if(!allowed){reportGroups.delete(kind);continue;}
   const group=reportGroups.get(kind);
   if(group)group.finished=false;
   else reportGroups.set(kind,{rows:new Map(),liveOK:false,historyOK:false,finished:false});
  }
  renderReports();
  async function readPages(kind,history,collect,firstPage){
   let cursor='';const seen=new Set();
   do{
    if(seen.has(cursor))throw Error('Repeated report page');seen.add(cursor);
    const page=firstPage??await api('needs-attention/'+kind,history?{cursor,history:true}:{cursor});
    firstPage=undefined;
    if(request!==attentionRequest)return;
    collect(page);cursor=page.next;
   }while(cursor);
  }
  await Promise.all([...reportGroups].map(async([kind,group])=>{
   const latest=new Map(),resolved=new Set(),rows=new Map();
   let liveOK=false,historyOK=false,denied=false,firstHistory;
   try{
    await readPages(kind,false,page=>{
     for(const item of page.items){
      const key=kind==='other'?item.completionToken||item.messageId||item.key:item.key;
      const previous=latest.get(key);
      if(!previous||String(item.date||'')>String(previous.date||'')||item.date===previous.date&&String(item.messageId)>String(previous.messageId))latest.set(key,item);
     }
     for(const key of page.resolved)resolved.add(key);
     if(!page.next)firstHistory=page.firstHistory;
    });
    if(request!==attentionRequest)return;
    for(const item of latest.values())if(!resolved.has(item.key))rows.set(item.completionToken||item.key,item);
    liveOK=true;
   }catch(error){denied=error.status===403;}
   if(request!==attentionRequest)return;
   if(!denied&&firstHistory!==null)try{
    await readPages(kind,true,page=>{
     for(const record of page.items){
      const live=rows.get(record.completionToken);
      const note=record.messageId&&record.messageId===live?.messageId&&record.inquiryNote;
      rows.set(record.completionToken,live?{...live,completed:record.completed,reopened:record.reopened,completedAt:record.completedAt,
       ...(!live.inquiryNote&&note?{inquiryNote:note}:{})}:record);
     }
    },firstHistory);
    historyOK=true;
   }catch(error){denied=error.status===403;}
   if(request!==attentionRequest)return;
   if(denied)group.rows.clear();
   else if((liveOK&&historyOK)||!group.rows.size)group.rows=rows;
   Object.assign(group,{liveOK,historyOK,finished:true});renderReports();
  }));
  if(request===attentionRequest){attentionRunning=false;attentionTime=Date.now();renderReports();}
 }
 function reviewTypes(){
  const options=[['all','All reviews'],['attendance','Unfinished attendance'],['observations','Coaching observations']];
  if(full())options.push(['details','Roster details']);
  if(profile?.role==='owner'&&data?.familyFollowupsAvailable)options.push(['registrations','Registration follow-ups']);
  return options;
 }
 function renderRosterReviews(){
  const select=$('roster-review-type');
  select.replaceChildren(...reviewTypes().map(([key,label])=>new Option(label,key)));select.value=reviewFilter;
  const list=$('roster-review-list');list.replaceChildren();
  const {attendance,due,details:allDetails}=rosterReviews(true),show=type=>reviewFilter==='all'||reviewFilter===type;
  const activeDetails=allDetails.filter(item=>!item.snoozed),snoozedCount=allDetails.length-activeDetails.length;
  const toggle=$('roster-show-snoozed');
  if(!snoozedCount)toggle.checked=false;
  $('roster-snooze-toggle').hidden=!snoozedCount;
  $('roster-snoozed-count').textContent=String(snoozedCount);
  const details=toggle.checked?allDetails:activeDetails;
  const section=label=>{const el=node('section','','roster-review-section');el.append(node('h3',label));list.append(el);return el;};
  const sessionLabel=s=>[day(s.date),s.time,s.location].filter(Boolean).join(' · ');
  if(show('attendance')&&attendance.length){
   const block=section('Mark expected players');
   for(const {session,player} of attendance){
    const row=node('div','','roster-issue'),info=node('div'),choices=node('div','','review-choices');
    info.append(node('strong',player.name),node('p',[session.label,sessionLabel(session),'Attendance not marked'].filter(Boolean).join(' · '),'small'));
    if(recordKey(player.attendanceId))info.append(queueLink('Open attendance','#view=plan&session='+session.id+'&section=attendance&seat='+player.attendanceId,player.attendanceId));
    for(const [label,status] of [['Attended','Present'],['Absent','Absent']]){
     const button=node('button',label,'secondary');button.type='button';button.disabled=data.attendanceWritesEnabled===false||attendancePending.has(session.id+'|'+player.attendanceId);
     button.onclick=async()=>{
      for(const b of choices.children)b.disabled=true;
      const filter=reviewFilter,saved=await markAttendance(player,status,session);
      if(row.isConnected)for(const b of choices.children)b.disabled=data?.attendanceWritesEnabled===false;
      if(saved?.status==='Present'&&canViewBooks()&&tab==='attention'&&reportView==='roster'&&reviewFilter===filter)reviewVisitPayment($('roster-visit-payments'),player,session);
     };
     choices.append(button);
    }
    row.append(info,choices);block.append(row);
   }
  }
  if(show('observations')&&due.length){
   const block=section('Coaching observations');
   for(const n of due){
    const s=data.sessions.find(row=>row.id===n.session_id);
    block.append(homeAction('Review observation · '+(n.player_id?playerName(n.player_id):s.label),'Due '+day(n.review_date)+' · '+(n.body||n.category||'Session observation'),()=>reviewDueNote(n)));
   }
  }
  if(show('details')&&details.length){
   const block=section('Fix roster details');
   for(const {reason,explanation,action,session,names,keys,snoozed} of details){
    const row=node('div','','roster-issue'),info=node('div');
    info.append(node('strong',reason),node('p',[...names].filter(Boolean).join(' · ')||session.label,'small'));
    info.append(node('p',[session.label,sessionLabel(session)].filter(Boolean).join(' · '),'small'));
    if(explanation)info.append(node('p',explanation,'small'));
    const link=rosterDetailsLink(action,session,[...keys][0]);
    row.append(info);
    if(profile.role==='owner'&&keys.size){
     const button=node('button',snoozed?'Restore to review':'Snooze','snooze-action'),actions=node('div','','roster-issue-actions');
     if(snoozed)info.append(node('span','Snoozed','snooze-state'));
     else{const clock=node('span','','snooze-clock');clock.setAttribute('aria-hidden','true');button.prepend(clock);}
     button.type='button';button.addEventListener('click',()=>snoozeReviews([...keys],!snoozed));actions.append(link,button);row.append(actions);
    }else row.append(link);
    block.append(row);
   }
  }
  const visibleKeys=activeDetails.flatMap(item=>[...item.keys]);
  $('roster-snooze-tools').hidden=profile.role!=='owner'||!show('details')||(!snoozedCount&&!visibleKeys.length);
  $('roster-snooze-visible').hidden=!visibleKeys.length;
  $('roster-snooze-visible').onclick=()=>snoozeReviews(visibleKeys,true);
  const registrations=show('registrations')&&profile.role==='owner'&&data.familyFollowupsAvailable;
  $('owner-family-followups').hidden=!registrations;
  if(!list.children.length&&!registrations)list.append(empty('No items to review here.'));
  focusQueueItem();
 }
 function reviewVisitPayment(host,player,session){
  const flow=generation,card=node('section','','visit-payment'),heading=node('h3',player.name),status=node('p','','visit-status'),actions=node('div','','review-choices');
  const active=()=>card.isConnected&&flow===generation&&canViewBooks();
  const key=player.attendanceId;
  for(const previous of host.children)if(previous.dataset.visit===key){previous.remove();break;}
  card.dataset.visit=key;heading.tabIndex=-1;status.setAttribute('role','status');
  card.setAttribute('aria-label','Session payment for '+player.name);
  card.append(heading,node('p',['Attended',familyDate(session.date),session.time].filter(Boolean).join(' · '),'small'),status,actions);
  host.insertBefore(card,host.querySelector('.visit-payment'));
  if(!document.activeElement?.closest('#roster .visit-receipt')){
   heading.focus({preventScroll:true});card.scrollIntoView({block:'nearest'});
  }
  let balance,receiptMessage='';
  function button(label,run,primary=false){
   const b=node('button',label,primary?'':'secondary');b.type='button';b.onclick=run;actions.append(b);return b;
  }
  function finish(){card.remove();}
  function showBalance(){
   actions.replaceChildren();
   const messages={paid:'Already paid for this session.',package:'Covered by a pass or package. No separate session charge.',
    'no-charge':'No charge for this session.',
    review:'The ledger could not confirm a charge for this session.',pending:'A payment for this account is being checked.'};
   const shared=balance.state==='shared',due=shared||balance.state==='due',owed=due?familyMoney(balance.dueCents/100):'';
   const label=shared?owed+' owing across this booking.':due?owed+' still owing.':messages[balance.state]||messages.review;
   status.textContent=[receiptMessage,label].filter(Boolean).join(' ');
   if(due&&!receiptMessage&&canRecordPayment()){
    button(shared?'Record booking payment':'Paid',enterReceipt,true);
    button('Still owing',()=>{notice(player.name+' · '+owed+' still owing.');finish();});
   }else{
    if(['pending','review'].includes(balance.state))button('Check balance',check);
    button('Done',finish);
   }
  }
  async function check(){
   actions.replaceChildren();status.textContent=[receiptMessage,'Checking the session balance…'].filter(Boolean).join(' ');
   const checking=paymentsAwaitingBalance();
   try{
    balance=await api('review-visit-balance',{attendanceId:key,sessionId:session.id,playerId:player.playerId});
    if(flow!==generation||!canViewBooks())return;
    finishBalanceCheck(checking,balance);
    if(!active())return;
    showBalance();
   }catch(error){
    if(!active())return;
    if(error.code==='ACCESS_DENIED'){hideRestrictedBooks();return;}
    status.textContent=[receiptMessage,'Could not check this session’s balance.'].filter(Boolean).join(' ');button('Try again',check);button('Done',finish);
   }
  }
  function enterReceipt(){
   if(!canRecordPayment())return;
   actions.replaceChildren();
   const form=$('visit-receipt-template').content.firstElementChild.cloneNode(true),fields=form.elements;
   const reference=fields.namedItem('reference'),transferFields=form.querySelector('.visit-interac'),transfer=fields.namedItem('transfer');
   const amount=fields.namedItem('amount'),date=fields.namedItem('received'),payer=balance.familyId||balance.playerId;
   amount.max=(balance.dueCents/100).toFixed(2);amount.value=balance.state==='shared'?'':amount.max;date.max=date.value=today();
   actions.append(form);
   fields.namedItem('back').onclick=showBalance;
   transfer.onclick=()=>{transfer.setAttribute('aria-expanded','true');transferFields.hidden=reference.disabled=false;reference.focus();};
   fields.namedItem('cash').onclick=()=>{
    transfer.setAttribute('aria-expanded','false');transferFields.hidden=reference.disabled=true;
    record('Cash');
   };
   form.onsubmit=event=>{event.preventDefault();if(!reference.disabled)record('E-transfer');};
   function record(method){
    if(!form.isConnected||!canRecordPayment()||!form.reportValidity())return;
    const command={id:crypto.randomUUID(),...(balance.familyId?{familyId:balance.familyId}:{playerId:balance.playerId}),
     date:date.value,method,reference:method==='Cash'?'':reference.value.trim().toUpperCase(),
     items:[{bookingId:balance.bookingId,dueCents:balance.dueCents,applyCents:Math.round(amount.valueAsNumber*100)}]};
    save(command);
   }
   async function save(command){
    actions.replaceChildren();status.textContent='Saving payment…';
    const expectedDueCents=Number.isSafeInteger(balance.payerDueCents)?balance.payerDueCents-command.items[0].applyCents:undefined;
    const result=await submitBookingPayment(command,payer,balance.payerName||player.name,{inline:true,expectedDueCents});
    if(!active())return;
    if(!result){receiptMessage='Checking the previous payment.';await check();return;}
    if(result.saved){
     receiptMessage=familyMoney(command.items[0].applyCents/100)+' recorded by '+command.method.toLowerCase()+'.';
     const remaining=result.snapshot?.rows.find(row=>row.bookingId===balance.bookingId&&row.playerId===player.playerId&&sessionDue(row));
     if(remaining){balance={...balance,dueCents:Math.round(remaining.amountDue*100)};showBalance();}
     else await check();
    }else if(result.retry){
     status.textContent='Payment confirmation is pending.';button('Retry same payment',()=>save(command));
    }else{
     status.textContent=result.error;button('Check balance',check);button('Done',finish);
    }
   }
  }
  check();
 }
 let historySearch=0;
 const historyClock=new Intl.DateTimeFormat('en-CA',{timeZone:club.timeZone,year:'numeric',month:'short',
  day:'numeric',hour:'numeric',minute:'2-digit',second:'2-digit',timeZoneName:'short'});
 function historyDuration(ms){
  if(!Number.isSafeInteger(ms)||ms<0)return 'Not recorded';
  if(ms<1000)return 'Under 1 second';
  const seconds=Math.floor(ms/1000);
  return [seconds>=3600?Math.floor(seconds/3600)+' hr':'',seconds>=60?Math.floor(seconds/60)%60+' min':'',
   seconds<3600?seconds%60+' sec':''].filter(Boolean).join(' ');
 }
 function historyNode(tag,text=''){
  const element=document.createElement(tag);
  element.textContent=text;
  return element;
 }
 function historyCard(row,inline,retryPlacement){
  const card=historyNode('article');card.className='record-history-card';
  card.append(historyNode('h3',row.title));
  if(row.timing){
   const times=historyNode('dl');
   for(const item of row.timing.durations){
    times.append(historyNode('dt',item.label),historyNode('dd',historyDuration(item.ms)));
   }
   const detail=historyNode('details'),stamps=historyNode('dl');
   detail.append(historyNode('summary','Event times'));
   for(const item of row.timing.stamps){
    const value=historyNode('dd','Not recorded');
    if(item.at&&Number.isFinite(Date.parse(item.at))){
     const time=historyNode('time',historyClock.format(new Date(item.at)));
     time.dateTime=item.at;value.replaceChildren(time);
    }
    stamps.append(historyNode('dt',item.label),value);
   }
   detail.append(stamps);
   if(row.timing.deposit)detail.append(historyNode('p','Deposit verification is when the ledger recorded the transfer as verified. Bank processing and mailbox label times are unknown.'));
   card.append(times,detail);
  }
  for(const line of row.lines)card.append(historyNode('p',line));
  const links=historyNode('div');links.className='record-history-links';
  if(!inline&&row.retryCampPlacement&&data?.nativeLedgerLive&&data.campPlacementRetryAvailable&&profile?.role==='owner'){
   const retry=historyNode('button','Retry camp placement');
   retry.type='button';
   retry.onclick=()=>{if(retry.isConnected&&!retry.disabled)retryPlacement(row.retryCampPlacement);};
   links.append(retry);
  }
  if(!inline&&data?.nativeLedgerAvailable)for(const target of row.targets||[]){
   if(!/^[a-f0-9]{32}$/.test(target.id))continue;
   const a=historyNode('a','Open '+target.label);
   a.href='#view=ledger&record='+target.id;links.append(a);
  }
  for(const link of row.links){
   if(!/^[a-f0-9]{10,32}$/i.test(link.id))continue;
   const a=historyNode('a',link.label);
   a.href='https://mail.google.com/mail/u/?authuser='+encodeURIComponent(profile.email)+'#all/'+link.id;
   a.target='_blank';a.rel='noopener noreferrer';links.append(a);
  }
  if(links.childElementCount)card.append(links);
  return card;
 }
 async function readHistory(out,input,valid,feedback=''){
  const inline=!!input.kind,identity=generation;
  const active=()=>valid()&&identity===generation&&profile?.role==='owner'&&out.isConnected;
  async function retryPlacement({messageId,reference}){
   if(!active()||out.hasAttribute('aria-busy'))return;
   out.textContent='Checking this registration and its roster spots…';
   out.setAttribute('aria-busy','true');
   let message;
   try{
    const {status}=await api('gmail-sync/retry-camp-placement',{messageId,reference});
    message=status==='placed'?'Camp placement verified.':status==='already-placed'?'The player was already placed.':
     'Placement still needs review. Check the next action below.';
   }catch(error){
    message=error.code==='REVIEW_CHANGED'?'This registration changed. Check its latest status below.':
     'Placement could not be verified. Check the latest history before trying again.';
   }
   if(active())await readHistory(out,input,valid,message);
  }
  out.textContent='Searching recorded activity…';
  out.setAttribute('aria-busy','true');
  try{
   const result=await api('automation-history',input);
   if(!active())return;
   out.replaceChildren();
   if(!result.total)out.textContent=inline?'No activity linked to this record.':'No matching activity recorded. Try a booking reference, payment reference or message ID.';
   else if(!inline)out.append(historyNode('p','Showing '+result.results.length+' of '+result.total+' matches.'+(result.total>result.results.length?' Refine the search for fewer matches.':'')));
   for(const row of result.results)out.append(historyCard(row,inline,retryPlacement));
  }catch(error){
   if(!active())return;
   if(['OWNER_ONLY','ACCESS_DENIED','SIGN_IN_REQUIRED'].includes(error.code)){out.textContent='Owner access is required to view history.';return;}
   out.textContent='Could not read automation history. ';
   const retry=historyNode('button','Try again');retry.type='button';
   retry.onclick=()=>{if(active())readHistory(out,input,valid);};out.append(retry);
  }finally{
   if(active()){
    if(feedback)out.prepend(historyNode('p',feedback));
    out.removeAttribute('aria-busy');
   }
  }
 }
 function appendRecordHistory(container,kind,id){
  if(profile?.role!=='owner'||!data?.automationHistoryAvailable||!data.nativeLedgerLive||!id)return;
  const detail=historyNode('details'),out=historyNode('div');
  detail.className='record-history';
  out.setAttribute('aria-live','polite');
  detail.append(historyNode('summary',kind==='payments'?'Receipt email history':'Confirmation history'),out);
  let seq=0;
  detail.ontoggle=()=>{
   const current=++seq;
   if(detail.open)readHistory(out,{kind,id},()=>seq===current&&detail.open);
   else out.replaceChildren();
  };
  container.append(detail);
 }
 $('automation-history-form').addEventListener('submit',event=>{
  event.preventDefault();
  if(profile?.role!=='owner')return;
  const seq=++historySearch;
  readHistory($('automation-history-results'),{query:$('automation-history-query').value.trim()},()=>seq===historySearch);
 });
 function hasReportInbox(){
  return !data.independentAcademy&&(profile.familyAccess||data.personalInquiryInbox)&&(!data.nativeLedgerLive||data.attentionAvailable);
 }
 function renderReportPane(){
  $('automation-history').hidden=profile.role!=='owner'||!data?.automationHistoryAvailable;
  if(data.independentAcademy){
   $('owner-workflow-panel').hidden=true;
   $('page-copy').textContent='Check attendance and coaching observations.';
  }
  const roster=reportView==='roster';
  $('report-open').hidden=!hasReportInbox();
  $('report-completed').hidden=!hasReportInbox()||!profile.familyAccess||data.personalInquiryInbox;
  for(const [id,view] of [['report-open','open'],['report-completed','completed'],['report-roster','roster']])$(id).setAttribute('aria-pressed',String(reportView===view));
  $('report-mail').hidden=roster;$('report-roster-panel').hidden=!roster;
  if(roster)renderRosterReviews();else renderReports();
 }
 for(const [id,view] of [['report-open','open'],['report-completed','completed'],['report-roster','roster']]){
  $(id).addEventListener('click',()=>{reportSaved='';go('attention',false,null,{reportView:view,reviewFilter:'all'});});
 }
 $('roster-show-snoozed').addEventListener('change',renderRosterReviews);
 $('roster-review-type').addEventListener('change',event=>openReview(event.target.value));
 $('roster-review-refresh').addEventListener('click',()=>loadDesk(true));
 $('home-registration-review').addEventListener('click',()=>openReview('registrations'));
 $('report-item-back').addEventListener('click',event=>{
  if(event.defaultPrevented||event.button!==0||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
  event.preventDefault();go('attention',false,null,{reportView:'open',reportKind});
  if(!reportItem)$('report-search').focus();
 });
 $('report-search').addEventListener('input',renderReports);
 $('home-report-shortcuts').addEventListener('click',event=>{
  const link=event.target.closest('a');
  if(!link||event.defaultPrevented||event.button!==0||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
  event.preventDefault();$('report-search').value='';
  go('attention',false,null,{reportView:'open',reportKind:link.dataset.kind,reportItem:link.dataset.item||''});
  if(tab!=='attention')return;
  if(link.dataset.item&&location.hash===link.hash)history.replaceState({...history.state,fromOverviewReport:true},'');
  if(!link.dataset.item)$('report-filters').querySelector('[aria-pressed="true"]')?.focus();
 });
 $('home-mail-summary').addEventListener('click',()=>{$('report-search').value='';go('attention',false,null,{reportView:'open',reportKind:$('home-mail-summary').dataset.kind||'all'});});
 $('attention-refresh').addEventListener('click',()=>loadAttention(true));
 let familyRequest = 0;
 const cadFormat=new Intl.NumberFormat('en-CA',{style:'currency',currency:'CAD'});
 const familyMoney = value => Number.isFinite(value) ? cadFormat.format(value) : 'Not recorded';
 const familyDate=value=>value && Number.isFinite(Date.parse(value))?dateWithYearFormat.format(Date.parse(value)):value;
 const booksPageSize=40;
 let bookTarget='',bookReceiptId='',expandPayment=false,selectedDetail=null;
 let unpaidFamilies=[],displayedUnpaid=null,paymentFamily=null,paymentAmountEdited=false;
 let recentPayments=[],recentPaymentsCheckedAt=0;
 const allPaymentsHref='#view=books&section=payments';
 let paymentHistory=null,paymentHistoryLimit=booksPageSize;
 const chooseSessions='selected-sessions';
 const paymentSaves=new Map();
 const observedPayments=new Set();
 const confirmedPayerBalances=new Map();
 let newestReceiptTime=0;
 const payerOf=family=>family.id||family.rows[0]?.playerId;
 const savingFor=payer=>Array.from(paymentSaves.values()).find(save=>save.payer===payer);
 const canRecordPayment=()=>canViewBooks()&&profile.role==='owner'&&(openingView?openingView.canRecord:data?.paymentRecordingAvailable)===true;
 let booksRequest=0,booksRows=null,booksDenied=false,booksLimit=booksPageSize,booksMode='family',homeUnpaidState='idle';
 let booksAsOf='',booksReceipts=new Map();
 const hasFinanceRole=()=>profile?.role==='owner'||(profile?.role==='admin'&&profile.familyAccess===true);
 const canViewBooks=()=>!booksDenied&&(!!openingView||data?.booksAvailable===true)&&hasFinanceRole();
 const sessionDue=row=>((row.scope==='session'||row.scope==='booking'&&(row.pastBookingBalance===true||row.attendanceBilled===true))&&row.status==='due'||
  row.scope==='booking'&&row.status==='package'&&row.bookingType==='Camp package')&&Number.isFinite(row.amountDue)&&row.amountDue>0;
 const advanceLimit=row=>['upcoming','package','due'].includes(row.status)&&row.bookingId?
  (row.amountUpcoming>0?row.amountOutstanding:row.advanceAvailable)||0:0;
 const matchesTarget=(row,kind,id)=>kind==='player'?!row.familyId&&row.playerId===id:(kind==='family'?row.familyId:row.bookingId)===id;
 const bookStatuses={resolved:'Resolved',due:'Payment due',paid:'Paid',upcoming:'Upcoming','no-charge':'No charge',package:'Package',review:'Needs review'};

 function resetBooks(keepBalances=false,keepOverviewLinks=false,keepRecent=keepBalances){
  $('books-visit-payments').replaceChildren();$('booking-visit-payments').replaceChildren();
  if(!keepBalances){
   $('roster-visit-payments').replaceChildren();
   for(const card of $('roster').querySelectorAll('.visit-payment'))card.remove();
  }
  closeOpeningView();
  paymentHistory=null;paymentHistoryLimit=booksPageSize;
  $('payment-history').hidden=true;$('payment-history-search').value='';
  $('payment-history-list').replaceChildren();$('payment-history-count').textContent='';
  if(!keepRecent){
   recentPayments=[];recentPaymentsCheckedAt=0;
   $('home-recent-payments-list').replaceChildren();$('home-recent-payments').hidden=true;
  }
  selectedDetail=null;
  if(!keepBalances){
   displayedUnpaid=null;paymentSaves.clear();observedPayments.clear();confirmedPayerBalances.clear();newestReceiptTime=0;
   $('overview-payment-confirmation').replaceChildren();
  }
  $('home-unpaid-retry').hidden=true;
  paymentFamily=null;$('booking-payment-form').reset();$('payment-split').textContent='';$('payment-result').textContent='';$('payment-target').replaceChildren();$('payment-entry').hidden=true;
  $('payment-lines').replaceChildren();$('payment-allocations').hidden=true;$('payment-allocations').disabled=true;
  unpaidFamilies=[];bookTarget='';bookReceiptId='';expandPayment=false;$('unpaid-bookings').hidden=true;$('books-directory').hidden=false;$('selected-balance').textContent='';$('selected-balance-status').textContent='';$('selected-balance-retry').hidden=true;
  $('unpaid-booking-list').replaceChildren();$('unpaid-bookings-title').textContent='';
  booksRequest++;booksRows=null;booksReceipts.clear();booksAsOf='';booksLimit=booksPageSize;homeUnpaidState='idle';
  $('home-unpaid').hidden=true;$('home-unpaid-label').textContent='Unpaid sessions';updateHomeAttention();
  $('books-search').value='';$('books-clear-search').hidden=true;$('books-more').hidden=true;
  $('home-unpaid').open=true;$('books-filter').value='attention';$('books-refresh').disabled=false;
  setBooksMode('family');clearBookTotals();
  showReadStatus($('books-sync-status'));
  for(const id of ['books-list','books-status','home-unpaid-status'])$(id).replaceChildren();
  if(!keepOverviewLinks)$('home-unpaid-list').replaceChildren();
 }
 function bookContact(contact){
  const box=node('div','','books-contact');
  if(!contact?.guardian&&!contact?.email&&!contact?.phone){box.append(node('small','Parent contact unavailable'));return box;}
  box.append(node('small','Parent contact'));
  if(contact.guardian)box.append(node('span',contact.guardian));
  if(contact.email){
   const email=node('a',contact.email);
   if(/^[^\s@?#]+@[^\s@?#]+$/.test(contact.email))email.href='mailto:'+encodeURIComponent(contact.email).replace('%40','@');
   box.append(email);
  }
  if(contact.phone){
   const phone=node('a',contact.phone),dial=String(contact.phone).replace(/[().\s-]/g,'');
   if(/^\+?\d{7,15}$/.test(dial))phone.href='tel:'+dial;
   box.append(phone);
  }
  return box;
 }
 function bookEntry(row){
  const li=node('li','','books-entry'),description=node('div','','books-session');
  description.append(node('strong',row.playerName||(row.pastSessionReceipt?'Family receipt':'Player not confirmed')));
  if(row.scope==='session'){
   description.append(node('span',[row.sessionLabel,familyDate(row.date),row.time].filter(Boolean).join(' · ')||'Session to confirm','books-date'));
   if(row.location)description.append(node('span',row.location,'books-venue'));
  }else{
   const bookingLabel=[...new Set([row.bookingType,row.sessionLabel].filter(Boolean))].join(' · ');
   description.append(node('span',bookingLabel||'Booking','books-date'));
   const covered=Array.isArray(row.coveredDates)?row.coveredDates.map(familyDate).join(', '):row.coveredDates;
   if(covered||row.date)description.append(node('span',covered||familyDate(row.date),'books-venue'));
  }
  const balance=node('div','','books-balance');
  if(row.amountUpcoming>0||row.advanceAvailable>0)balance.append(node('strong',bookPaymentLabel(row),'books-amount'));
  else if(Number.isFinite(row.amountDue))balance.append(node('strong',familyMoney(row.amountDue)+' owing','books-amount'));
  if(row.bookingType||row.attendanceStatus)description.append(node('small',[row.bookingType,row.attendanceStatus].filter(Boolean).join(' · ')));
  const amounts=[];
  if(Number.isFinite(row.amountCharged))amounts.push('Charged '+familyMoney(row.amountCharged));
  if(Number.isFinite(row.amountPaid))amounts.push('Applied '+familyMoney(row.amountPaid));
  if(amounts.length)balance.append(node('small',amounts.join(' · ')));
  li.append(description,balance);
  if(Object.hasOwn(row,'contact'))li.append(bookContact(row.contact));
  return li;
 }
 function setBooksMode(mode){
  if((mode==='unapplied')!==(booksMode==='unapplied'))$('books-search').value='';
  booksMode=mode;$('books-list').dataset.mode=mode;
  $('books-view-select').value=mode;
  const credit=mode==='unapplied';
  $('books-register-title').textContent=credit?'Unassigned receipts':mode==='family'?'Family accounts':mode==='session'?'Session balances':'Booking records';
  $('books-filter').closest('label').hidden=credit;
  $('books-search').placeholder=credit?'Name':'Name, session';
  $('books-search').setAttribute('aria-label',credit?'Search by family or player':'Search by family, player or session');
  $('books-list').setAttribute('aria-label',credit?'Receipts awaiting allocation by account':'Booking and session balances');
  $('books-columns').hidden=!booksRows||!['family','session'].includes(mode);
  $('books-account-column').textContent=mode==='session'?'Session':'Family / player';
  for(const button of $('books-modes').querySelectorAll('button'))button.setAttribute('aria-pressed',String(button.dataset.booksMode===mode));
 }
 function clearBookTotals(){
  $('books-summary').hidden=true;
  $('books-columns').hidden=true;
  for(const id of ['books-outstanding','books-due','books-upcoming','books-review-count'])$(id).textContent='';
 }
 function bookTotals(rows){
  let outstanding=0,due=0,upcoming=0,review=0;
  for(const row of rows){
   if(row.status==='review'&&!row.historyOnly)review++;
   if(Number.isFinite(row.amountOutstanding))outstanding+=Math.round(row.amountOutstanding*100);
   if(Number.isFinite(row.amountDue))due+=Math.round(row.amountDue*100);
   if(Number.isFinite(row.amountUpcoming))upcoming+=Math.round(row.amountUpcoming*100);
  }
  return {outstanding:outstanding/100,due:due/100,upcoming:upcoming/100,review};
 }
 function showBookTotals(rows){
  const totals=bookTotals(rows);
  $('books-outstanding').textContent=familyMoney(totals.outstanding);
  $('books-due').textContent=familyMoney(totals.due);
  $('books-upcoming').textContent=familyMoney(totals.upcoming);
  $('books-review-count').textContent=String(totals.review);
  const share=$('books-due-share');share.hidden=totals.outstanding<=0;
  share.max=totals.outstanding||1;share.value=totals.due;
  $('books-summary').hidden=false;
 }
 function bookFamilyLabel(row){
  return row.familyId?(row.contact?.guardian||row.familyName||'Linked family'):'Parent not linked';
 }
 function bookSessionDescription(row){
  if(row.scope==='family')return {name:'Family payment',when:''};
  const group=row.sessionGroupKey&&row.sessionGroupKey!=='whole-bookings'?row.sessionGroupLabel:null;
  const type=row.scope==='booking'?[group,row.bookingType,row.sessionLabel]:[row.sessionLabel||group];
  const covered=Array.isArray(row.coveredDates)?row.coveredDates:[];
  const dates=covered.length>2?familyDate(covered[0])+' – '+familyDate(covered[covered.length-1])+' ('+covered.length+' dates)':
   covered.length?covered.map(familyDate).join(', '):familyDate(row.date);
  return {name:[...new Set(type.filter(Boolean))].join(' · ')||'Session to confirm',when:[dates,row.time].filter(Boolean).join(' · ')};
 }
 function bookSessionLabel(row){
  const {name,when}=bookSessionDescription(row);
  return [name,when].filter(Boolean).join(' · ');
 }
 function bookPaymentLabel(row){
  if(row.prepayment)return row.prepayment.status;
  if(row.status==='upcoming'&&row.billingTerms){
   if(row.billingTerms==='unconfirmed')return 'Billing terms to confirm';
   return Number.isFinite(row.conditionalRate)?'Pay on attendance · '+familyMoney(row.conditionalRate)+' session rate':'Pay on attendance';
  }
  const amounts=[];
  if(row.amountDue>0)amounts.push(familyMoney(row.amountDue)+' due now');
  if(row.amountUpcoming>0)amounts.push(familyMoney(row.amountUpcoming)+' due later');
  if(!amounts.length&&row.amountOutstanding>0)amounts.push(familyMoney(row.amountOutstanding)+' outstanding');
  if(row.status==='review'){
   if(row.reviewBalance>0)amounts.push(familyMoney(row.reviewBalance)+' to verify');
   if(row.amountUnapplied>0)amounts.push(familyMoney(row.amountUnapplied)+' unapplied');
   amounts.push('Needs review');
  }
  if(!amounts.length&&row.amountOutstanding===0&&row.amountPaid>0)return 'Paid';
  return amounts.join(' · ')||bookStatuses[row.status]||'Needs review';
 }
 function bookReviewPrompt(row){
  if(row.amountUnapplied>0)return 'Assign receipt money';
  if(row.attendanceStatus==='Absent'&&row.reviewBalance>0)return 'Check the charge for a missed session';
  if(row.attendanceOptions?.some(v=>v.status==='Not marked')&&/attendance|attend/i.test(row.reviewReason||''))return 'Did the player attend?';
  return row.reviewReason||'Check booking details';
 }
 function bookPaymentAction(target,rows,name,style,label='Record a payment'){
  const payer=rows[0].familyId||rows[0].playerId;
  const pending=savingFor(payer)||displayedUnpaid?.pendingPayments?.some(p=>(p.familyId||p.playerId)===payer);
  const action=node('button',pending?'View payment status':label,style);action.type='button';
  action.setAttribute('aria-label',action.textContent+' for '+name);
  action.onclick=()=>{
   if(pending){if(openingView?.target)returnToOpeningOverview();else go('home');return;}
   const [kind,id]=target.split('-');
   if(bookTarget&&kind==='booking'&&paymentFamily?.rows.some(row=>row.bookingId===id)){
    $('payment-target').value=id;paymentAmountEdited=false;updatePaymentForm(true);
    $('payment-entry').open=true;$('payment-amount').focus();return;
   }
   const selected=booksRows?.filter(row=>matchesTarget(row,kind,id))||rows;
   go('books',false,null,{bookTarget:target,expandPayment:true,bookPreview:{rows:selected,complete:!!booksRows,asOf:booksAsOf,
    receipts:kind==='booking'?[]:booksReceipts.get(bookAccountKey(rows[0]))||[]}});
  };
  return action;
 }
 function passVisitControl(row){
  const box=node('div','','book-review-actions'),open=node('button','Use pass visit','secondary'),panel=node('div'),status=node('span');
  open.type='button';status.setAttribute('role','status');box.append(open,panel,status);
  open.onclick=async()=>{
   open.disabled=true;panel.replaceChildren();status.textContent='Checking pass coverage…';
   try{
    const result=await api('pass-visits/preview',{attendanceId:row.attendanceId});
    if(!box.isConnected)return;
    if(result.attendanceId!==row.attendanceId||!Array.isArray(result.options))throw Error('Pass coverage could not be verified.');
    if(!result.options.length){status.textContent=result.reason||'No approved pass visit is available.';return;}
    if(result.options.some(o=>!o?.passId||!o.label||!o.coveredFrom||!o.coveredUntil||!Number.isInteger(o.used)||
      o.used<0||o.total!==4||o.used>o.total||!Number.isFinite(o.resultingDue)||o.resultingDue<0||!o.revision||
      o.sourceAttendanceId!==null&&!o.sourceLabel))throw Error('The pass details are incomplete. Check the pass in Books.');
    const select=node('select'),description=node('p'),confirm=node('button','Apply pass visit','secondary');
    const options=result.options;select.setAttribute('aria-label','Pass and visit to use');confirm.type='button';
    options.forEach((option,index)=>select.add(new Option([option.label,option.sourceLabel].filter(Boolean).join(' · '),String(index))));
    let command;
    const choose=()=>{
     const option=options[select.selectedIndex];
     command=null;
     description.textContent=[option.label,'Approved '+familyDate(option.coveredFrom)+' – '+familyDate(option.coveredUntil),
      option.used+' of '+option.total+' visits used',option.sourceLabel?'Move coverage from '+option.sourceLabel:'Use an available visit',
      familyMoney(option.resultingDue)+' due for this session after applying'].join(' · ');
    };
    select.onchange=choose;choose();
    if(options.length>1)panel.append(select);
    panel.append(description,confirm);status.textContent='';open.hidden=true;
    confirm.onclick=async()=>{
     if(confirm.disabled||!box.isConnected)return;
     const option=options[select.selectedIndex];
     command??={attendanceId:row.attendanceId,passId:option.passId,sourceAttendanceId:option.sourceAttendanceId,
      revision:option.revision,commandId:crypto.randomUUID()};
     confirm.disabled=select.disabled=true;status.textContent='Applying pass visit…';
     try{
      const saved=await api('pass-visits/apply',command);
      if(!saved.applied)throw Error('Check this pass visit before trying again.');
      if(!box.isConnected)return;
      notice('Pass visit applied.');homeUnpaidState='idle';await loadBooks();
     }catch(error){
      if(!box.isConnected)return;
      status.textContent=error.status===409?'The pass or booking changed. Check coverage again.':error.message;
      if(error.status===409){panel.replaceChildren();open.hidden=false;open.disabled=false;}
      else{confirm.disabled=false;confirm.textContent='Retry pass application';}
     }
    };
   }catch(error){if(box.isConnected)status.textContent=error.message;}
   finally{if(box.isConnected)open.disabled=false;}
  };
  return box;
 }
 function bookRecord(row,groupMode,caption=bookPaymentLabel(row),showActions=true){
  const li=node('li','','books-record'),details=node('details'),summary=node('summary');
  if(row.bookingId||row.attendanceId)details.dataset.record=row.bookingId||row.attendanceId;
  const title=node('span','','book-label'),player=row.playerName||(row.pastSessionReceipt?'Family receipt':'Player to confirm');
  if(row.scope==='family'){
   title.append(node('strong',groupMode==='family'?'Family payment':bookFamilyLabel(row)),node('small',row.reviewReason||'Payment to review'));
  }else if(groupMode==='family'){
   const session=bookSessionDescription(row);
   title.append(node('strong',session.name),node('small',[player,session.when].filter(Boolean).join(' · ')));
  }else{
   title.append(node('strong',bookFamilyLabel(row)+' / '+player),node('small',bookSessionLabel(row)));
  }
  summary.append(title);if(caption)summary.append(node('span',caption,'book-amount'));details.append(summary);li.append(details);
  details.addEventListener('toggle',()=>{
   if(!details.open||details.children.length>1)return;
   const body=node('div','','book-detail'),amounts=[];
   if(row.prepayment)amounts.push(...prepaidFigures(row.prepayment,row.amountPaid));
   else{
    if(Number.isFinite(row.amountCharged))amounts.push('Charged '+familyMoney(row.amountCharged));
    if(Number.isFinite(row.amountPaid))amounts.push('Applied '+familyMoney(row.amountPaid));
   }
   if(amounts.length)body.append(node('span',amounts.join(' · ')));
   if(row.coveredDates?.length>2&&Array.isArray(row.coveredDates))body.append(node('span',row.coveredDates.map(familyDate).join(', ')));
   for(const visit of row.appliedPassVisits||[])body.append(node('span','Pass visit applied · '+familyDate(visit.date)+' · '+visit.session));
   if(row.location)body.append(node('span',row.location));
   if(groupMode==='family'&&(row.bookingType||row.attendanceStatus))body.append(node('span',[row.bookingType,row.attendanceStatus].filter(Boolean).join(' · ')));
   if(row.reviewReason&&row.scope!=='family')body.append(node('span',row.reviewReason));
   if(groupMode!=='family')body.append(bookContact(row.contact));
   if(!body.childElementCount)body.append(node('span',bookStatuses[row.status]||'Needs review'));
   if(row.decision)body.append(node('span','Resolved · '+row.decision));
   if(row.bookingId)appendRecordHistory(body,'bookings',row.bookingId);
   if(showActions&&tab==='books'&&profile?.role==='owner'&&row.canPreviewPassVisit)body.append(passVisitControl(row));
   if(groupMode!=='family'&&canRecordPayment()&&(sessionDue(row)||advanceLimit(row)>0)&&row.bookingId&&(row.familyId||row.playerId)){
    body.append(bookPaymentAction('booking-'+row.bookingId,[row],row.playerName||bookFamilyLabel(row),'secondary'));
   }
   details.append(body);
  });
  if(!showActions)return li;
  if(profile?.role==='owner'&&row.status!=='resolved'){
   const actionable=row.status==='review';
   const visits=(row.attendanceOptions||[]).filter(v=>!actionable||v.status==='Not marked'||v.status==='Absent'&&row.reviewBalance>0||
    /confirm .*attendance|check the attendance|after an absence/i.test(row.reviewReason||''));
   const payable=canRecordPayment()&&(sessionDue(row)||advanceLimit(row)>0)&&row.bookingId&&(row.familyId||row.playerId);
   if(payable&&groupMode==='family'&&sessionDue(row))li.append(bookPaymentAction('booking-'+row.bookingId,[row],player,'statement-pay','Record payment'));
   const accountTarget=row.familyId?'family-'+row.familyId:row.playerId?'player-'+row.playerId:'';
   const checkPayments=actionable&&accountTarget&&bookTarget!==accountTarget&&
    (row.reviewBalance>0||row.scope==='family'||/receipt|payment|credit|allocation/i.test(row.reviewReason||'')||!row.reviewUrl);
   const checkRoster=actionable&&row.sessionId&&!row.reviewUrl&&data?.sessions.some(s=>s.id===row.sessionId)&&/booking link|roster link/i.test(row.reviewReason||'');
   if(row.canCancel||visits.length||row.reviewUrl||checkPayments||checkRoster){
    const controls=node(actionable?'div':'details','','book-review-actions'),message=node('span');
    if(!actionable)controls.append(node('summary','Session options'));
    else if(caption&&row.scope!=='family')controls.append(node('strong',bookReviewPrompt(row)));
    if(visits.length&&data?.attendanceWritesEnabled!==false){
     const select=node('select');select.setAttribute('aria-label','Session to update');
     visits.forEach((v,index)=>select.add(new Option([familyDate(v.date),v.time,v.status].filter(Boolean).join(' · '),String(index))));
     if(visits.length>1)controls.append(select);
     const choices=node('div','','review-choices');
     const showChoices=()=>{
      choices.replaceChildren();const visit=visits[select.selectedIndex];
      for(const [label,status] of [['Attended','Present'],['Absent','Absent']]){
       if(visit.status===status)continue;
       const button=node('button',label,'secondary');button.type='button';
       button.onclick=async()=>{
        const startingTarget=bookTarget;
        button.disabled=select.disabled=true;for(const b of choices.children)b.disabled=true;
        message.textContent='Saving attendance…';
        const result=await markAttendance({playerId:row.playerId,attendanceId:visit.id,name:player,actualAttendance:visit.status},status,{id:visit.sessionId});
        if(!controls.isConnected||tab!=='books'&&!openingView?.target||bookTarget!==startingTarget)return;
        if(!result){message.textContent='Attendance was not confirmed. Refresh or try again.';select.disabled=false;showChoices();return;}
        message.textContent='Attendance saved.';
        if(result.status==='Present'&&actionable){
         const host=$(bookTarget?'booking-visit-payments':'books-visit-payments');
         reviewVisitPayment(host,{name:player,playerId:row.playerId,attendanceId:visit.id},{id:visit.sessionId,date:visit.date,time:visit.time});
         loadBooks();
         return;
        }
        await loadBooks();
       };choices.append(button);
      }
     };
     select.onchange=showChoices;showChoices();controls.append(choices);
    }
    if(row.canCancel){
     const cancel=node('button','Cancel booking','secondary');cancel.type='button';
     cancel.onclick=async()=>{cancel.disabled=true;const flow=generation;message.textContent='Cancelling booking…';
      try{await api('books-outcome',{decision:'Cancelled',bookingId:row.bookingId});if(flow===generation&&controls.isConnected){homeUnpaidState='idle';await loadBooks();}}
      catch(error){message.textContent=error.message;cancel.disabled=false;}
     };controls.append(cancel);
    }
    if(actionable&&row.reviewUrl&&profile.familyAccess&&(/^(https:\/\/starsoccer\.ca\/coachdesk#view=books&balance=booking-|https:\/\/airtable\.com\/app[A-Za-z0-9]{14}\/tbl[A-Za-z0-9]{14}\/)rec[A-Za-z0-9]{14}$/.test(row.reviewUrl))){
     const legacy=row.reviewUrl.includes('airtable.com/');
     const link=node('a',legacy&&!data.nativeLedgerLive?'Open booking · Airtable':'Open booking');
     if(data.nativeLedgerLive&&recordKey(row.bookingId))link.href='#view=ledger&booking='+row.bookingId;
     else if(!data.nativeLedgerLive||!legacy)link.href=row.reviewUrl;
     if(!link.href)link.hidden=true;link.target='_blank';link.rel='noopener noreferrer';controls.append(link);
    }
    if(checkPayments){
     const check=node('button','Review payments','secondary');check.type='button';
     check.onclick=()=>go('books',false,null,{bookTarget:accountTarget});controls.append(check);
    }
    if(checkRoster){
     const open=node('button','Open session roster','secondary');open.type='button';open.onclick=()=>openCoachingSession(row.sessionId,'attendance');controls.append(open);
    }
    message.setAttribute('role','status');controls.append(message);li.append(controls);
   }
  }
  if(row.reviewKey&&profile?.role==='owner'){
   const controls=node('details','','book-review-actions'),message=node('span');
   controls.append(node('summary','More options'));
   message.setAttribute('role','status');
   const submit=async decision=>{
    const flow=generation;
    for(const button of controls.querySelectorAll('button'))button.disabled=true;
    message.textContent='Saving…';
    try{
     await api('books-review',{key:row.reviewKey,decision});
     if(flow!==generation||tab!=='books'&&!openingView?.target)return;
     const target=bookTarget;
     if(target){
      await loadBooks();
      if(flow!==generation||bookTarget!==target)return;
     }else{
      if(!booksRows)return;
      booksRows=decision==='Deleted'?booksRows.filter(item=>item.reviewKey!==row.reviewKey):
       booksRows.map(item=>item.reviewKey===row.reviewKey?{...item,status:'resolved',decision}:item);
      showBookTotals(booksRows);renderBooks(true);
     }
     const status=$(target?'selected-balance-status':'books-status');
     status.textContent=decision==='Deleted'?'Review item deleted.':'Resolved · '+decision;
     if(decision==='Deleted'){
      const undo=node('button','Undo');
      undo.onclick=async()=>{undo.disabled=true;try{await api('books-review',{key:row.reviewKey,decision:row.decision||'Reopen'});if(flow===generation&&tab==='books')await loadBooks();}catch(error){undo.disabled=false;status.prepend(error.message+' ');}};
      status.append(' ',undo);
     }
    }catch(error){message.textContent=error.message;for(const button of controls.querySelectorAll('button'))button.disabled=false;}
   };
   for(const decision of [...(row.status==='review'?['Already handled','Duplicate entry','No further action']:[]),'Deleted']){
    const button=node('button',decision==='Deleted'?'Delete':decision,decision==='Deleted'?'review-delete':'');button.onclick=()=>submit(decision);controls.append(button);
   }
   controls.append(message);li.append(controls);
  }
  return li;
 }
 const bookAccountKey=row=>row.familyId?'family:'+row.familyId:row.playerId?'player:'+row.playerId:row;
 function indexBookAccounts(items){
  const accounts=new Map();
  for(const item of items){
   const key=bookAccountKey(item);
   if(!accounts.has(key))accounts.set(key,[]);
   accounts.get(key).push(item);
  }
  return accounts;
 }
 function groupBookRows(rows,mode){
  const groups=new Map();
  for(const row of rows){
   let key,label;
   if(mode==='family'){
    key=bookAccountKey(row);
    label=row.familyId?(row.familyName?.trim()||bookFamilyLabel(row)):(row.playerName||'Parent not linked');
   }else{
    key=row.sessionGroupKey||row.sessionId||(row.scope==='family'?'family-payments':'unplaced');
    label=row.sessionGroupLabel||row.sessionLabel||(row.scope==='family'?'Family payments':'No linked session');
    if(key==='unplaced')label='No linked session';
   }
   if(!groups.has(key))groups.set(key,{key,label,rows:[]});
   groups.get(key).rows.push(row);
  }
  return [...groups.values()].map(group=>({...group,totals:bookTotals(group.rows)})).sort((a,b)=>
   b.totals.due-a.totals.due||b.totals.outstanding-a.totals.outstanding||a.label.localeCompare(b.label));
 }
 function statementReceipt(receipt,bookings){
  const item=node('li'),details=node('details','','statement-receipt'),summary=node('summary'),label=node('span','','book-label');
  const owner=receipt.id&&(receipt.familyId||receipt.playerId)&&canRecordPayment();
  const payerName=bookings.values().next().value?.familyName||bookings.values().next().value?.playerName||'Family';
  const editable=receipt.unapplied>0&&owner;
  if(receipt.id)details.dataset.record='receipt:'+receipt.id;
  label.append(node('strong',receipt.method),node('small',familyDate(receipt.date)||'Date unrecorded'));
  if(receipt.unapplied>0&&!editable)label.append(node('small',familyMoney(receipt.unapplied)+' awaiting allocation'));
  summary.append(label,node('span',familyMoney(receipt.amount),'book-amount'));
  details.append(summary);item.append(details);
  details.addEventListener('toggle',()=>{
   if(!details.open||details.children.length>1)return;
   const body=node('div','','receipt-breakdown'),lines=node('ul','','receipt-allocations');
   for(const allocation of receipt.allocations||[]){
    const row=allocation.otherHousehold?null:bookings.get(allocation.bookingId)||allocation.booking;
    const session=allocation.otherHousehold?{name:'Shared camp payment · other family'}:row?bookSessionDescription(row):{name:'Session details unavailable'};
    const when=row?.coveredDates?.length>2?row.coveredDates.map(familyDate).join(', '):session.when;
    const entry=node('li','','statement-line'),description=node('span','','book-label');
    description.append(node('strong',session.name));
    const subtitle=[row?.playerName,when].filter(Boolean).join(' · ');
    if(subtitle)description.append(node('small',subtitle));
    const amount=node('span',familyMoney(allocation.amount),'book-amount');
    if(owner&&!receipt.sharedCamp&&allocation.bookingId&&allocation.amount>0){
     const toggle=node('button','','receipt-session-action secondary');toggle.type='button';
     description.append(node('small','Move amount','receipt-move-label'));toggle.append(description,amount);
     attachReceiptAllocation(entry,receipt,payerName,allocation,toggle);
    }else entry.append(description,amount);
    lines.append(entry);
   }
   if(receipt.id)appendRecordHistory(body,'payments',receipt.id);
   if(lines.childElementCount)body.append(node('h5','Sessions covered'),lines);
   else if(receipt.amount>(receipt.unapplied||0))body.append(node('p','Session breakdown unavailable for this receipt.','statement-empty'));
   else if(editable)body.append(node('p','No sessions covered yet.','statement-empty'));
   if(receipt.unapplied>0&&!editable){
    const balance=node('div','','receipt-unapplied');
    balance.append(node('span','Awaiting allocation'),node('strong',familyMoney(receipt.unapplied)));body.append(balance);
   }
   details.append(body);
  });
  if(editable)attachReceiptAllocation(item,receipt,payerName);
  return item;
 }
 function attachReceiptAllocation(item,receipt,familyName,from=null,toggle=node('button',familyMoney(receipt.unapplied)+' awaiting allocation','receipt-allocate secondary'),onCreditBalance=null){
  const payer=receipt.familyId?{familyId:receipt.familyId}:{playerId:receipt.playerId},payerId=receipt.familyId||receipt.playerId;
  const action=from?'Move amount':'Apply to sessions';
  toggle.type='button';toggle.setAttribute('aria-expanded','false');item.append(toggle);
  const form=node('form','','receipt-allocation-form'),choices=node('fieldset'),list=node('div','','receipt-choice-list');
  const status=node('p','','receipt-allocation-status'),apply=node('button',action);
  status.setAttribute('role','status');apply.type='submit';
  choices.append(node('legend',from?'Where should this amount go?':'Choose sessions'),list);form.append(choices,status,apply);form.hidden=true;item.append(form);
  const flow=generation;
  let available=0,command=null,busy=false,loading=false;
  function update(){
   const {items,sum,invalid,returning}=readPaymentChoices(list),remaining=available-sum;
   apply.textContent=returning?'Return to awaiting allocation':action;
   apply.disabled=busy||invalid||!items.length&&!returning||remaining<0;
   status.textContent=invalid?(returning?'Enter an amount within this session’s allocation.':'Enter an amount within each session’s balance.'):remaining<0?
    'Reduce the amounts by '+familyMoney(-remaining/100)+'.':from?familyMoney(sum/100)+' to move · '+familyMoney(remaining/100)+' stays on the original session':
    familyMoney(sum/100)+' to apply · '+familyMoney(remaining/100)+' left on this receipt';
  }
  async function loadChoices(){
   if(loading)return;
   loading=true;
   form.querySelector('.receipt-lookup-retry')?.remove();
   available=0;list.replaceChildren();choices.hidden=apply.hidden=true;apply.disabled=true;
   status.textContent='Checking this receipt and its bookings…';
   try{
    const options=await api('receipt-allocation-options',{...payer,receiptId:receipt.id,...(from?{fromBookingId:from.bookingId}:{})});
    if(!form.isConnected||flow!==generation)return;
    available=from?options.fromCents:options.unappliedCents;
    if(from)toggle.querySelector('.book-amount').textContent=familyMoney(available/100);
    else if(onCreditBalance)onCreditBalance(available,false);
    else toggle.textContent=familyMoney(available/100)+' awaiting allocation';
    if(from){
     const caption=node('span');caption.append(node('strong','Awaiting allocation'),node('small','Choose the session later'));
     const line=paymentChoice(list,caption,'',available/100,'Amount to return',true);
     line.dataset.returnCredit='true';
     if(!options.rows.length){const radio=line.querySelector('input[type="radio"]');radio.checked=true;togglePaymentChoice(radio,list,available);}
    }else if(!options.rows.length){status.textContent='No eligible sessions for this account right now.';return;}
    renderPaymentChoices(new Map(),list,{name:familyName,rows:options.rows},!!from);
    choices.hidden=apply.hidden=false;update();
   }catch(error){
    if(flow!==generation||!form.isConnected)return;
    if(error.code==='ACCESS_DENIED'){hideRestrictedBooks();return;}
    const changed=error.code==='PAYMENT_LEDGER_CHANGED';
    status.textContent=changed?'This receipt has changed. Check its current balance.':error.message;
    const retry=node('button',changed?'Refresh Books':'Retry','secondary receipt-lookup-retry');retry.type='button';
    retry.onclick=async()=>{
     retry.disabled=true;
     try{if(changed)await loadBooks();else await loadChoices();}
     finally{retry.disabled=false;}
    };
    status.after(retry);
   }finally{loading=false;}
  }
  toggle.addEventListener('click',()=>{
   form.hidden=!form.hidden;toggle.setAttribute('aria-expanded',String(!form.hidden));
   if(!form.hidden&&!command&&!list.childElementCount)loadChoices();
  });
  form.addEventListener('input',event=>{
   if(event.target.type==='radio'){
    for(const choice of list.querySelectorAll('input[type="radio"]:not(:checked)'))togglePaymentChoice(choice,list,available);
    togglePaymentChoice(event.target,list,available);
   }
   if(event.target.type==='checkbox')togglePaymentChoice(event.target,list,available);
   update();
  });
  form.addEventListener('submit',async event=>{
   event.preventDefault();if(busy||!canRecordPayment())return;
   const pending=savingFor(payerId);
   if(pending&&pending.command.id!==command?.id){status.textContent='Another save for this family is still being checked.';return;}
   if(!command){
    const {items,sum,invalid,returning}=readPaymentChoices(list);
    if(invalid||!sum||sum>available||!items.length&&!returning)return;
    command={id:crypto.randomUUID(),...payer,receiptId:receipt.id,...(from?{fromBookingId:from.bookingId,fromCents:available}:{unappliedCents:available}),
     ...(returning?{returnCents:sum}:{items})};
   }
   busy=true;choices.disabled=apply.disabled=true;status.textContent=from?'Moving amount…':'Applying to sessions…';
   observedPayments.add(command.id);
   const save={command,payer:payerId,name:familyName,state:'saving'};
   paymentSaves.set(command.id,save);
   try{
    const result=await api('booking-payment',{...command,payerName:familyName});
    if(flow!==generation||!canRecordPayment())return;
    if(result?.allocationSaved!==true)throw Error('Allocation confirmation is unavailable.');
    paymentSaves.delete(command.id);toggle.disabled=true;form.hidden=true;
    if(onCreditBalance&&form.isConnected)onCreditBalance(command.unappliedCents-command.items.reduce((sum,i)=>sum+i.applyCents,0),true);
    notice(command.returnCents?'Amount returned to awaiting allocation.':from?'Amount moved.':'Allocation saved.');refreshReceiptBalances();
   }catch(error){
    if(flow!==generation)return;
    busy=false;
    if(!error.status||error.status>=500||error.status===429){
     save.state='retry';apply.disabled=false;apply.textContent='Retry allocation';
     status.textContent='Confirmation is pending. Retry to check this allocation.';return;
    }
    paymentSaves.delete(command.id);command=null;choices.disabled=false;apply.textContent=action;
    if(error.code==='ACCESS_DENIED'){hideRestrictedBooks();return;}
    await loadChoices();
    if(list.childElementCount)status.textContent='Balances have been checked again. Review your selection.';
    notice(error.message,true);
   }
  });
 }
 function refreshReceiptBalances(){
  // An exact allocation can resolve an Inbox claim. Discard any earlier read.
  attentionTime=0;attentionRequest++;attentionRunning=false;
  if(tab==='attention'||tab==='home')loadAttention(true);
  displayedUnpaid=null;homeUnpaidState='idle';resetFamilyRecords();
  refreshPaymentBalances(null);
  if(openingView?.target)loadBooks();
 }
 function familyStatement(rows,receipts,asOf=booksAsOf,complete=true){
  const panel=node('div','','book-statement'),seen=new Set();
  const nextDate=row=>[row.date,...(Array.isArray(row.coveredDates)?row.coveredDates:[])]
   .filter(date=>date&&asOf&&date>asOf).sort()[0];
  const due=rows.filter(row=>row.amountDue>0);
  const upcoming=rows.filter(row=>!row.historyOnly&&(row.amountUpcoming>0||row.status==='upcoming'||
   !['review','resolved','no-charge'].includes(row.status)&&nextDate(row)));
  const paid=rows.filter(row=>row.amountPaid>0);
  const byDate=(a,b)=>(a||'9999').localeCompare(b||'9999');
  due.sort((a,b)=>byDate(a.date,b.date));
  upcoming.sort((a,b)=>byDate(nextDate(a)||a.date,nextDate(b)||b.date));
  function section(title,items,field,empty,caption,payAhead=false){
   const section=node('section','','statement-section'),heading=node('div','','statement-heading');
   if(!complete&&!items.length)return section;
   heading.append(node('h3',title));section.append(heading);
   if(field&&items.some(row=>Number.isFinite(row[field])&&!(field==='amountUpcoming'&&row.advanceAvailable>0&&!row.amountUpcoming))){
    const cents=items.reduce((sum,row)=>sum+Math.round((row[field]||0)*100),0);
    heading.append(node('span',familyMoney(cents/100)+(field==='amountPaid'?' applied':'')));
   }
   if(!items.length){
    if(empty)section.append(node('p',empty,'statement-empty'));
   }else{
    const list=node('ul','','book-members');
    for(const row of items){
     const amount=caption?caption(row):bookPaymentLabel(row);
     const entry=bookRecord(row,'family',amount,!seen.has(row));
     if((field==='amountUpcoming'||payAhead)&&advanceLimit(row)>0&&canRecordPayment()&&(row.familyId||row.playerId)){
      entry.append(bookPaymentAction('booking-'+row.bookingId,[row],bookSessionLabel(row),'statement-pay','Pay ahead'));
     }
     list.append(entry);seen.add(row);
    }
    section.append(list);
   }
   panel.append(section);return section;
  }
  section('Sessions owing',due,'amountDue','No confirmed charges due.',row=>familyMoney(row.amountDue)+' due now');
  const scheduled=upcoming.filter(row=>row.billingTerms);
  if(scheduled.length)section('Scheduled sessions',scheduled,null,null,bookPaymentLabel,true);
  section('Upcoming bookings',upcoming.filter(row=>!row.billingTerms),'amountUpcoming','No upcoming bookings.',row=>
   row.amountUpcoming>0?familyMoney(row.amountUpcoming)+' upcoming':row.advanceAvailable>0?familyMoney(row.advanceAvailable)+' session rate':row.prepayment?.status||
   (row.amountPaid>0&&row.amountOutstanding===0?'Paid in full':row.status==='package'?'Package':'Scheduled'));
  const history=section('Already paid',paid,'amountPaid',receipts.length?null:'No verified payments to show.',row=>
   familyMoney(row.amountPaid)+' applied');
  if(receipts.length){
   const bookings=new Map(rows.filter(row=>row.bookingId).map(row=>[row.bookingId,row]));
   const list=node('ul','','statement-receipts');list.append(...receipts.map(receipt=>statementReceipt(receipt,bookings)));
   history.firstElementChild.after(node('h4','Payment receipts'),list);
   if(paid.length)list.after(node('h4','Applied to bookings'));
  }
  const review=rows.filter(row=>row.status==='review'&&!row.historyOnly&&!seen.has(row));
  if(review.length){
   const reviewSection=section('Needs review',review);
   if($('books-filter').value==='review')panel.prepend(reviewSection);
  }
  const other=rows.filter(row=>!seen.has(row));
  if(other.length){
   const history=node('details','','account-history');
   history.append(node('summary','Booking history ('+other.length+')'));
   history.addEventListener('toggle',()=>{
    if(!history.open||history.children.length>1)return;
    const list=node('ul','','book-members');
    list.append(...other.map(row=>bookRecord(row,'family',row.historyOnly?row.attendanceStatus||'Attendance unconfirmed':bookPaymentLabel(row),!row.historyOnly)));
    history.append(list);
   });
   panel.append(history);
  }
  panel.append(bookContact(rows.find(row=>row.familyId&&row.contact)?.contact));
  return panel;
 }
 function bookGroup(group,mode,payers,accounts,openKeys){
  const li=node('li','','books-group'),details=node('details'),summary=node('summary'),label=node('span','','book-label');
  const {rows,totals}=group,count=rows.length+(rows.length===1?' record':' records');
  if(mode==='family'&&typeof group.key==='string')li.dataset.account=group.key;
  if(openKeys?.has(group.key))details.open=true;
  if(['review','resolved'].includes($('books-filter').value)){
   li.classList.add('books-review-group');
   const reasons=[...new Set(rows.map(row=>row.decision||bookReviewPrompt(row)))];
   label.append(node('strong',group.label),node('small',reasons[0]+(reasons.length>1?' +'+(reasons.length-1)+' more':'')));
   const member=rows.length===1?rows[0]:null;
   const amount=member?.amountUnapplied>0?familyMoney(member.amountUnapplied)+' to assign':member?.reviewBalance>0?familyMoney(member.reviewBalance)+' to check':rows.length+(rows.length===1?' item':' items');
   summary.append(label,node('span',amount,'book-amount'));details.append(summary);li.append(details);
   details.addEventListener('toggle',()=>{
    if(!details.open||details.children.length>1)return;
    const list=node('ul','','book-members');
    list.append(...rows.map(row=>bookRecord(row,mode,member?'':bookPaymentLabel(row))));
    details.append(list);
    if(mode==='family'&&rows.some(row=>row.amountUnapplied>0)){
     const bookings=new Map(accounts.get(group.key).filter(row=>row.bookingId).map(row=>[row.bookingId,row]));
     const receipts=(booksReceipts.get(group.key)||[]).filter(r=>r.unapplied>0);
     if(receipts.length){
      const items=node('ul','','statement-receipts');items.append(...receipts.map(r=>statementReceipt(r,bookings)));details.append(items);
     }
    }
   });
   return li;
  }
  const players=[...new Set(rows.map(r=>r.playerName).filter(name=>name&&name!==group.label))];
  const preview=mode==='family'&&players.length?players.slice(0,2).join(', ')+(players.length>2?' +'+(players.length-2):'')+' · ':'';
  const filtered=mode==='family'&&accounts.get(group.key).length>rows.length;
  label.append(node('strong',group.label),node('small',preview+(filtered?rows.length+' matching '+(rows.length===1?'record':'records'):count)));
  if($('books-filter').value==='paid'&&rows.every(row=>Number.isFinite(row.amountPaid))){
   const applied=rows.reduce((sum,row)=>sum+Math.round(row.amountPaid*100),0);
   label.append(node('small',familyMoney(applied/100)+' applied'));
  }
  if(rows.length===1&&rows[0].prepayment)label.append(node('small',rows[0].prepayment.status));
  if(totals.review)label.append(node('small',totals.review+' to review','books-review-tag'));
  summary.append(label);
  for(const [key,field,caption] of [['outstanding','amountOutstanding','Outstanding'],['due','amountDue','Due now'],['upcoming','amountUpcoming','Upcoming']]){
   const cell=node('span','','books-figure');
   const known=rows.some(row=>Number.isFinite(row[field]));
   cell.append(node('small',caption),node('strong',known?familyMoney(totals[key]):'—'));
   cell.dataset.balance=known&&totals[key]>0?key:'muted';
   cell.setAttribute('role','group');cell.setAttribute('aria-label',caption+' '+(known?familyMoney(totals[key]):'unconfirmed'));
   summary.append(cell);
  }
  details.append(summary);li.append(details);
  const {familyId,playerId}=rows[0],payer=familyId||playerId;
  const family=payers?.get(payer);
  const pay=family&&bookPaymentAction((familyId?'family-':'player-')+payer,family.rows,group.label,'book-pay');
  if(pay)li.append(pay);
  let statementLoaded=false;
  details.addEventListener('toggle',()=>{
   if(pay){
    if(details.open)summary.after(pay);
    else li.append(pay);
   }
   if(!details.open||statementLoaded)return;
   statementLoaded=true;
   if(mode==='family'){
    const statement=familyStatement(accounts.get(group.key),booksReceipts.get(group.key)||[]);
    for(const receipt of statement.querySelectorAll('.statement-receipt[data-record]')){
     if(openKeys?.get(group.key)?.has(receipt.dataset.record))receipt.open=true;
    }
    details.append(statement);
    return;
   }
   const list=node('ul','','book-members');
   list.append(...rows.map(row=>bookRecord(row,mode)));details.append(list);
  });
  return li;
 }
 function matchesBookFilter(row,filter){
  if(row.historyOnly||row.status==='no-charge')return false;
  switch(filter){
   case 'attention':return row.amountOutstanding>0||row.status==='review';
   case 'outstanding':return row.amountOutstanding>0;
   case 'due':return row.amountDue>0;
   case 'upcoming':return row.amountUpcoming>0;
   case 'resolved':return row.status==='resolved';
   case 'review':return row.status==='review';
   case 'paid':return row.status==='paid'||row.amountOutstanding===0&&row.amountPaid>0;
   case 'booking':return row.scope==='booking';
   default:return true;
  }
 }
 function renderUnappliedReceipts(query){
  const accounts=indexBookAccounts(booksRows),groups=[],seen=new Set();
  for(const [key,receipts] of booksReceipts){
   const available=receipts.filter(receipt=>{
    if(!receipt.id||(!receipt.familyId&&!receipt.playerId)||seen.has(receipt.id))return false;
    seen.add(receipt.id);return Number.isFinite(receipt.unapplied)&&receipt.unapplied>0;
   });
   if(!available.length)continue;
   const rows=accounts.get(key)||[],players=[...new Set(rows.map(row=>row.playerName?.trim()).filter(Boolean))];
   const receipt=available[0],familyName=rows.find(row=>row.familyName?.trim())?.familyName;
   const guardian=rows.find(row=>row.contact?.guardian)?.contact.guardian;
   const name=receipt.accountName||familyName||guardian||players.join(' & ')||(receipt.familyId?'Family ':'Player ')+(receipt.familyId||receipt.playerId).slice(-6);
   if(query&&![name,familyName,guardian,...players].some(value=>value?.toLocaleLowerCase().includes(query)))continue;
   const cents=available.reduce((n,r)=>n+Math.round(r.unapplied*100),0);
   groups.push({name,players,receipts:available,cents,key});
  }
  groups.sort((a,b)=>b.cents-a.cents||a.name.localeCompare(b.name)||a.key.localeCompare(b.key));
  const shown=groups.slice(0,booksLimit);
  $('books-clear-search').hidden=!query;
  $('books-more').hidden=groups.length<=booksLimit;
  function showCreditTotal(){
   const sum=groups.reduce((n,g)=>n+g.cents,0);
   $('books-status').textContent=groups.length?familyMoney(sum/100)+' to assign across '+groups.length+(groups.length===1?' account':' accounts')+
    (shown.length<groups.length?' · Showing '+shown.length:''):query?'No matching families or players.':'No receipts awaiting allocation.';
  }
  $('books-list').replaceChildren(...shown.map(group=>creditAccount(group,showCreditTotal)));showCreditTotal();
 }
 function creditAccount(group,showCreditTotal){
  const item=node('li','','credit-account'),heading=node('div','','credit-heading'),label=node('div','','book-label');
  label.append(node('h3',group.name));
  const children=group.players.filter(name=>name!==group.name);
  if(children.length)label.append(node('small',children.join(' · ')));
  const total=node('strong',familyMoney(group.cents/100),'credit-total');heading.append(label,total);
  const list=node('ul','','credit-receipts');
  const receiptLabelKey=r=>[r.date,r.method,r.amount].join('|'),labels=new Set(),repeatedLabels=new Set();
  for(const receipt of group.receipts){
   const key=receiptLabelKey(receipt);
   if(labels.has(key))repeatedLabels.add(key);else labels.add(key);
  }
  for(const receipt of group.receipts){
   const entry=node('li'),editable=canRecordPayment(),row=node(editable?'button':'div','','credit-receipt');
   const description=node('span','','book-label'),amount=node('span','','credit-value');
   const note=[familyDate(receipt.date)||'Date unrecorded'];
   if(receipt.amount>receipt.unapplied)note.push(familyMoney(receipt.amount)+' training total');
   if(repeatedLabels.has(receiptLabelKey(receipt)))note.push('Ref …'+receipt.id.slice(-6));
   description.append(node('strong',receipt.method||'Payment'),node('small',note.join(' · ')));
   const balance=node('strong',familyMoney(receipt.unapplied));
   amount.append(balance,node('small',editable?'Choose sessions':'Left to assign'));
   row.append(description,amount);
   if(editable)attachReceiptAllocation(entry,receipt,group.name,null,row,(cents,saved)=>{
    group.cents+=cents-Math.round(receipt.unapplied*100);receipt.unapplied=cents/100;
    if(saved){renderBooks();return;}
    balance.textContent=familyMoney(receipt.unapplied);total.textContent=familyMoney(group.cents/100);showCreditTotal();
   });else entry.append(row);
   list.append(entry);
  }
  item.append(heading,list);return item;
 }
 function renderBooks(keepAccounts=false){
  showBooksExport();
  if(!canViewBooks()||tab!=='books'||!booksRows)return;
  const filter=$('books-filter').value,query=$('books-search').value.trim().toLocaleLowerCase();
  const credit=booksMode==='unapplied';
  for(const tile of $('books-summary').querySelectorAll('[data-book-filter]'))tile.setAttribute('aria-pressed',String(!credit&&tile.dataset.bookFilter===filter));
  if(credit){renderUnappliedReceipts(query);return;}
  const visible=booksRows.filter(row=>matchesBookFilter(row,filter)&&(!query||
   [row.familyName,row.contact?.guardian,row.playerName,row.sessionGroupLabel,bookSessionLabel(row),row.coveredDates,row.date,row.location].filter(Boolean).join(' ').toLocaleLowerCase().includes(query)));
  const grouped=booksMode==='family'||booksMode==='session';
  const groups=groupBookRows(visible,booksMode==='session'?'session':'family');
  if(filter==='attention')for(const group of groups)group.rows.sort((a,b)=>Number(b.amountDue>0)-Number(a.amountDue>0)||Number(b.amountUpcoming>0)-Number(a.amountUpcoming>0));
  const items=grouped?groups:groups.flatMap(group=>group.rows);
  const shown=items.slice(0,booksLimit);
  $('books-clear-search').hidden=!query;
  const decisions=filter==='review'||filter==='resolved';
  const canPay=booksMode==='family'&&!decisions&&canRecordPayment();
  const accounts=booksMode==='family'?indexBookAccounts(booksRows):null;
  const openKeys=keepAccounts===true?new Map(Array.from($('books-list').querySelectorAll('[data-account] > details[open]'),el=>[
   el.parentElement.dataset.account,new Set(Array.from(el.querySelectorAll('.statement-receipt[open][data-record]'),receipt=>receipt.dataset.record))
  ])):null;
  const payers=canPay?new Map(unpaidByFamily(booksRows,true).map(family=>[payerOf(family),family])):null;
  $('books-register').dataset.payments=String(canPay);
  $('books-columns').hidden=!grouped||!shown.length||decisions;
  $('books-list').replaceChildren(...shown.map(item=>grouped?bookGroup(item,booksMode,payers,accounts,openKeys):bookRecord(item,booksMode)));
  $('books-more').hidden=items.length<=booksLimit;
  const displayed=grouped?shown.reduce((n,g)=>n+g.rows.length,0):shown.length;
  const groupedCount=booksMode==='family'?(items.length===1?' account':' accounts'):(items.length===1?' session group':' session groups');
  const count=visible.length+(visible.length===1?' record':' records');
  $('books-status').textContent=displayed<visible.length?'Showing '+displayed+' of '+count:visible.length?(grouped?items.length+groupedCount+' · ':'')+count:query?'No records match your search.':filter==='review'?'No payment issues need review.':'No records match this status.';
 }
 function unpaidByFamily(rows,includeUpcoming=false){
  const families=new Map(),bookings=new Set();
  for(const row of rows.filter(row=>sessionDue(row)||includeUpcoming&&advanceLimit(row)>0)){
   if(row.bookingId&&bookings.has(row.bookingId))continue;
   if(row.bookingId)bookings.add(row.bookingId);
   const key=row.familyId||row.playerId||row.bookingId||row;
   if(!families.has(key))families.set(key,{id:row.familyId,name:'',cents:0,rows:[]});
   const family=families.get(key);
   family.cents+=Math.round((row.amountDue||0)*100);family.rows.push(row);
  }
  for(const family of families.values()){
   const name=family.rows.find(row=>row.familyName?.trim())?.familyName.trim();
   const children=[...new Set(family.rows.map(row=>row.playerName?.trim()).filter(Boolean))];
   family.name=name||children.join(' & ')||'Name unconfirmed';
  }
  return [...families.values()].sort((a,b)=>a.name.localeCompare(b.name));
 }
 function renderBookingList(report,selected,kind,id,preserveForm){
  const list=$('unpaid-booking-list');
  if(kind!=='booking'&&selected.length){
   const key=el=>el.closest('.statement-section')?.querySelector('h3')?.textContent+'|'+el.dataset.record;
   const expanded=new Set(preserveForm?Array.from(list.querySelectorAll('details[open][data-record]'),key):[]);
   const item=node('li');item.append(familyStatement(selected,(report.receipts||[]).filter(row=>matchesTarget(row,kind,id)),report.asOf||'',report.complete!==false));
   for(const detail of item.querySelectorAll('details[data-record]'))if(expanded.has(key(detail)))detail.open=true;
   list.replaceChildren(item);
  }else list.replaceChildren(...selected.map(row=>row.status==='review'&&!row.historyOnly?bookRecord(row,'booking'):bookEntry(row)));
 }
 function renderSelectedBalance(report,preserveForm=false){
  const [kind,id]=bookTarget.split('-');
  const seen=new Set(),selected=report.rows.filter(row=>{
   if(!matchesTarget(row,kind,id)||row.bookingId&&seen.has(row.bookingId))return false;
   if(row.bookingId)seen.add(row.bookingId);
   return true;
  });
  const [family]=unpaidByFamily(selected,true);
  const status=$('selected-balance-status');
  if(family&&canRecordPayment()&&(expandPayment||preserveForm&&$('payment-entry').open)){
   // Let the browser paint the payment controls before constructing the complete statement.
   const selection=selectedDetail;
   if(!preserveForm)$('unpaid-booking-list').replaceChildren();
   requestAnimationFrame(()=>setTimeout(()=>{
    if(selection===selectedDetail&&canViewBooks())renderBookingList(report,selected,kind,id,preserveForm);
   },0));
  }else renderBookingList(report,selected,kind,id,preserveForm);
  if(!family){
   $('unpaid-bookings-title').textContent=selected[0]?.familyName||selected[0]?.playerName||paymentFamily?.name||'Booking details';
   status.textContent=selected.length?'':'No bookings remain in this selection.';
   paymentFamily=null;$('selected-balance').textContent='';$('payment-entry').hidden=true;return;
  }
  status.textContent='';$('selected-balance').textContent=family.cents?familyMoney(family.cents/100)+' owing':'Nothing due now';
  $('unpaid-bookings-title').textContent=family.name;
  const samePayer=paymentFamily&&(family.id?family.id===paymentFamily.id:!paymentFamily.id&&family.rows[0].playerId===paymentFamily.rows[0].playerId);
  if(savingFor(payerOf(family))||displayedUnpaid?.pendingPayments?.some(p=>(p.familyId||p.playerId)===payerOf(family))){
   paymentFamily=null;$('payment-entry').hidden=true;
   status.textContent='Check this payment in Overview.';return;
  }
  if(preserveForm&&paymentFamily){
   const refreshed=new Map(family.rows.map(row=>[row.bookingId,row]));
   const existingUnchanged=samePayer&&paymentFamily.rows.every(old=>{
    const row=refreshed.get(old.bookingId);
    return row&&old.amountDue===row.amountDue&&advanceLimit(old)===advanceLimit(row)&&old.date===row.date;
   });
   if(existingUnchanged&&family.rows.length===paymentFamily.rows.length){paymentFamily=family;return;}
   // The first full statement can add pay-ahead options to an unchanged due-only preview.
   if(!existingUnchanged||family.cents!==paymentFamily.cents)status.textContent='The balance changed. Review the updated amount before recording a payment.';
  }
  const target=$('payment-target').value;
  const keepDraft=preserveForm&&samePayer&&$('payment-entry').open&&(!target||target===chooseSessions||family.rows.some(row=>row.bookingId===target));
  setupPaymentForm(family,keepDraft);
  if(!keepDraft)$('payment-entry').open=expandPayment&&!$('payment-entry').hidden;
  expandPayment=false;
  if(!preserveForm)$('unpaid-bookings-title').focus();
 }
 function setupPaymentForm(family,keepDraft=false){
  paymentFamily=family;
  const entry=$('payment-entry');entry.hidden=!canRecordPayment()||!(family.id||family.rows[0]?.playerId);
  const form=$('booking-payment-form'),select=$('payment-target');
  const target=keepDraft?select.value:bookTarget.startsWith('booking-')&&advanceLimit(family.rows[0])?family.rows[0].bookingId:'';
  const draft=new Map();
  if(keepDraft&&target===chooseSessions){
   for(const check of $('payment-lines').querySelectorAll('input:checked')){
    draft.set(check.value,check.closest('.payment-allocation').querySelector('input[type="number"]').value);
   }
   if([...draft.keys()].some(id=>!family.rows.some(row=>row.bookingId===id)))paymentAmountEdited=true;
  }
  $('payment-lines').replaceChildren();
  if(!keepDraft){form.reset();paymentAmountEdited=false;entry.open=false;}
  $('payment-result').textContent='';
  if(entry.hidden)return;
  const options=[];
  if(family.rows.some(sessionDue))options.push(new Option('Due now · oldest first',''));
  for(const row of family.rows){
   const advance=advanceLimit(row);
   options.push(new Option([advance?(row.amountDue>0?'Outstanding':'Pay ahead'):'Due now',row.pastBookingBalance?'Earlier camp':row.sessionLabel,
    familyDate(row.date),row.playerName,familyMoney(advance||row.amountDue)].filter(Boolean).join(' · '),row.bookingId));
  }
  if(family.rows.length>1||target===chooseSessions)options.splice(1,0,new Option('Choose sessions',chooseSessions));
  select.replaceChildren(...options);
  $('payment-target-label').hidden=family.rows.length===1&&!advanceLimit(family.rows[0])&&target!==chooseSessions;
  if(options.some(option=>option.value===target))select.value=target;
  if(target===chooseSessions)renderPaymentChoices(draft);
  $('payment-date').max=today();if(!keepDraft)$('payment-date').value=today();
  updatePaymentForm(true);
 }
 function paymentChoice(list,caption,value,limit,amountLabel,single,draftValue){
  const line=node('div','','payment-allocation'),label=node('label'),check=node('input'),amount=node('input');
  check.type=single?'radio':'checkbox';if(single)check.name='destination';
  check.value=value;check.checked=draftValue!==undefined;label.append(check,caption);
  amount.type='number';amount.inputMode='decimal';amount.min='0.01';amount.max=limit.toFixed(2);amount.step='0.01';
  amount.required=true;amount.disabled=!check.checked;amount.hidden=!check.checked;amount.value=draftValue||'';
  amount.setAttribute('aria-label',amountLabel);
  line.append(label,amount);list.append(line);return line;
 }
 function renderPaymentChoices(draft=new Map(),list=$('payment-lines'),family=paymentFamily,single=false){
  for(const row of family.rows){
   const advance=advanceLimit(row),limit=advance||row.amountDue;
   const name=node('span');
   const session=bookSessionLabel(row);
   const timing=advance?(row.amountDue>0?familyMoney(row.amountDue)+' due now · '+familyMoney(limit-row.amountDue)+' due later':'Pay ahead'):'Due now';
   name.append(node('strong',row.playerName||family.name),node('small',session),node('small',advance&&row.amountDue>0?timing:timing+' · '+familyMoney(limit)));
   const line=paymentChoice(list,name,row.bookingId,limit,'Amount for '+[row.playerName,session].filter(Boolean).join(' · '),single,draft.get(row.bookingId));
   if(advance)line.dataset.timing='advance';
  }
 }
 function readPaymentChoices(list){
  const items=[];let sum=0,invalid=false,returning=false;
  for(const check of list.querySelectorAll('input:checked')){
   const line=check.closest('.payment-allocation'),amount=line.querySelector('input[type="number"]');
   returning=line.dataset.returnCredit==='true';
   if(!amount.validity.valid){invalid=true;continue;}
   const applyCents=Math.round(amount.valueAsNumber*100);
   sum+=applyCents;if(returning)continue;
   items.push({bookingId:check.value,applyCents,dueCents:Math.round(Number(amount.max)*100),
    ...(line.dataset.timing?{timing:line.dataset.timing}:{})});
  }
  return {items,sum,invalid,returning};
 }
 function selectedPaymentItems(total){
  if(!$('payment-lines').childElementCount)renderPaymentChoices();
  const {items,sum,invalid}=readPaymentChoices($('payment-lines'));
  total.removeAttribute('max');
  if(!paymentAmountEdited)total.value=sum?(sum/100).toFixed(2):'';
  const difference=Math.round(total.valueAsNumber*100)-sum;
  let message='';
  if(invalid)message='Enter an amount within the balance for each selected session.';
  else if(!items.length)message='Choose at least one session.';
  else if(!Number.isFinite(difference))message='Enter the total payment received.';
  else if(difference>0&&!paymentFamily.id)message=familyMoney(difference/100)+' left to assign.';
  else if(difference<0)message='Assigned '+familyMoney(-difference/100)+' more than the payment received.';
  total.setCustomValidity(message);
  $('payment-submit').disabled=!!message;
  $('payment-split').textContent=message||familyMoney(sum/100)+' across '+items.length+(items.length===1?' session.':' sessions.')+(difference>0?' '+familyMoney(difference/100)+' remains as credit.':'');
  return message?[]:items;
 }
 function updatePaymentForm(fillAmount=false){
  if(!paymentFamily)return [];
  const transfer=$('payment-method').querySelector('input:checked')?.value==='E-transfer';
  $('payment-ref-label').hidden=!transfer;$('payment-reference').required=transfer;
  const target=$('payment-target').value,amount=$('payment-amount');
  const custom=target===chooseSessions;
  $('payment-allocations').hidden=!custom;$('payment-allocations').disabled=!custom;
  if(custom)return selectedPaymentItems(amount);
  amount.setCustomValidity('');$('payment-submit').disabled=false;
  const rows=paymentFamily.rows.filter(r=>target?r.bookingId===target:sessionDue(r))
   .sort((a,b)=>String(a.date||'').localeCompare(String(b.date||''))||a.bookingId.localeCompare(b.bookingId));
  const available=r=>Math.round(((target&&advanceLimit(r))||r.amountDue)*100);
  const max=rows.reduce((sum,r)=>sum+available(r),0);
  if(paymentFamily.id)amount.removeAttribute('max');else amount.max=(max/100).toFixed(2);
  if(fillAmount&&!paymentAmountEdited)amount.value=(max/100).toFixed(2);
  let left=Math.round(amount.valueAsNumber*100);
  const items=[];
  if(left>0&&(paymentFamily.id||left<=max))for(const row of rows){
   const dueCents=available(row),applyCents=Math.min(dueCents,left);
   items.push({bookingId:row.bookingId,applyCents,dueCents,...(target&&advanceLimit(row)>0?{timing:'advance'}:{})});
   left-=applyCents;
   if(!left)break;
  }
  const split=$('payment-split');
  const describe=(row,item)=>(row.pastBookingBalance?'Earlier camp':familyDate(row.date))+' · '+row.playerName+' · '+familyMoney(item.applyCents/100);
  if(items.length>1){
   const details=node('details');
   details.open=!!split.querySelector('details[open]');
   details.append(node('summary','Apply '+familyMoney(amount.valueAsNumber)+' across '+items.length+' sessions'));
   details.addEventListener('toggle',()=>{
    if(!details.open||details.children.length>1)return;
    const lines=node('ul');
    for(const [index,item] of items.entries())lines.append(node('li',describe(rows[index],item)));
    details.append(lines);
   });
   split.replaceChildren(details);
  }else split.textContent=items.length?'Apply to '+describe(rows[0],items[0]):'Available balance: '+familyMoney(max/100);
  if(left>0&&items.length)split.append(node('p',familyMoney(left/100)+' remains as credit. Split payments across players need review.'));
  return items;
 }
 function togglePaymentChoice(check,list,limit){
   const amount=check.closest('.payment-allocation').querySelector('input[type="number"]');
   amount.hidden=amount.disabled=!check.checked;
   if(check.checked&&!amount.value){
    let available=Number(amount.max);
    if(Number.isFinite(limit)){
     let remaining=limit;
     for(const input of list.querySelectorAll('input[type="number"]:enabled'))if(input!==amount)remaining-=Math.round((input.valueAsNumber||0)*100);
     available=Math.min(available,remaining/100);
    }
    amount.value=available>0?available.toFixed(2):'';
   }
 }
 $('booking-payment-form').addEventListener('input',event=>{
  if(event.target.matches('#payment-lines input[type="checkbox"]'))togglePaymentChoice(event.target,$('payment-lines'),paymentAmountEdited?Math.round($('payment-amount').valueAsNumber*100):null);
  if(event.target===$('payment-amount'))paymentAmountEdited=true;
  updatePaymentForm(event.target===$('payment-target'));
 });
 function refreshPaymentBalances(snapshot){
  if(snapshot&&(!newestReceiptTime||snapshot.checkedAt>=newestReceiptTime)){
   newestReceiptTime=snapshot.checkedAt||0;displayedUnpaid=snapshot;
  }
  if(data){delete data.unpaid;delete data.openingBalanceRead;}
  if(openingView){
   if(!openingView.target)showUnpaid(displayedUnpaid||{rows:[]});
   readOpeningBalances(openingView);
  }else if(tab==='home'){
   homeUnpaidState='idle';loadBooks(true);
  }else if(data){
   if(displayedUnpaid)data.unpaid={...displayedUnpaid,refresh:true};
   if(tab==='books')loadBooks();
  }
 }
 function confirmedReceiptBalance(confirmation,snapshot,payer){
  if(Number.isSafeInteger(confirmation?.remainingDueCents)&&confirmation.remainingDueCents>=0)return confirmation;
  if(!Number.isFinite(snapshot?.checkedAt)||!Array.isArray(snapshot.rows))return null;
  // Older receipts carry a checked unpaid list. It can establish what is due now,
  // but only the complete account can certify that a family is paid in full.
  const rows=snapshot.rows.filter(row=>(row.familyId||row.playerId)===payer);
  const [family]=unpaidByFamily(rows);
  const remainingDueCents=family?.cents??0;
  return Number.isSafeInteger(remainingDueCents)?{remainingDueCents}:null;
 }
 function receiptBalanceText(balance){
  if(!balance)return 'Checking balance…';
  if(balance.remainingDueCents>0)return familyMoney(balance.remainingDueCents/100)+' still owing.';
  if(balance.balanceNeedsReview)return 'See balance in Books.';
  if(Number.isSafeInteger(balance.dueLaterCents)&&balance.dueLaterCents>0)return 'Nothing due now. '+familyMoney(balance.dueLaterCents/100)+' due later.';
  return balance.paidInFull===true?'Paid in full.':'Nothing due now.';
 }
 function paymentLinkItem(){
  const item=node('li'),link=node('a','','recent-payment-link');
  link.append(node('span','','recent-payment-payer'),node('small','','recent-payment-meta'),node('strong','','recent-payment-amount'));
  item.append(link);return item;
 }
 function setPaymentLink(item,href,payer,amount,date,method,matchedName){
  const link=item.firstElementChild,meta=[familyDate(date),method,matchedName].filter(Boolean).join(' · ');
  link.href=href;link.setAttribute('aria-label',[payer,amount,meta,'View receipt'].filter(Boolean).join(', '));
  const [name,description,value]=link.children;
  if(name.textContent!==payer)name.textContent=payer;
  if(description.textContent!==meta)description.textContent=meta;
  description.hidden=!meta;
  if(value.textContent!==amount)value.textContent=amount;
 }
 function displayRecentPayments(rows){
  const seen=new Set();
  recentPayments=rows.filter(row=>{
   if(!row||seen.has(row.receiptId)||!Number.isSafeInteger(row.amountCents)||row.amountCents<=0||
    !confirmedReceiptHref(row.familyId?'family-'+row.familyId:'player-'+row.playerId,row.receiptId))return false;
   seen.add(row.receiptId);return true;
  }).sort((a,b)=>(b.recordedAt||0)-(a.recordedAt||0)).slice(0,3);
  const list=$('home-recent-payments-list');
  const existing=new Map(Array.from(list.children,item=>[item.dataset.receipt,item]));
  const focus=list.contains(document.activeElement)?document.activeElement:null;
  recentPayments.forEach((row,index)=>{
   let item=existing.get(row.receiptId);
   if(!item){
    item=paymentLinkItem();item.dataset.receipt=row.receiptId;
   }
   existing.delete(row.receiptId);
   setPaymentLink(item,confirmedReceiptHref(row.familyId?'family-'+row.familyId:'player-'+row.playerId,row.receiptId),
    row.payerName||(row.familyId?'Family':'Player'),familyMoney(row.amountCents/100),row.date,row.method);
   if(list.children[index]!==item)list.insertBefore(item,list.children[index]||null);
  });
  for(const item of existing.values())item.remove();
  $('home-recent-payments').hidden=!recentPayments.length||!!openingView?.target;
  if(focus&&document.activeElement!==focus){
   (focus.isConnected?focus:list.querySelector('a'))?.focus({preventScroll:true});
  }
 }
 function readRecentPayments(result){
  if(!Array.isArray(result.recentPayments)||!canViewBooks())return;
  const checkedAt=Number.isFinite(result.checkedAt)?result.checkedAt:0;
  if(checkedAt<recentPaymentsCheckedAt)return;
  recentPaymentsCheckedAt=checkedAt;
  // An Overview check started before a confirmed save can arrive after its receipt.
  const retained=recentPayments.filter(row=>row.confirmedAt>=checkedAt&&!result.recentPayments.some(item=>item?.receiptId===row.receiptId));
  displayRecentPayments([...retained,...result.recentPayments]);
 }
 function showPaymentConfirmation(save,confirmation,balance,checkedAt){
  const host=$('overview-payment-confirmation');
  if(Array.from(host.children).some(item=>item.dataset.receipt===save.command.id))return;
  const message=node('p');
  message.dataset.receipt=save.command.id;
  const payer=confirmation?.familyId||confirmation?.playerId?confirmation:save.command;
  const target=payer.familyId?'family-'+payer.familyId:'player-'+payer.playerId;
  const receiptId=confirmation?.receiptId;
  const href=receiptId&&confirmedReceiptHref(target,receiptId);
  const card=href?node('a','','confirmed-receipt-link'):message;
  let expiry,opened=false;
  function dismissSoon(){
   clearTimeout(expiry);
   if(href&&(card===document.activeElement||matchMedia('(hover: hover)').matches&&card.matches(':hover')))return;
   expiry=setTimeout(()=>message.remove(),6000);
  }
  if(href){
   card.href=href;
   card.addEventListener('click',event=>{
    if(event.defaultPrevented||event.button!==0||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
    event.preventDefault();
    if(!openConfirmedReceipt(target,receiptId))return;
    opened=true;clearTimeout(expiry);message.remove();
   });
   card.addEventListener('focus',()=>clearTimeout(expiry));
   card.addEventListener('blur',dismissSoon);
   card.addEventListener('pointerenter',event=>{if(event.pointerType!=='touch')clearTimeout(expiry);});
   card.addEventListener('pointerleave',dismissSoon);
   card.addEventListener('pointerdown',()=>clearTimeout(expiry));
   card.addEventListener('pointerup',dismissSoon);
   card.addEventListener('pointercancel',dismissSoon);
   message.append(card);
  }
  card.append(node('strong','Payment confirmed.'));
  const receiptName=typeof confirmation?.payerName==='string'?confirmation.payerName.trim():'';
  const payerName=!receiptName||receiptName==='Family'||receiptName==='Player'?save.name||receiptName:receiptName;
  if(href){
   const confirmedAt=checkedAt||confirmation.recordedAt||Date.now();
   displayRecentPayments([{receiptId,familyId:payer.familyId,playerId:payer.playerId,payerName,amountCents:confirmation.amountCents,date:confirmation.date||save.command.date,
    method:confirmation.method||save.command.method,recordedAt:confirmation.recordedAt||confirmedAt,confirmedAt},...recentPayments]);
  }
  if(payerName&&Number.isSafeInteger(confirmation?.amountCents)&&confirmation.amountCents>0){
   card.append(' ',node('span',payerName+' paid '+familyMoney(confirmation.amountCents/100)+'.','confirmed-payment-amount'));
  }
  const line=node('span','','receipt-balance');
  card.append(' ',line);
  if(href)card.append(' ',node('span','View receipt','receipt-link-label'));
  function display(checked){
   if(opened)return;
   line.textContent=receiptBalanceText(checked);
   if(!message.isConnected)host.append(message);
   dismissSoon();
  }
  display(balance);
  if(!balance)save.updateConfirmation=display;
 }
 function expectedPaymentBalance(command){
  if(!command.items?.length||command.receiptId)return;
  const kind=command.familyId?'family':'player',payer=command.familyId||command.playerId;
  let rows,total;
  if(paymentFamily&&payerOf(paymentFamily)===payer&&bookTarget===kind+'-'+payer){
   rows=paymentFamily.rows;
  }else if(paymentFamily&&payerOf(paymentFamily)===payer&&bookTarget.startsWith('booking-')&&Number.isSafeInteger(selectedDetail?.payerDueCents)){
   rows=paymentFamily.rows;total=selectedDetail.payerDueCents;
  }else{
   const all=booksRows||(Number.isFinite(displayedUnpaid?.checkedAt)?displayedUnpaid.rows:null);
   if(!all)return;
   rows=all.filter(row=>matchesTarget(row,kind,payer));
  }
  const [family]=unpaidByFamily(rows);
  const dueByBooking=new Map((family?.rows||[]).map(row=>[row.bookingId,Math.round(row.amountDue*100)]));
  let remaining=total??family?.cents??0;
  for(const item of command.items){
   const due=dueByBooking.get(item.bookingId);
   if(due===undefined&&item.timing!=='advance')return;
   // An advance can cover the due-now portion of its own booking as well as future visits.
   remaining-=Math.min(due||0,item.applyCents);
  }
  if(Number.isSafeInteger(remaining)&&remaining>=0)return remaining;
 }
 async function submitBookingPayment(command,payer,name,{recover=false,attempt=0,inline=false,expectedDueCents}={}){
  if(!canRecordPayment())return;
  const existing=savingFor(payer);
  if(existing&&(existing.command.id!==command.id||existing.state!=='retry'))return {error:'Another payment for this account is being checked.'};
  const save={command,payer,name,state:'saving',expectedDueCents:existing?.expectedDueCents??expectedDueCents??expectedPaymentBalance(command)};
  paymentSaves.set(command.id,save);
  observedPayments.add(command.id);
  try{
   const confirmation=api('booking-payment',command.items?{...command,payerName:name}:command);
   if(!recover&&!inline){
    const snapshot=displayedUnpaid||{rows:paymentFamily?.rows||[]};
    $('home-unpaid').open=true;
    if(openingView?.target)returnToOpeningOverview(true);
    if(!openingView&&tab!=='home'){data.unpaid={...snapshot,refresh:!displayedUnpaid};go('home');}
    else showUnpaid(snapshot);
    $('home-unpaid-list').querySelector('[data-payment-id="'+command.id+'"]')?.focus({preventScroll:true});
   }
   const receipt=await confirmation;
   if(paymentSaves.get(command.id)!==save||!canRecordPayment())return;
   if(receipt?.saved!==true)throw Error('Payment confirmation is unavailable.');
   if(receipt.allocationSaved){
    paymentSaves.delete(command.id);notice('Allocation saved.');refreshReceiptBalances();return;
   }
   const snapshot=Number.isFinite(receipt.balanceSnapshot?.checkedAt)&&Array.isArray(receipt.balanceSnapshot.rows)?receipt.balanceSnapshot:null;
   const payerBalance=receipt.payerBalance;
   const verifiedPayer=Number.isFinite(payerBalance?.checkedAt)&&(payerBalance.familyId||payerBalance.playerId)===payer&&
    Array.isArray(payerBalance.rows)&&payerBalance.rows.every(row=>matchesTarget(row,payerBalance.familyId?'family':'player',payer));
   const scoped=displayedUnpaid&&verifiedPayer;
   if(scoped&&!(confirmedPayerBalances.get(payer)?.checkedAt>payerBalance.checkedAt)){
    confirmedPayerBalances.set(payer,{...payerBalance,paymentId:command.id});
   }
   if(snapshot||scoped)paymentSaves.delete(command.id);
   else save.state='checking';
   const openFamily=activeFamilyId;
   resetFamilyRecords();
   if(tab==='families')showFamilyView(openFamily);
   if(openingView)$('opening-roster-status').textContent=rosterLoadFailed?'Payment saved. Roster unavailable.':'Payment saved. Loading roster…';
   const balance=confirmedReceiptBalance(receipt.paymentConfirmation,verifiedPayer?payerBalance:snapshot,payer);
   showPaymentConfirmation(save,receipt.paymentConfirmation,balance,verifiedPayer?payerBalance.checkedAt:snapshot?.checkedAt);
   if(openingView?!openingView.target:tab==='home'){
    $('global-error').hidden=true;$('global-error').textContent='';$('notice').hidden=true;
   }else notice('Payment recorded.');
   attentionTime=0;
   refreshPaymentBalances(snapshot);
   return {saved:true,snapshot:snapshot||(scoped?payerBalance:null)};
  }catch(error){
   if(paymentSaves.get(command.id)!==save||!canRecordPayment())return;
   if(error.code==='ACCESS_DENIED'){hideRestrictedBooks();return;}
   const uncertain=!error.status||error.status>=500||error.status===429;
   if(recover&&uncertain&&attempt<2){
    setTimeout(()=>{
     if(paymentSaves.get(command.id)!==save||!canRecordPayment())return;
     save.state='retry';submitBookingPayment(command,payer,name,{recover:true,attempt:attempt+1});
    },attempt===0?2000:6000);
    return;
   }
   if(uncertain)save.state='retry';
   else paymentSaves.delete(command.id);
   if(!inline)notice(uncertain?'Payment confirmation is unavailable. Retry the same payment from Overview.':error.message,true);
   refreshPaymentBalances(null);
   return {retry:uncertain,error:error.message};
  }
 }
 $('booking-payment-form').addEventListener('submit',event=>{
  event.preventDefault();if(!canRecordPayment()||!paymentFamily||savingFor(payerOf(paymentFamily)))return;
  const items=updatePaymentForm();if(!items.length)return;
  const method=$('payment-method').querySelector('input:checked')?.value||'';
  const command={id:crypto.randomUUID(),...(paymentFamily.id?{familyId:paymentFamily.id}:{playerId:paymentFamily.rows[0].playerId}),date:$('payment-date').value,method,
   reference:method==='E-transfer'?$('payment-reference').value.trim().toUpperCase():'',items,
   ...(paymentFamily.id&&Math.round($('payment-amount').valueAsNumber*100)>items.reduce((sum,item)=>sum+item.applyCents,0)?{receivedCents:Math.round($('payment-amount').valueAsNumber*100)}:{})};
  submitBookingPayment(command,payerOf(paymentFamily),paymentFamily.name);
 });
 // The same interactive balance card is shown before and after the roster arrives.
 let openingView=null;
 function setOpeningPage(books){
  const view=books?'books':'home';
  $('opening-overview').classList.toggle('opening-books',books);
  $('home-recent-payments').hidden=books||!recentPayments.length;
  $('opening-title').textContent=titles[view][1];
  const nav=$('navigation').querySelector('[data-tab="'+view+'"]');
  $('opening-location').replaceChildren(...Array.from(nav.children,child=>child.cloneNode(true)));
 }
 function closeOpeningView(){
  if(!openingView)return;
  restoreOpeningBooking();
  openingView.marker.replaceWith($('home-attention'));
  openingView.recentMarker.replaceWith($('home-recent-payments'));
  $('opening-overview').hidden=true;$('opening-roster-retry').hidden=true;
  openingView=null;
 }
 function startOpeningView(snapshot,canRecord){
  document.getElementById("app").style.removeProperty('--overview-scroll-space');
  if(!hasFinanceRole())return null;
  booksDenied=false;
  const marker=document.createComment('Overview attention'),card=$('home-attention');
  const recentMarker=document.createComment('Recent payments'),recent=$('home-recent-payments');
  card.before(marker);
  recent.before(recentMarker);
  const state={marker,recentMarker,snapshot,canRecord,target:'',latest:null};
  openingView=state;
  $('opening-content').prepend(card,recent);
  setOpeningPage(false);
  $('login').hidden=true;$('boot').hidden=true;$('opening-overview').hidden=false;
  $('opening-roster-status').textContent='Loading roster…';
  $('home-unpaid').open=true;
  if(snapshot)showUnpaid(snapshot);
  readOpeningBalances(state);
  return state;
 }
 function balanceStatus(last,activity){
  return Number.isFinite(last?.checkedAt)?'Last checked '+when(last.checkedAt)+(activity?' · '+activity:''):activity;
 }
 function unpaidLoading(previous){
  homeUnpaidState='loading';$('home-unpaid-retry').hidden=true;
  const firstRead=!previous&&!paymentSaves.size;
  $('home-unpaid').classList.toggle('awaiting-balances',firstRead);
  if(firstRead){$('home-unpaid-label').textContent='Unpaid sessions';$('home-unpaid').hidden=false;updateHomeAttention();}
  $('home-unpaid-status').textContent=balanceStatus(previous,previous?'Updating…':'Checking balances…');
 }
 function unpaidFailed(previous){
  homeUnpaidState='failed';$('home-unpaid-retry').hidden=false;
  $('home-unpaid').classList.remove('awaiting-balances');
  if(!unpaidFamilies.length&&!paymentSaves.size)$('home-unpaid-label').textContent='Check unpaid sessions';
  $('home-unpaid').hidden=false;updateHomeAttention();
  $('home-unpaid-status').textContent=balanceStatus(previous,'Could not update balances.');
 }
 function readOpeningBalances(state){
  state.snapshot=displayedUnpaid;state.latest=null;state.error=null;
  unpaidLoading(displayedUnpaid);
  const checking=paymentsAwaitingBalance();
  const read=api('session-books',{view:'unpaid'},false,true,'','last-checked').then(result=>{
   if(!Array.isArray(result.rows))throw Error('Books unavailable.');
   if(state.read===read){
    finishBalanceCheck(checking,result);
    state.latest=result;
    if(openingView===state&&!state.target)showUnpaid(result,true);
   }
   return {result};
  }).catch(error=>{
   if(openingView===state&&state.read===read){
    if(error.status===403||error.code==='ACCESS_DENIED'){state.denied=true;booksDenied=true;resetBooks();$('boot').hidden=false;}
    else {state.error=error;if(!state.target)unpaidFailed(displayedUnpaid);}
   }
   return {error};
  });
  state.read=read;
 }
 function restoreOpeningBooking(){
  const state=openingView;
  if(!state?.bookingMarker)return;
  state.bookingMarker.replaceWith($('unpaid-bookings'));
  state.bookingMarker=null;
  setOpeningPage(false);
  showBooksReturn(false);
 }
 function returnToOpeningOverview(paid=false){
  const state=openingView;
  if(!state?.target)return;
  const historyView=state.target==='payments',returnLink='#view=books&balance='+state.target;
  const receiptHref=confirmedReceiptHref(state.target,state.receiptId);
  booksRequest++;state.target='';state.receiptId='';bookTarget='';bookReceiptId='';selectedDetail=null;paymentFamily=null;
  restoreOpeningBooking();$('unpaid-bookings').hidden=true;
  history.replaceState(null,'','#view=home');
  if(!paid&&state.latest)showUnpaid(state.latest);
  else if(!paid&&state.error)unpaidFailed(displayedUnpaid);
  updateHomeAttention();
  if(!paid){
   if(historyView){$('home-all-payments').focus({preventScroll:true});return;}
   const recentLink=Array.from($('home-recent-payments-list').querySelectorAll('a')).find(link=>link.hash===receiptHref);
   if(recentLink)recentLink.focus({preventScroll:true});
   else restoreUnpaidFocus({element:$('opening-title'),href:returnLink});
  }
 }
 $('unpaid-bookings').querySelector('.books-return').addEventListener('click',event=>{
  if(event.defaultPrevented||event.button!==0||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
  if(event.currentTarget.hash===allPaymentsHref&&history.state?.fromPayments){
   event.preventDefault();history.back();return;
  }
  if(!openingView?.target)return;
  event.preventDefault();returnToOpeningOverview();
 });
 window.addEventListener('popstate',()=>{
  if(!openingView)return;
  const route=window.CoachNavigation?.parse(location.hash);
  if(route?.view==='books'&&route.bookTarget){
   if(route.bookTarget!==openingView.target||(route.receiptId||'')!==(openingView.receiptId||''))openOverviewBooks(route.bookTarget,route.receiptId,false);
  }else if(openingView.target){
   returnToOpeningOverview();
  }
 });
 function confirmedReceiptHref(target,receiptId){
  if(!/^(family|player)-rec[A-Za-z0-9]{14}$/.test(target)||!/^rec[A-Za-z0-9]{14}$/.test(receiptId))return '';
  return '#view=books&balance='+target+'&receipt='+receiptId;
 }
 function showBooksReturn(early=!!openingView){
  const back=$('unpaid-bookings').querySelector('.books-return');
  const historyReceipt=bookReceiptId&&history.state?.fromPayments&&location.hash===confirmedReceiptHref(bookTarget,bookReceiptId);
  back.href=historyReceipt?allPaymentsHref:early?'#view=home':'#view=books';
  back.textContent=historyReceipt?'← All payments':early?'← Overview':'← All Books';
 }
 function openConfirmedReceipt(target,receiptId){
  if(!confirmedReceiptHref(target,receiptId)||!canViewBooks())return false;
  openOverviewBooks(target,receiptId);
  return (tab==='books'||openingView?.target===target)&&bookTarget===target&&bookReceiptId===receiptId;
 }
 function openPaymentLink(event){
  const link=event.target.closest('a');
  if(!link||event.defaultPrevented||event.button!==0||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
  event.preventDefault();
  const route=new URLSearchParams(link.hash.slice(1));
  if(openConfirmedReceipt(route.get('balance'),route.get('receipt'))&&event.currentTarget.id==='payment-history-list'){
   history.replaceState({...history.state,fromPayments:true},'',link.hash);
   showBooksReturn();
  }
 }
 $('home-recent-payments-list').addEventListener('click',openPaymentLink);
 $('payment-history-list').addEventListener('click',openPaymentLink);
 $('home-all-payments').addEventListener('click',event=>{
  if(event.defaultPrevented||event.button!==0||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
  event.preventDefault();openOverviewBooks('payments');
 });
 function openOverviewBooks(target,receiptId='',push=true){
  if(!canViewBooks())return;
  const paymentHistoryView=target==='payments';
  if(!openingView){go('books',false,null,{bookTarget:target,receiptId,expandPayment:!paymentHistoryView&&!receiptId&&canRecordPayment()});return;}
  // The early shell can accept a tap before navigation has given Overview a history entry.
  if(push&&!openingView.target&&!location.hash)history.replaceState(history.state,'','#view=home');
  openingView.target=target;
  bookTarget=target;bookReceiptId=openingView.receiptId=receiptId;
  expandPayment=!paymentHistoryView&&!receiptId&&canRecordPayment();
  const detail=$('unpaid-bookings');
  if(!openingView.bookingMarker){
   openingView.bookingMarker=document.createComment('Selected booking');
   detail.before(openingView.bookingMarker);$('opening-content').append(detail);
  }
  setOpeningPage(true);$('home-attention').hidden=true;
  if(push)history.pushState(null,'',paymentHistoryView?allPaymentsHref:receiptId?confirmedReceiptHref(target,receiptId):'#view=books&balance='+target);
  loadBooks(false,receiptId||paymentHistoryView?null:bookingPreview(target));
  $('unpaid-bookings-title').focus({preventScroll:true});
 }
 $('home-unpaid-list').addEventListener('click',event=>{
  const link=event.target.closest('a');
  if(!link||event.defaultPrevented||event.button!==0||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
  const target=new URLSearchParams(link.hash.slice(1)).get('balance');
  if(!target||!canViewBooks())return;
  event.preventDefault();openOverviewBooks(target);
 });
 function familyBalanceTarget(family){
  return family.id?'family-'+family.id:family.rows[0].playerId?'player-'+family.rows[0].playerId:'booking-'+family.rows[0].bookingId;
 }
 function bookingPreview(target){
  const family=unpaidFamilies.find(item=>familyBalanceTarget(item)===target);
  return family?{rows:family.rows,checkedAt:displayedUnpaid?.checkedAt,complete:false}:null;
 }
 function unpaidNameHints(families){
  const byLabel=new Map(),hints=new Map();
  for(const [id,family] of families){
   const name=family.name.trim().toLocaleLowerCase(),key=JSON.stringify([name,family.save?'saving':family.cents]);
   if(!byLabel.has(key))byLabel.set(key,[]);
   byLabel.get(key).push({id,name,rows:family.rows||[]});
  }
  for(const accounts of byLabel.values()){
   if(accounts.length<2)continue;
   const seen=new Set(),repeated=new Set();
   for(const account of accounts){
    const players=account.rows.map(row=>row.playerName?.trim()).filter(value=>value&&value.toLocaleLowerCase()!==account.name);
    account.label=[...new Set(players)].sort().join(' & ');
    const key=account.label.toLocaleLowerCase();
    if(seen.has(key))repeated.add(key);
    seen.add(key);
   }
   for(const {id,label} of accounts){
    const ref=!label||repeated.has(label.toLocaleLowerCase())?'Account …'+id.slice(-6):'';
    hints.set(id,[label,ref].filter(Boolean).join(' · '));
   }
  }
  return hints;
 }
 function rememberUnpaidFocus(){
  const element=document.activeElement;
  if(!$('home-unpaid').contains(element))return null;
  return {element,href:element.closest('a')?.getAttribute('href'),save:element.closest('[data-payment-id]')?.dataset.paymentId};
 }
 function restoreUnpaidFocus(focus){
  if(!focus)return;
  const {element,href,save}=focus;
  if(document.activeElement===element&&element.getClientRects().length)return;
  const list=$('home-unpaid-list');
  let target=element;
  if(href)target=Array.from(list.querySelectorAll('a')).find(link=>link.getAttribute('href')===href);
  if(save){
   const row=Array.from(list.querySelectorAll('[data-payment-id]')).find(item=>item.dataset.paymentId===save);
   target=element.tagName==='BUTTON'?row?.querySelector('button')||row:row;
  }
  if(!target?.getClientRects().length)target=$('home-unpaid-label').getClientRects().length?$('home-unpaid-label'):$(openingView?'opening-title':'page-title');
  target.focus({preventScroll:true});
 }
 function renderUnpaidRows(updateSummary=false){
  const focus=rememberUnpaidFocus();
  const list=$('home-unpaid-list');
  const families=new Map(unpaidFamilies.map(family=>[payerOf(family)||familyBalanceTarget(family),family]));
  if(canRecordPayment()){
   for(const pending of displayedUnpaid?.pendingPayments||[]){
    if(pending.resumeOnOpen&&observedPayments.has(pending.id))continue;
    const payer=pending.familyId||pending.playerId||pending.id;
    families.set(payer,{...families.get(payer),name:pending.name,save:{payer,name:pending.name,command:{id:pending.id},state:'resume',expectedDueCents:pending.expectedDueCents}});
   }
   for(const save of paymentSaves.values())families.set(save.payer,{...families.get(save.payer),name:save.name,save});
  }
  if(updateSummary){
   const count=families.size;
   $('home-unpaid-label').textContent=count?'Unpaid sessions ('+count+(count===1?' family)':' families)'):'Payment to finish';
   $('home-unpaid').hidden=!count;
   updateHomeAttention();
  }
  if(!$('home-unpaid').open){list.replaceChildren();restoreUnpaidFocus(focus);return;}
  const hints=unpaidNameHints(families);
  const links=new Map(Array.from(list.querySelectorAll('li > a'),a=>[a.getAttribute('href'),a]));
  const rows=[];
  for(const [id,family] of [...families].sort((a,b)=>a[1].name.localeCompare(b[1].name))){
   const save=family.save,hint=hints.get(id)||'';
   if(save){
    const item=node('li'),row=node('div','','payment-saving-row'),name=node('span',family.name);
    if(hint)name.append(node('small',hint,'balance-player-context'));
    row.tabIndex=-1;row.dataset.paymentId=save.command.id;
    row.append(name);
    const needsAction=save.state==='retry'||save.state==='resume';
    const status=node(needsAction?'div':'strong','','payment-save-status');
    if(needsAction){
     const label=save.state==='retry'?'Retry save':'Check payment';
     const retry=node('button',label,'secondary');retry.type='button';
     retry.setAttribute('aria-label',label+' for '+[family.name,hint].filter(Boolean).join(' · '));
     retry.addEventListener('click',()=>submitBookingPayment(save.command,save.payer,save.name,{expectedDueCents:save.expectedDueCents}));
     status.append(retry);
    }else{
     status.append(node('span',save.state==='checking'?'Checking balance…':'Saving…'));
     status.setAttribute('role','status');
    }
    if(Number.isSafeInteger(save.expectedDueCents)&&save.expectedDueCents>=0){
     status.append(' ',node('span',familyMoney(save.expectedDueCents/100)+' expected owing','payment-estimate'));
    }
    row.append(status);
    item.append(row);rows.push(item);
   }else{
    const href='#view=books&balance='+familyBalanceTarget(family);
    let action=links.get(href);
    if(!action){
     action=node('a');action.href=href;
     action.append(node('span'),node('strong'));const item=node('li');item.append(action);
    }
    const name=action.firstElementChild,amount=action.lastElementChild;
    if(name.firstChild?.textContent!==family.name||(name.lastElementChild?.textContent||'')!==hint){
     name.textContent=family.name;
     if(hint)name.append(node('small',hint,'balance-player-context'));
    }
    const value=familyMoney(family.cents/100);
    if(amount.textContent!==value)amount.textContent=value;
    rows.push(action.parentElement);
   }
  }
  // Preserve the link under a finger while the balance check updates its amount.
  const wanted=new Set(rows);
  for(const item of Array.from(list.children))if(!wanted.has(item))item.remove();
  let next=list.firstElementChild;
  for(const item of rows){
   if(item===next)next=next.nextElementSibling;
   else list.insertBefore(item,next);
  }
  restoreUnpaidFocus(focus);
 }
 function showUnpaid(result,fresh=false){
  readRecentPayments(result);
  if(displayedUnpaid&&newestReceiptTime&&(result.checkedAt||0)<newestReceiptTime)result=displayedUnpaid;
  if(confirmedPayerBalances.size){
   // A receipt confirms one payer. Keep other rows and the time of their last whole-list check.
   const replacements=new Map();
   for(const [payer,balance] of confirmedPayerBalances){
    if((result.checkedAt||0)<=balance.checkedAt)replacements.set(payer,balance);
    else if(fresh){
     confirmedPayerBalances.delete(payer);
     newestReceiptTime=Math.max(newestReceiptTime,result.checkedAt);
    }
   }
   if(replacements.size){
    const rows=result.rows.filter(row=>!replacements.has(row.familyId||row.playerId));
    for(const balance of replacements.values())rows.push(...balance.rows);
    const pendingPayments=result.pendingPayments?.filter(p=>replacements.get(p.familyId||p.playerId)?.paymentId!==p.id);
    result={...result,rows,pendingPayments};
   }
  }
  displayedUnpaid=result;unpaidFamilies=unpaidByFamily(result.rows);homeUnpaidState='ready';$('home-unpaid-retry').hidden=true;
  $('home-unpaid').classList.remove('awaiting-balances');
  if(canRecordPayment())for(const pending of result.pendingPayments||[]){
   if(pending.resumeOnOpen&&!observedPayments.has(pending.id))submitBookingPayment({id:pending.id},pending.familyId||pending.playerId,pending.name,{recover:true,expectedDueCents:pending.expectedDueCents});
  }
  renderUnpaidRows(true);$('home-unpaid-status').textContent=balanceStatus(result,'');
 }
 // Only a live balance check started after the receipt was saved can clear its placeholder.
 const paymentsAwaitingBalance=()=>[...paymentSaves.values()].filter(save=>save.state==='checking');
 function finishBalanceCheck(saves,result){
  for(const save of saves){
   if(paymentSaves.get(save.command.id)!==save)continue;
   if(save.updateConfirmation){
    const verified=result.paymentBalances?.find(item=>item.id===save.command.id);
    const balance=confirmedReceiptBalance(verified,result,save.payer);
    if(!balance)continue;
    save.updateConfirmation(balance);
   }
   paymentSaves.delete(save.command.id);
  }
 }
 window.addEventListener('pageshow',event=>{
  if(!event.persisted||!canRecordPayment()||(!paymentSaves.size&&tab!=='home'))return;
  for(const save of [...paymentSaves.values()]){
   if(save.state==='checking')continue;
   save.state='retry';submitBookingPayment(save.command,save.payer,save.name,{recover:true});
  }
  refreshPaymentBalances(null);
 });
 function hideRestrictedBooks(){
  if(openingView)openingView.denied=true;
  booksDenied=true;resetBooks();
  if(loadingDesk&&!data)$('boot').hidden=false;
  $('nav-books').hidden=true;$('home-unpaid').hidden=true;
  if(tab==='books')go('home');
 }
 function renderSelectedReceipt(report,target,receiptId){
  showBooksReturn();
  const [kind,id]=target.split('-'),list=$('unpaid-booking-list'),status=$('selected-balance-status');
  const receipt=report.receipts?.find(row=>row.id===receiptId&&matchesTarget(row,kind,id));
  list.replaceChildren();
  if(!receipt){
   $('unpaid-bookings-title').textContent='Payment receipt';
   status.textContent='This receipt is unavailable for this account.';$('selected-balance-retry').hidden=false;
   return;
  }
  const rows=report.rows.filter(row=>matchesTarget(row,kind,id));
  const bookings=new Map(rows.filter(row=>row.bookingId).map(row=>[row.bookingId,row]));
  const name=receipt.accountName||rows[0]?.familyName||rows[0]?.playerName;
  $('unpaid-bookings-title').textContent=name?name+' · Payment receipt':'Payment receipt';
  const item=statementReceipt(receipt,bookings);
  const detail=item.querySelector('.statement-receipt');detail.open=true;
  list.append(item);status.textContent='';
  detail.querySelector('summary').focus();
 }
 async function loadSelectedBooking(preview){
  const target=bookTarget,receiptId=bookReceiptId,ticket=++booksRequest,status=$('selected-balance-status');
  const alreadyShown=selectedDetail?.target===target&&(selectedDetail.receiptId||'')===receiptId;
  const hasDetails=alreadyShown||!!preview;
  $('unpaid-bookings').hidden=false;$('books-directory').hidden=true;$('selected-balance-retry').hidden=true;
  if(!alreadyShown){
   selectedDetail=null;paymentFamily=null;
   if(preview){
    selectedDetail={target,checkedAt:preview.checkedAt};
    renderSelectedBalance(preview);
   }else{
    $('unpaid-booking-list').replaceChildren();$('payment-entry').hidden=true;
    $('unpaid-bookings-title').textContent=receiptId?'Payment receipt':'Outstanding sessions';$('selected-balance').textContent='';
   }
  }
  status.dataset.loading='true';
  status.textContent=receiptId?'Loading receipt…':hasDetails?balanceStatus(selectedDetail,'Updating booking details…'):'Loading booking details…';
  try{
   const result=await api('session-books',{view:'statement'},false,false,target,'',preview?.checkedAt);
   if(ticket!==booksRequest||!canViewBooks())return;
   if(!Array.isArray(result.rows))throw Error('Booking unavailable.');
   status.dataset.loading='false';
   selectedDetail={target,receiptId,checkedAt:result.checkedAt,payerDueCents:result.payerDueCents};
   if(receiptId){renderSelectedReceipt(result,target,receiptId);return;}
   renderSelectedBalance(result,hasDetails);
   if(!status.textContent)status.textContent=balanceStatus(selectedDetail,'');
  }catch(error){
   if(ticket!==booksRequest)return;
   if(error.status===403||error.code==='ACCESS_DENIED'){hideRestrictedBooks();return;}
   status.dataset.loading='false';
   status.textContent=receiptId?'This receipt could not load.':hasDetails?balanceStatus(selectedDetail,'Could not update booking details.'):'This balance could not load.';
   $('selected-balance-retry').hidden=false;
  }
 }
 function searchableName(name){
  return String(name||'').normalize('NFD').replace(/\p{M}/gu,'').toLocaleLowerCase().trim();
 }
 function renderPaymentHistory(){
  const list=$('payment-history-list'),count=$('payment-history-count'),more=$('payment-history-more');
  const focused=list.contains(document.activeElement)?document.activeElement.hash:'';
  const query=searchableName($('payment-history-search').value);
  const matches=query?paymentHistory?.filter(row=>(row.searchNames||[]).some(name=>searchableName(name).includes(query))||
   searchableName(row.accountName).includes(query)||row.date===query):paymentHistory;
  if(!matches){list.replaceChildren();count.textContent='';more.hidden=true;return;}
  const shown=matches.slice(0,paymentHistoryLimit);
  list.replaceChildren(...shown.map(row=>{
   const item=paymentLinkItem();
   const matchedName=query&&!searchableName(row.accountName).includes(query)?row.searchNames?.find(name=>searchableName(name).includes(query)):'';
   setPaymentLink(item,confirmedReceiptHref(row.familyId?'family-'+row.familyId:'player-'+row.playerId,row.id),
    row.accountName||(row.familyId?'Family':'Player'),familyMoney(row.amount),row.date,row.method,matchedName);
   return item;
  }));
  if(focused)(Array.from(list.querySelectorAll('a')).find(link=>link.hash===focused)||$('payment-history-search')).focus({preventScroll:true});
  more.hidden=shown.length===matches.length;
  count.textContent=matches.length?(more.hidden?'':'Showing '+shown.length+' of ')+matches.length+
   (matches.length===1?' payment':' payments'):/^\d{4}-\d{2}-\d{2}$/.test(query)?'No payments on that date.':query?'No payments match that name.':'No payments recorded yet.';
 }
 async function loadPaymentHistory(){
  const ticket=++booksRequest,status=$('selected-balance-status');
  selectedDetail=null;paymentFamily=null;
  $('books-directory').hidden=true;$('unpaid-bookings').hidden=false;$('payment-entry').hidden=true;
  $('unpaid-bookings-title').textContent='All payments';$('selected-balance').textContent='';
  $('selected-balance-retry').hidden=true;$('unpaid-booking-list').replaceChildren();
  showReadStatus(status,paymentHistory?'Updating payments…':'Loading payments…',true);
  renderPaymentHistory();
  try{
   const result=await api('session-books',{view:'payments'});
   if(ticket!==booksRequest||!canViewBooks())return;
   if(!Array.isArray(result.receipts))throw Error('Payments unavailable.');
   paymentHistory=result.receipts.filter(row=>row&&confirmedReceiptHref(row.familyId?'family-'+row.familyId:'player-'+row.playerId,row.id));
   renderPaymentHistory();showReadStatus(status);
  }catch(error){
   if(ticket!==booksRequest)return;
   if(error.status===403||error.code==='ACCESS_DENIED'){hideRestrictedBooks();return;}
   showReadStatus(status,paymentHistory?'Could not update payments. Showing the last checked list.':'Payment history could not load.');
   $('selected-balance-retry').hidden=false;
  }
 }
 $('payment-history-search').addEventListener('input',()=>{paymentHistoryLimit=booksPageSize;renderPaymentHistory();});
 $('payment-history-more').addEventListener('click',()=>{paymentHistoryLimit+=booksPageSize;renderPaymentHistory();});
 async function loadBooks(unpaid=false,preview=null){
  if(!canViewBooks()||(!openingView?.target&&tab!==(unpaid?'home':'books')))return;
  if(!unpaid){
   $('payment-history').hidden=bookTarget!=='payments';
   showBooksReturn();
   if(bookTarget==='payments')return loadPaymentHistory();
   $('selected-balance-status').hidden=false;
  }
  if(!unpaid&&bookTarget)return loadSelectedBooking(preview);
  let previous=unpaid?displayedUnpaid:null;
  if(unpaid&&data?.unpaid){
   previous=data.unpaid;delete data.unpaid;
   if(!previous.refresh){showUnpaid(previous);return;}
   homeUnpaidState='idle';
  }
  if(unpaid){
   if(homeUnpaidState==='loading'||homeUnpaidState==='ready')return;
   if(previous||paymentSaves.size)showUnpaid(previous||{rows:[]});
   unpaidLoading(previous);
  }
  const checking=unpaid?paymentsAwaitingBalance():[];
  const ticket=++booksRequest,list=$(unpaid?'home-unpaid-list':'books-list');
  const cachedDirectory=!unpaid&&Array.isArray(booksRows);
  if(!previous&&!cachedDirectory&&(!unpaid||!paymentSaves.size))list.replaceChildren();
  if(unpaid)booksRows=null;
  if(!unpaid){
   selectedDetail=null;paymentFamily=null;
   $('unpaid-bookings').hidden=true;$('books-directory').hidden=false;$('payment-entry').hidden=true;
   $('unpaid-booking-list').replaceChildren();showReadStatus($('books-sync-status'),cachedDirectory?'Checking for updated balances…':'Loading family accounts…',true);
   $('books-refresh').disabled=true;
   if(!cachedDirectory){clearBookTotals();$('books-status').textContent='';$('books-columns').hidden=true;$('books-more').hidden=true;booksLimit=booksPageSize;}
  }
  try{
   const openingRead=unpaid&&data?.openingBalanceRead;
   if(openingRead)delete data.openingBalanceRead;
   const response=openingRead?await openingRead:null;
   if(response?.error)throw response.error;
   const result=response?response.result:await api('session-books',unpaid?{view:'unpaid'}:{},false,unpaid&&(!!previous||checking.length>0));
   if(ticket!==booksRequest||!canViewBooks())return;
   if(!Array.isArray(result.rows))throw Error('Books unavailable.');
   if(!unpaid){
    booksRows=result.rows;booksAsOf=result.asOf||'';
    booksReceipts=indexBookAccounts(result.receipts||[]);
    showReadStatus($('books-sync-status'));showBookTotals(booksRows);renderBooks(true);return;
   }
   if(!openingRead)finishBalanceCheck(checking,result);
   showUnpaid(result,true);
  }catch(error){
   if(ticket!==booksRequest)return;
   if(error.status===403||error.code==='ACCESS_DENIED'){hideRestrictedBooks();return;}
   if(unpaid){unpaidFailed(previous);return;}
   showReadStatus($('books-sync-status'),cachedDirectory?'Showing the last checked balances. Refresh to try again.':'Family accounts could not load. Refresh to try again.');
  }finally{
   if(ticket===booksRequest&&!unpaid)$('books-refresh').disabled=false;
  }
 }
 function retryUnpaid(){
  if(homeUnpaidState!=='failed')return;
  if(openingView)readOpeningBalances(openingView);else loadBooks(true);
 }
 $('home-unpaid-retry').addEventListener('click',retryUnpaid);
 $('home-unpaid').addEventListener('toggle',()=>{
  if(tab!=='home')return;
  renderUnpaidRows();
  if($('home-unpaid').open)retryUnpaid();
 });
 $('opening-roster-retry').addEventListener('click',()=>loadDesk());
 $('books-refresh').addEventListener('click',()=>loadBooks());
 function showBooksExport(){
  const box=$('books-export');
  box.hidden=profile?.role!=='owner'||data?.booksExportAvailable!==true;
  if(box.hidden)return;
  const current=today();
  $('books-export-start').value||=current.slice(0,8)+'01';
  $('books-export-end').value||=current;
 }
 $('books-export-form').addEventListener('submit',async event=>{
  event.preventDefault();
  if(profile?.role!=='owner'||data?.booksExportAvailable!==true)return;
  const status=$('books-export-status'),button=$('books-export-download');
  const startDate=$('books-export-start').value,endDate=$('books-export-end').value,flow=generation;
  if(!startDate||!endDate||startDate>endDate){status.textContent='Choose an end date on or after the start date.';return;}
  button.disabled=true;
  status.textContent='Preparing CSV…';
  try{
   const response=await fetch('/workspace/api/books-csv',{method:'POST',credentials:'same-origin',
    headers:{'Content-Type':'application/json','X-CSRF-Token':csrf},body:JSON.stringify({startDate,endDate})});
   if(!response.ok)await readResponse(response,'books-csv',flow);
   if(!response.headers.get('Content-Type')?.startsWith('text/csv'))throw Error('The export was unavailable. Please try again.');
   const blob=await response.blob();
   if(flow!==generation||profile?.role!=='owner')return;
   const url=URL.createObjectURL(blob),link=document.createElement('a');
   link.href=url;link.download='coach-desk-books-'+startDate+'-to-'+endDate+'.csv';link.click();
   setTimeout(()=>URL.revokeObjectURL(url),1000);
   status.textContent='CSV downloaded.';
  }catch(error){if(flow===generation)status.textContent=error.message;}
  finally{button.disabled=false;}
 });
 $('selected-balance-retry').addEventListener('click',()=>loadBooks());
 function filterBooks(){booksLimit=booksPageSize;renderBooks();}
 function chooseBooksMode(mode){
  if(mode==='payments'){
   $('books-view-select').value=booksMode;openOverviewBooks('payments');
  }else{setBooksMode(mode);filterBooks();}
 }
 for(const button of $('books-modes').querySelectorAll('button')){
  const mode=button.dataset.booksMode;
  $('books-view-select').add(new Option(button.textContent,mode));
  button.addEventListener('click',()=>chooseBooksMode(mode));
 }
 $('books-view-select').addEventListener('change',event=>chooseBooksMode(event.target.value));
 $('books-filter').addEventListener('change',filterBooks);
 $('books-summary').addEventListener('click',event=>{
  const tile=event.target.closest('[data-book-filter]');if(!tile)return;
  if(booksMode==='unapplied')setBooksMode('family');
  $('books-search').value='';$('books-filter').value=tile.dataset.bookFilter;filterBooks();
  if(window.matchMedia('(max-width:700px)').matches)$('books-status').focus();
 });
 $('books-search').addEventListener('input',filterBooks);
 $('books-clear-search').addEventListener('click',()=>{$('books-search').value='';filterBooks();$('books-search').focus();});
 $('books-more').addEventListener('click',()=>{booksLimit+=booksPageSize;renderBooks();});
 function resetFamilyRecords() {
  familyRequest++;familyDirectory=[];familyDirectoryLoaded=false;familyLinksLoaded=false;familyDirectoryReads.clear();activeFamilyId=null;lastFamilyLink=null;
  $('family-directory').replaceChildren();$('family-results').replaceChildren();
  showReadStatus($('family-status'));$('family-back').hidden=true;$('family-browse').hidden=false;
  if(tab==='families')$('page-title').textContent=titles.families[1];
 }
 function prepaidFigures(u,paid){
  const figures=u.terms?[
   u.terms==='attendance'?'Pay on attendance · Rate '+familyMoney(u.fee):'Billing terms to confirm',
   'Applied '+familyMoney(paid),'Due today '+familyMoney(u.dueToday)
  ]:['Fee '+familyMoney(u.fee),'Paid '+familyMoney(paid),'Remaining '+familyMoney(u.remaining),'Due today '+familyMoney(u.dueToday)];
  if(u.credit>0)figures.push('Credit '+familyMoney(u.credit));
  return figures;
 }
 function familyList(parent,title,rows,format,emptyMessage,level='h3') {
  parent.append(node(level,title));
  if(!rows?.length){parent.append(node('p',emptyMessage,'muted'));return;}
  const list=node('ul','','family-record-list');
  for(const row of rows)list.append(node('li',format(row).filter(Boolean).join(' · ')));
  parent.append(list);
 }
 function familyFields(parent,entries) {
  const fields=node('dl','','profile-details');
  for(const [label,value] of entries){
   const row=node('div');row.append(node('dt',label),node('dd',value||'Not recorded'));fields.append(row);
  }
  parent.append(fields);
 }
 function renderFamilySummary(parent,family) {
  const playerEditor=parent.querySelector('.directory-create:not(.family-contact-editor)');
  const contactEditor=parent.querySelector('.family-contact-editor');
  parent.replaceChildren();
  function familySection(title){
   const section=node('section','','family-record-section profile-section');
   section.append(node('h2',title));parent.append(section);return section;
  }
  $('page-title').textContent=family.name;
  const players=familySection('Players');
  if(playerEditor)players.append(playerEditor);
  else mountDirectoryCreate(players,'player',{familyId:activeFamilyId});
  const profiles=family.playerProfiles??(family.players||[]).map(name=>({name}));
  if(!profiles.length)players.append(node('p','No linked players.','muted'));
  for(const player of profiles){
   const card=node('article','','family-player'), heading=node('h3');
   if(player.id){
    const link=node('a',player.name);link.href='#view=profiles&player='+encodeURIComponent(player.id);
    heading.append(link);
   }else heading.textContent=player.name;
   card.append(heading);players.append(card);
   familyFields(card,[['Applied to training',familyMoney(player.applied)],['Due now',familyMoney(player.dueNow)],...(player.credit>0?[['Credit',familyMoney(player.credit)]]:[])]);
   if(player.paymentStatus)card.append(node('p',player.paymentStatus));
   card.append(node('h4','Coaching notes'));
   if(player.notes?.length){
    for(const note of player.notes){
     card.append(node('p',[note.category,familyDate(note.updatedAt)].filter(Boolean).join(' · '),'family-note-date'),node('p',note.body,'family-note-body'));
    }
   }else card.append(node('p',player.notes?'No coaching notes recorded.':'Coaching notes unavailable.','muted'));
  }
  const contact=familySection('Contact information');
  familyFields(contact,[['Guardian',family.guardian],['Email',family.email],['Phone',family.phone]]);
  if(contactEditor)contact.append(contactEditor);
  else mountFamilyContact(contact,activeFamilyId,null,family);
  const payments=familySection('Payments');
  familyFields(payments,[['Verified receipts',familyMoney(family.verifiedReceipts)],['Balance',familyMoney(family.balance)],['Due now',familyMoney(family.dueNow)]]);
  if(family.balanceStatus)payments.append(node('p',family.balanceStatus));
  if(family.unpricedBookings)payments.append(node('p','Bookings awaiting a price: '+family.unpricedBookings));
 }
 function renderFamilyRecord(family,historyDeferred) {
  const summary=node('div','','profile-detail');renderFamilySummary(summary,family);
  const records=node('details','','family-record-section profile-history account-history');
  records.append(node('summary','Family history'));$('family-results').append(summary,records);
  const familyId=activeFamilyId,flow=generation;
  async function loadHistory(content){
   let history=family;
   if(historyDeferred){
    const status=node('p','','desk-read-status');status.setAttribute('role','status');
    showReadStatus(status,'Loading family history…',true);content.replaceChildren(status);
    try{
     const result=await api('family',{familyId});
     if(!content.isConnected)return;
     history=result.family;
     renderFamilySummary(summary,history);
    }catch(error){
     if(flow!==generation)return;
     if(error.status===403){
      resetFamilyRecords();showReadStatus($('family-status'),'Family records are unavailable.');
     }else if(content.isConnected){
      if(error.status===404){go('families');return;}
      showReadStatus(status,'Family history could not load. ');
      const retry=node('button','Retry history','secondary');retry.type='button';
      retry.addEventListener('click',()=>loadHistory(content));status.append(retry);
     }
     return;
    }
   }
   content.replaceChildren(node('h3','Attendance records'));
   for(const player of history.playerProfiles||(history.players||[]).map(name=>({name})))familyList(content,player.name,player.attendance,a=>[familyDate(a.date),a.status,a.label,a.time,a.location],
    player.attendance?'No past sessions recorded.':'Attendance records unavailable.','h4');
   appendFamilyHistory(content,history);
  }
  records.addEventListener('toggle',()=>{
   if(!records.open||records.children.length>1)return;
   const content=node('div');records.append(content);loadHistory(content);
  });
 }
 function appendFamilyHistory(records,family){
  familyList(records,'Registrations',family.registrations,r=>[r.child,r.program,r.weekday,r.date,r.status,r.reference],'No linked registrations.');
  familyList(records,'Bookings',family.bookings,b=>{
   const parts=[(b.players||[]).join(', '),b.type,b.dates,b.status];
   const u=b.upcoming;
   if(u){
    parts.push(u.status,...prepaidFigures(u,b.applied));
   }else{
    parts.push('Applied: '+familyMoney(b.applied),b.balance<0?'Credit '+familyMoney(-b.balance):'Balance: '+familyMoney(b.balance));
   }
   return [...parts,b.reference];
  },'No linked bookings.');
  familyList(records,'Payment history',family.payments,p=>[p.date,p.direction,familyMoney(p.amount),p.method,p.verification||'Verification not recorded',p.reference],'No linked payments.');
  if(family.timeline?.length)records.append(node('h3','Family timeline'));
  for(const event of family.timeline||[]){
   const entry=node('article','','family-player');
   entry.append(node('p',[event.date?.slice(0,10)||'Date unavailable',event.kind].join(' · '),'family-note-date'),node('h4',event.title||event.kind));
   for(const detail of event.details.filter(Boolean))entry.append(node('p',detail));
   if(event.message){
    const link=node('a','Open original email in Gmail');
    link.href='https://mail.google.com/mail/u/?authuser=romeo%40starsoccer.ca#all/'+encodeURIComponent(event.message);
    link.target='_blank';link.rel='noopener noreferrer';entry.append(link);
   }
   records.append(entry);
  }
 }
 function showFamilyView(id) {
  if(!profile?.familyAccess||tab!=='families')return;
  if(!id&&familyDirectoryLoaded&&Date.now()-familyReadAt>=90000){
   familyDirectoryReads.clear();familyDirectoryLoaded=false;familyLinksLoaded=false;
  }
  const previous=activeFamilyId;activeFamilyId=id||null;
  $('family-browse').hidden=!!id;$('family-back').hidden=!id;
  $('family-results').replaceChildren();showReadStatus($('family-status'));
  const request=++familyRequest;
  if(id){
   $('page-eyebrow').textContent='Families';
   $('page-title').textContent=familyDirectory.find(f=>f.id===id)?.name||'Family profile';
   $('page-copy').textContent='';
   $('page-title').focus();
  }else if(familyDirectoryLoaded&&(familyMode!=='session'||familyLinksLoaded)){
   if(previous && lastFamilyLink?.isConnected)lastFamilyLink.focus();
   if(!familyDirectory.length)showReadStatus($('family-status'),'No families in the ledger.');
   return;
  }
  loadFamilyRecords(id,request);
 }
 async function loadFamilyRecords(id,request) {
  const flow=generation,view=familyMode==='session'?'linked':'names';
  const status=$('family-status'),keepingNames=!id&&familyDirectoryLoaded&&familyDirectory.length>0&&view==='linked';
  showReadStatus(status,id?'Loading family record…':view==='linked'?'Grouping families by session…':'Loading families…',true);
  try{
   if(!id&&!familyDirectoryReads.has(view)){
    const lookup=api('families');
    familyDirectoryReads.set(view,lookup);
    lookup.catch(()=>{if(familyDirectoryReads.get(view)===lookup)familyDirectoryReads.delete(view);});
   }
   const records=id?await api('family',{familyId:id,view:'profile'}):await familyDirectoryReads.get(view);
   if(request!==familyRequest||!profile?.familyAccess||tab!=='families')return;
   showReadStatus(status);
   if(id)renderFamilyRecord(records.family,records.historyDeferred);
   else{
    familyDirectory=records.families;familyDirectoryLoaded=true;familyReadAt=Date.now();
    // Older servers include player links in their first response.
    familyLinksLoaded=view==='linked'||familyDirectory.every(family=>Array.isArray(family.playerIds));
    renderFamilyDirectory();
    if(!familyDirectory.length)showReadStatus(status,'No families in the ledger.');
   }
  }catch(error){
   if(flow!==generation)return;
   const denied=error.status===403;
   if(request!==familyRequest&&!denied)return;
   const retryId=denied?activeFamilyId:id;
   if(denied)resetFamilyRecords();
   showReadStatus(status,keepingNames&&!denied?'Session groups could not load. Showing family names. ':error.message+' ');
   const retry=node('button','Retry','secondary');retry.type='button';
   retry.addEventListener('click',()=>showFamilyView(retryId));status.append(retry);
  }
 }
 $('family-back').addEventListener('click',event=>{
  if(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
  event.preventDefault();
  if(history.state?.fromFamilyDirectory)history.back();else go('families');
 });
 function renderSettings(){if(!profile)return;if(data?.gmailSyncAvailable&&!mailChecked){mailChecked=true;mailStatus();}const roleNames={owner:'Owner · full access',admin:'Admin',super_admin:'Super admin',coach:'Coach'};
  $('profile-name').textContent=profile.name;$('profile-email').textContent=profile.displayEmail||profile.email;$('profile-role').textContent=roleNames[profile.role==='admin'&&profile.familyAccess?'super_admin':profile.role]||'Approved account';
  $('profile-avatar').textContent=profile.name.trim().split(/\s+/).slice(0,2).map(part=>Array.from(part)[0]||'').join('').toLocaleUpperCase();
  $('profile-scope').textContent=profile.role==='owner'?'All coaching, family registrations, payments and team access controls.':profile.familyAccess?
   (data?.independentAcademy?'View coaching records and registrations, edit rosters and attendance, and record payments. Only the owner can void payments.':'All coaching, family registrations and payments.'):profile.role==='admin'?
   (data?.independentAcademy?'View all sessions, coaching records and registrations. Prices and payments are private.':'All sessions and coaching notes. Account access is managed by the owner.'):
   'Your assigned sessions and private notes. Session plans and tactics are shared with the coaches assigned to that session.';
  $('profile-signin').textContent=googleEnabled?'Google sign-in is available for approved accounts. Existing registered passkeys can also be used.':'Use your registered passkey to sign in. Ask the owner if you need access help.';
  $('preference-start').value=preferences.start;$('preference-text-size').value=preferences.textSize;$('preference-session-view').value=preferences.sessionView;
 }
 function savePreferences(reset=false){if(!profile||saveBusy||loadingDesk)return;preferences=reset?preferenceDefaults():cleanPreferences({start:$('preference-start').value,textSize:$('preference-text-size').value,sessionView:$('preference-session-view').value});applyPreferences();if(reset)window.CoachViews?.setDefaultView(preferences.sessionView);renderSettings();try{if(reset)localStorage.removeItem(preferenceKey);else localStorage.setItem(preferenceKey,JSON.stringify(preferences));$('preferences-status').textContent=reset?'Display preferences restored to defaults.':'Reading size and session view applied. Saved in this browser; your starting page applies next visit.';}catch{$('preferences-status').textContent='Applied for this visit. This browser could not save your preferences.';}}
 window.addEventListener('coach:paid-player-bookings',async event=>{
  const {playerId,resolve,reject}=event.detail;
  try{
   if(!profile?.familyAccess||tab!=='profiles')throw Error('Family access required');
   const {bookings}=await api('player-paid-bookings',{playerId});
   resolve(bookings);
  }catch(error){reject(error);}
 });
 window.addEventListener('coach:open-player-assessments',event=>{
  if(tab!=='profiles'||!profile||!event.detail?.player?.id||window.CoachProfiles?.currentPlayer()!==event.detail.player.id)return;
  go('assessments');
  if(tab==='assessments')window.CoachAssessments?.forPlayer(event.detail.player,event.detail);
 });
 window.addEventListener('coach:assessment-request',event=>{
  const {operation,payload,resolve,reject}=event.detail;
  if(!profile||tab!=='assessments'||!['list','get','save','capture'].includes(operation))return reject(Error('Open Player Assessments to continue.'));
  api('assessments/'+operation,payload).then(resolve,reject);
 });
 window.addEventListener('coach:assessment-practice',async event=>{
  const {payload,resolve,reject}=event.detail;
  if(!profile||tab!=='plan'||workspaceView!=='plan'||selected!==payload.sessionId||planSession!==selected)return reject(Error('Open this booked session to record practice.'));
  const flow=generation;
  try{
   const result=await api('assessments/practice',payload);
   if(flow===generation&&planSession===payload.sessionId){sessionAssessmentCues=result.cues;publishCoachContext();}
   resolve();
  }catch(error){reject(error);}
 });
 window.addEventListener('coach:reload-assessment-cues',async event=>{
  const id=selected,flow=generation;
  if(!id||tab!=='plan'||workspaceView!=='plan')return;
  try{
   const result=await api('session',{sessionId:id});
   if(flow===generation&&id===planSession){sessionAssessmentCues=result.assessmentCues||[];publishCoachContext();}
  }catch(error){if(flow===generation)notice(error.message,true);}
 });
 window.addEventListener('coach:player-match-analysis',event=>{
  const {playerId,resolve,reject}=event.detail;
  if(!profile||tab!=='profiles')return reject(Error('The player card is unavailable.'));
  api('match-analysis/player',{playerId}).then(resolve,reject);
 });
 window.addEventListener('coach:save-match-log',event=>{
  const {operation,input,resolve,reject}=event.detail;
  if(!profile||tab!=='profiles'||!['observation','priority','check','report'].includes(operation))return reject(Error('Open the player card again to save.'));
  api('match-analysis/'+operation,input).then(resolve,reject);
 });
 for(const [action,route] of [['draft','report-email-draft'],['lookup','report-email-draft-status']]){
  window.addEventListener('coach:'+action+'-parent-report-email',event=>{
   const {playerId,reportId,version,resolve,reject}=event.detail;
   if(!profile?.familyAccess||tab!=='profiles'||window.CoachProfiles?.currentPlayer()!==playerId)
    return reject(Error('Open this player’s card with family access to review the email draft.'));
   api('match-analysis/'+route,{playerId,reportId,version}).then(resolve,reject);
  });
 }
 window.addEventListener('coach:registered-players',event=>{
  const {resolve,reject}=event.detail;
  if(!profile?.familyAccess||!['profiles','assessments'].includes(tab))return reject(Error('Family access required'));
  api('registered-players').then(result=>resolve(result.players),reject);
 });
 let familyUpdates;
 try{if(typeof BroadcastChannel==='function')familyUpdates=new BroadcastChannel('coach-desk-families');}
 catch{/* Some browsers restrict communication between tabs. */}
 function refreshFamilyMembership(){
  if(!profile?.familyAccess)return;
  const openFamily=activeFamilyId;
  resetFamilyRecords();
  if(tab==='families')showFamilyView(openFamily);
  if(canViewBooks()){
   booksRequest++;displayedUnpaid=null;homeUnpaidState='idle';
   refreshPaymentBalances(null);
  }
 }
 familyUpdates?.addEventListener('message',event=>{
  if(!profile?.familyAccess||!['contact-changed','membership-changed'].includes(event.data))return;
  if(event.data==='contact-changed')refreshContactReviews();
  refreshFamilyMembership();
  if(tab==='profiles')window.dispatchEvent(new Event('coach:family-membership-changed'));
 });
 const onPlayerProfile=playerId=>profile?.familyAccess&&tab==='profiles'&&window.CoachProfiles?.currentPlayer()===playerId;
 async function refreshContactReviews(){
  const revision=++contactRevision,box=$('review-update');
  box.hidden=false;box.textContent='Family contact saved. Checking roster reviews…';
  // A read started before the contact save can still contain the old address.
  rosterCheck=null;
  const refreshed=await checkRosterInBackground(true);
  if(revision!==contactRevision||!profile?.familyAccess)return;
  if(!refreshed){
   const retry=node('button','Retry roster check','secondary');retry.type='button';
   retry.onclick=refreshContactReviews;
   box.replaceChildren(node('span','Family contact saved. Roster reviews may still show the previous contact.'),retry);
   return;
  }
  const count=rosterReviews().details.length;
  box.replaceChildren(node('span','Family contact saved. Roster reviews updated · '+count+' remaining. RSVP permission unchanged.'));
  const dismiss=node('button','Dismiss','secondary');dismiss.type='button';dismiss.onclick=()=>{box.hidden=true;box.replaceChildren();};
  box.append(dismiss);
 }
 function mountFamilyContact(host,familyId,playerId,family){
  const editor=node('details','','family-contact-editor directory-create');
  const summary=node('summary','Edit family contact');
  const form=node('form'),status=node('p','','small'),submit=node('button','Save contact');
  const fields={};
  for(const [key,label,type,autocomplete,limit] of [
   ['name','Parent or guardian name','text','name',120],['email','Email','email','email',254],['phone','Phone','tel','tel',48]
  ]){
   const caption=node('label',label), input=node('input');
   input.type=type;input.autocomplete=autocomplete;input.maxLength=limit;
   caption.append(input);fields[key]=input;form.append(caption);
  }
  submit.type='submit';status.setAttribute('role','status');
  const changes=node('p','','small'),retry=node('button','Reload contact','secondary');retry.type='button';retry.hidden=true;
  changes.setAttribute('aria-live','polite');
  form.append(changes,submit,status);editor.append(summary,form,retry);host.append(editor);
  let expected=null,busy=false,unconfirmed=null;
  const current=()=>profile?.familyAccess&&(playerId?onPlayerProfile(playerId)&&host.dataset.familyId===familyId:tab==='families'&&activeFamilyId===familyId);
  function contactSaved(){
   const viewing=current();
   expected=null;family=null;unconfirmed=null;
   editor.open=false;summary.textContent='Edit family contact';
   status.textContent='';changes.textContent='';
   familyUpdates?.postMessage('contact-changed');
   if(viewing)contactField='';
   refreshContactReviews();
   if(tab==='families')refreshFamilyMembership();
   else if(viewing){
    const confirmation=node('p','Family contact saved.','small');confirmation.setAttribute('role','status');
    editor.after(confirmation);window.setTimeout(()=>confirmation.remove(),4000);summary.focus();
   }
  }
  const disable=value=>{for(const field of form.elements)field.disabled=value;};
  disable(true);
  async function loadContact(){
   if(busy||!current())return;
   const flow=generation;
   expected=null;busy=true;retry.hidden=true;disable(true);status.textContent='Loading family contact…';
   try{
    const record=family||(await api('family',{familyId,view:'profile'})).family;
    family=null;
    if(flow!==generation||!current())return;
    expected={name:record.guardian||'',email:record.email||'',phone:record.phone||''};
    if(unconfirmed&&Object.keys(expected).every(k=>expected[k]===unconfirmed[k].trim())){
     contactSaved();return;
    }
    for(const [key,input] of Object.entries(fields))input.value=expected[key];
    status.textContent=unconfirmed?'Current contact reloaded. Review the saved details before making another change.':'';
    unconfirmed=null;
   }catch(error){if(flow===generation&&current()){status.textContent=error.status===403?'You do not have access to edit this contact.':error.message;retry.hidden=error.status===403;}}
   finally{
    busy=false;
    if(flow===generation&&current()){
     disable(!expected);
     if(expected&&!playerId&&contactField&&editor.open){
      const field=fields[contactField];field?.focus();field?.scrollIntoView({block:'center'});
     }
    }
   }
  }
  editor.addEventListener('toggle',()=>{if(editor.open&&!expected)loadContact();});
  if(!playerId&&contactField)editor.open=true;
  retry.onclick=()=>{family=null;changes.textContent='';loadContact();};
  form.oninput=()=>{
   if(!expected)return;
   const labels={name:'guardian name',email:'email',phone:'phone'};
   const edited=Object.keys(fields).filter(key=>fields[key].value.trim()!==expected[key]);
   changes.textContent=edited.length?'Update '+edited.map(key=>labels[key]).join(' and ')+'. No messages will be sent. Calendar RSVP and weekly check-in permissions stay unchanged.':'';
  };
  form.addEventListener('submit',async event=>{
   event.preventDefault();
   if(!expected||busy||!current())return;
   const flow=generation,contact=Object.fromEntries(Object.entries(fields).map(([key,input])=>[key,input.value]));
   busy=true;disable(true);status.textContent='Saving contact…';
   try{
    await api('family-contact',{familyId,...(playerId&&{playerId}),expected,contact});
    if(flow!==generation)return;
    contactSaved();
   }catch(error){
    if(flow!==generation||!current())return;
    if(error.status===403){expected=null;status.textContent='You do not have permission to edit this contact.';return;}
    if(error.code==='FAMILY_CONTACT_CHANGED'||!error.status||error.status>=500){
     expected=null;family=null;retry.hidden=false;
     if(error.code!=='FAMILY_CONTACT_CHANGED')unconfirmed=contact;
     status.textContent=error.code==='FAMILY_CONTACT_CHANGED'?'The contact changed. Reload and compare before editing.':'Save could not be verified. Reload the contact before trying again.';
    }else status.textContent=error.message;
   }finally{busy=false;if(flow===generation&&current())disable(!expected);}
  });
 }
 window.addEventListener('coach:mount-family-contact',event=>{
  const {host,familyId,playerId}=event.detail;
  if(onPlayerProfile(playerId))mountFamilyContact(host,familyId,playerId);
 });
 function familyPlayerSearch(editor,form,name,submit,status,familyId){
  const results=node('ul','','family-player-matches'), feedback=node('p','','small');
  const retry=node('button','Retry player search','secondary'), distinct=node('input');
  const confirmation=node('label','','family-player-confirm');
  retry.type='button';retry.hidden=true;distinct.type='checkbox';confirmation.append(distinct,' This is a different player with the same name.');
  feedback.setAttribute('role','status');
  form.insertBefore(feedback,submit);form.insertBefore(retry,submit);
  form.insertBefore(results,submit);form.insertBefore(confirmation,submit);
  const key=value=>value.trim().normalize('NFC').replace(/\s+/gu,' ').toLocaleLowerCase('en-CA');
  let players=null, reading=false, saving=false, linking=false, conflictName='';
  const current=()=>profile?.familyAccess&&tab==='families'&&activeFamilyId===familyId;
  function draw(){
   const query=key(name.value);
   const rank=player=>player.searchName===query?0:player.searchName.startsWith(query)?1:2;
   const matches=query&&players?players.filter(player=>player.searchName.includes(query)).sort((a,b)=>rank(a)-rank(b)):[];
   const exact=matches[0]?.searchName===query||!!query&&query===conflictName;
   confirmation.hidden=!exact;
   submit.disabled=!players||reading||saving||linking||!query||exact&&!distinct.checked;
   name.disabled=saving||linking;
   retry.disabled=reading||saving||linking;
   results.replaceChildren();
   if(players&&!reading)feedback.textContent=query
    ? matches.length ? 'Showing '+Math.min(matches.length,8)+' of '+matches.length+' matching profiles.' :
     exact?'Check Deleted profiles before creating another player.':'No matching profiles. You can create a new player below.'
    : 'Search by player name.';
   for(const player of matches.slice(0,8)){
    const row=node('li');
    if(player.familyId===familyId){
     row.append(node('span',player.name),node('small','Already in this family'));
    }else if(player.familyId||player.familyLinkUnavailable){
     const link=node('a',player.name);link.href='#view=profiles&player='+encodeURIComponent(player.id);
     row.append(link,node('small',player.familyId?'Linked to another family · open profile to move':'Open profile to review family link'));
    }else{
     const link=node('button','Link '+player.name,'secondary');link.type='button';link.disabled=saving||linking||reading;
     link.dataset.linkPlayer=player.id;
     link.addEventListener('click',()=>linkPlayer(player));row.append(link);
    }
    results.append(row);
   }
  }
  async function load(){
   if(reading||!current())return;
   const flow=generation;
   reading=true;players=null;retry.hidden=true;feedback.textContent='Loading player profiles…';draw();
   try{
    const response=await api('registered-players');
    players=response.players.map(player=>({...player,searchName:key(player.name)}));
   }catch(error){
    if(flow!==generation||!current())return;
    feedback.textContent=error.message;retry.hidden=false;
   }finally{
    reading=false;
    if(flow===generation&&current()&&editor.isConnected)draw();
   }
  }
  async function linkPlayer(player){
   if(saving||linking||!current())return;
   const flow=generation;
   linking=true;
   name.disabled=submit.disabled=true;
   for(const action of results.querySelectorAll('button'))action.disabled=true;
   status.textContent='Linking '+player.name+'…';
   try{
    await api('families/link-player',{playerId:player.id,familyId});
    if(flow!==generation)return;
    refreshFamilyMembership();familyUpdates?.postMessage('membership-changed');
    if(tab==='profiles')window.dispatchEvent(new Event('coach:family-membership-changed'));
   }catch(error){
    if(flow===generation&&current())status.textContent=error.message;
   }finally{
    linking=false;
    if(flow===generation&&current()&&editor.isConnected){
     draw();
     results.querySelector('[data-link-player="'+CSS.escape(player.id)+'"]')?.focus();
    }
   }
  }
  name.addEventListener('input',()=>{distinct.checked=false;draw();});
  distinct.addEventListener('change',draw);
  retry.addEventListener('click',load);
  editor.addEventListener('toggle',()=>{if(editor.open&&!players)load();});
  draw();
  return {
   canCreate:()=>!submit.disabled,
   distinct:()=>!confirmation.hidden&&distinct.checked,
   setSaving:value=>{saving=value;draw();},
   refreshMatches:()=>{conflictName=key(name.value);distinct.checked=false;load();}
  };
 }
 function pickPlayerForNewFamily(form){
  const picker=node('details','','new-family-player'),label=node('label','Search players');
  const query=node('input'),status=node('p','','small'),results=node('ul','','family-player-matches');
  const create=node('button','Use as a new player','secondary'),clear=node('button','Remove player selection','secondary');
  const retry=node('button','Retry player search','secondary');
  query.type='search';query.maxLength=120;query.autocomplete='off';
  for(const button of [create,clear,retry])button.type='button';
  label.append(query);status.setAttribute('role','status');
  picker.append(node('summary','Add a player (optional)'),label,status,results,create,clear,retry);
  form.append(picker);
  const key=name=>name.trim().normalize('NFC').replace(/\s+/gu,' ').toLocaleLowerCase('en-CA');
  let players=null,pending=false,locked=false,selected=null,error='';
  function render(){
   const name=query.value.trim(),search=key(name);
   const matches=search&&players?players.filter(player=>player.searchName.includes(search)):[];
   const exact=matches.some(player=>player.searchName===search);
   query.disabled=locked||!!selected;
   clear.hidden=!selected;clear.disabled=locked;
   retry.hidden=!error;retry.disabled=locked||pending;
   create.hidden=!!selected||!players||!search||exact;create.disabled=locked;
   results.replaceChildren();
   status.textContent=selected
    ? (selected.playerId?'Link ':'Create ')+selected.name+' with this family.'
    : pending?'Loading player profiles…':error||(!search?'Search by player name.':matches.length?matches.length+' matching profiles.':'No matching profiles.');
   if(selected)return;
   const ranked=matches.sort((a,b)=>Number(b.searchName===search)-Number(a.searchName===search));
   for(const player of ranked.slice(0,8)){
    const item=node('li');
    if(player.familyId||player.familyLinkUnavailable){
     const link=node('a',player.name);
     link.href='#view=profiles&player='+encodeURIComponent(player.id);
     item.append(link,node('small',player.familyId?'Already linked to a family':'Review family link in profile'));
    }else{
     const select=node('button','Select '+player.name,'secondary');select.type='button';select.disabled=locked;
     select.addEventListener('click',()=>{selected={playerId:player.id,name:player.name};render();});
     item.append(select);
    }
    results.append(item);
   }
  }
  async function load(){
   if(pending||locked)return;
   const flow=generation;
   pending=true;players=null;error='';render();
   try{
    const response=await api('registered-players');
    if(flow===generation)players=response.players.map(player=>({...player,searchName:key(player.name)}));
   }catch(cause){if(flow===generation)error=cause.message;}
   finally{pending=false;render();}
  }
  picker.addEventListener('toggle',()=>{if(picker.open&&!players&&!error)load();});
  query.addEventListener('input',render);
  retry.addEventListener('click',load);
  create.addEventListener('click',()=>{selected={name:query.value.trim()};render();});
  clear.addEventListener('click',()=>{selected=null;render();query.focus();});
  form.addEventListener('reset',()=>{selected=null;players=null;error='';picker.open=false;queueMicrotask(render);});
  render();
  return {
   payload:()=>selected?(selected.playerId?{playerId:selected.playerId}:{newPlayerName:selected.name}):{},
   needsSelection:()=>!selected&&!!query.value.trim(),
   setLocked:value=>{locked=value;render();},
   refresh:()=>{selected=null;locked=false;load();}
  };
 }
 function mountDirectoryCreate(host,kind,{playerId,familyId}={}){
  const parent=!!playerId, player=kind==='player', playerDirectory=player&&!familyId;
  const label=parent?'Add parent':player?'Add player':'Add family';
  const editor=node('details','','directory-create');
  const form=node('form'), nameLabel=node('label',player?'Player name':'Parent or guardian name');
  const name=node('input'), choices=node('select'), choiceLabel=node('label','Family for this player');
  const submit=node('button',parent?'Save parent':player?'Create player':'Create family');
  const status=node('p','','small');
  let command, busy=false, separateFamily=false;
  name.required=true;name.maxLength=120;
  name.autocomplete='off';choices.required=true;choices.disabled=true;choiceLabel.hidden=true;
  status.setAttribute('role','status');nameLabel.append(name);choiceLabel.append(choices);
  const contactFields={};
  submit.type='submit';form.append(nameLabel);
  if(!player){
   for(const [key,label,type,maxLength] of [['email','Email (optional)','email',254],['phone','Phone (optional)','tel',48]]){
    const caption=node('label',label), input=node('input');
    input.type=type;input.autocomplete=type;input.maxLength=maxLength;
    contactFields[key]=input;caption.append(input);form.append(caption);
   }
  }
  const playerPicker=!player&&!parent?pickPlayerForNewFamily(form):null;
  form.append(choiceLabel,submit,status);
  editor.append(node('summary',label),form);host.append(editor);
  const search=familyId?familyPlayerSearch(editor,form,name,submit,status,familyId):null;
  function resetChoice(){
   choiceLabel.hidden=true;choices.disabled=true;choices.replaceChildren();
   submit.textContent=parent?'Save parent':player?'Create player':'Create family';
   separateFamily=false;
  }
  name.addEventListener('input',()=>{resetChoice();status.textContent='';});
  form.addEventListener('reset',()=>{command=null;resetChoice();status.textContent='';editor.open=false;});
  form.addEventListener('submit',async event=>{
   event.preventDefault();
   const inView=()=>{
    if(parent)return onPlayerProfile(playerId);
    if(!profile?.familyAccess)return false;
    if(playerDirectory)return tab==='profiles'&&!window.CoachProfiles?.currentPlayer();
    return tab==='families'&&activeFamilyId===(familyId||null);
   };
   if(busy||!inView()||(search&&!search.canCreate()))return;
   const value=name.value.trim();
   if(!value){status.textContent='Enter a name.';return;}
   if(playerPicker?.needsSelection()){status.textContent='Select a matching player, use the name for a new player, or clear the search to save just the family.';return;}
   if(!parent&&command?.name!==value)command={id:crypto.randomUUID(),kind,name:value,...(familyId&&{familyId})};
   const payload=parent?{playerId,guardianName:value}:{...command,...playerPicker?.payload()};
   for(const [key,input] of Object.entries(contactFields))if(input.value.trim())payload[key]=input.value.trim();
   if(search?.distinct())payload.distinctPlayer=true;
   if(parent&&choices.value&&choices.value!=='separate')payload.existingFamilyId=choices.value;
   if(separateFamily||choices.value==='separate')payload.separateFamily=true;
   const flow=generation;
   busy=true;name.disabled=choices.disabled=submit.disabled=true;status.textContent='Saving…';
   for(const input of Object.values(contactFields))input.disabled=true;
   search?.setSaving(true);playerPicker?.setLocked(true);
   try{
    const result=await api(parent?'family-parent-name':'directory/create',payload);
    if(flow!==generation)return;
    const visible=inView();
    form.reset();
    refreshFamilyMembership();familyUpdates?.postMessage('membership-changed');
    if(playerDirectory&&visible)window.dispatchEvent(new CustomEvent('coach:player-created',{detail:result.record}));
    if(!player&&!parent&&visible)go('families',false,result.record.id);
    if(parent)window.dispatchEvent(new Event('coach:family-membership-changed'));
   }catch(error){
    if(flow!==generation)return;
    if(parent&&error.code==='PARENT_FAMILY_CHOICE_REQUIRED'&&error.candidates?.length){
     choices.replaceChildren(new Option('Choose a family',''),...error.candidates.map(family=>new Option(
      family.name+' · '+(family.players.length?family.players.join(', '):'No players linked')+' · '+family.id,family.id
     )),new Option('Create a separate family','separate'));
     choiceLabel.hidden=false;
     status.textContent='A family already uses this parent name. Choose the existing family or create a separate one.';
    }else if(playerPicker&&['DIRECTORY_PLAYER_EXISTS','DIRECTORY_PLAYER_LINKED'].includes(error.code)){
     status.textContent=error.message;playerPicker.refresh();
    }else if(search&&error.code==='DIRECTORY_PLAYER_EXISTS'){
     status.textContent=error.message;search.refreshMatches();
    }else if(!parent&&error.code==='DIRECTORY_FAMILY_EXISTS'){
     separateFamily=true;submit.textContent='Create separate family';
     status.textContent='A family already uses this parent name. Continue only for a different household.';
    }else status.textContent=error.message;
   }finally{
    busy=false;name.disabled=submit.disabled=false;choices.disabled=choiceLabel.hidden;
    for(const input of Object.values(contactFields))input.disabled=false;
    search?.setSaving(false);playerPicker?.setLocked(false);
    if(flow===generation&&!choiceLabel.hidden&&editor.isConnected)choices.focus();
   }
  });
 }
 mountDirectoryCreate($('family-create'),'family');
 mountDirectoryCreate($('player-create'),'player');
 window.addEventListener('coach:mount-parent-create',event=>{
  const {host,playerId}=event.detail;
  if(profile?.familyAccess&&tab==='profiles')mountDirectoryCreate(host,'family',{playerId});
 });
 window.addEventListener('coach:family-link-options',async event=>{
  const {playerId,resolve,reject}=event.detail;
  try{
   if(!onPlayerProfile(playerId))throw Error('Open the player profile to choose a family.');
   const {families}=await api('families/link-options');
   if(!onPlayerProfile(playerId)||!Array.isArray(families))throw Error('The family list could not be loaded.');
   resolve(families);
  }catch(error){reject(error);}
 });
 window.addEventListener('coach:link-player-family',async event=>{
  const {playerId,familyId,expectedFamilyId,resolve,reject}=event.detail;
  try{
   if(!onPlayerProfile(playerId)||saveBusy||loadingDesk)throw Error('Open the player profile to change their family.');
   const change={playerId,familyId,expectedFamilyId};
   if(expectedFamilyId&&familyId)change.transferFinances=true;
   const result=await api('families/link-player',change);
   if(result.playerId!==playerId||result.familyId!==familyId)throw Error('The family link could not be confirmed. Try again.');
   if(change.transferFinances&&![result.transferred?.bookings,result.transferred?.payments].every(count=>Number.isSafeInteger(count)&&count>=0)){
    throw Error('Fieldesk could not confirm the booking and payment transfer. Refresh the profile and check Books.');
   }
   refreshFamilyMembership();
   familyUpdates?.postMessage('membership-changed');
   resolve(result);
  }catch(error){reject(error);}
 });
 window.addEventListener('coach:deleted-player-profiles',event=>{
  const {resolve,reject}=event.detail;
  if(!profile?.familyAccess||tab!=='profiles')return reject(Error('Family access required'));
  api('deleted-player-profiles').then(result=>resolve(result.players),reject);
 });
 window.addEventListener('coach:restore-player-profile',async event=>{
  const {playerId,removalKey,resolve,reject}=event.detail;
  if(!profile?.familyAccess||tab!=='profiles'||saveBusy||loadingDesk)return reject(Error('Profile restoration is unavailable right now.'));
  try{
   const result=await api('restore-player-profile',{playerId,removalKey});
   if(result.playerId!==playerId)throw Error('Restoration could not be confirmed. Try again.');
   resolve();
  }catch(error){reject(error);}
 });
 window.addEventListener('coach:delete-player-profile',async event=>{
  const {playerId,resolve,reject}=event.detail;
  if(!profile?.familyAccess||tab!=='profiles'||saveBusy||loadingDesk)return reject(Error('Profile deletion is unavailable right now.'));
  try{
   const result=await api('delete-player-profile',{playerId});
   if(result.playerId!==playerId)throw Error('Deletion could not be confirmed. Try again.');
   notice('Player profile deleted.');resolve();
  }catch(error){reject(error);}
 });
 const settingsReads=new Map();
 function resetSettingsRead(panel){
  settingsReads.delete(panel);
  $(panel+'-read-status').textContent='';
  if(panel==='legacy')$('load-legacy').disabled=false;
  else $(panel+'-retry').hidden=true;
 }
 function readSettingsPanel(panel,path,label,list,renderRows,force=false){
  const allowed=()=>panel==='team'?profile?.role==='owner':full();
  if(!allowed())return;
  if(!force&&settingsReads.has(panel))return settingsReads.get(panel);
  const status=$(panel+'-read-status'),flow=generation;
  const hasRows=$(list).childElementCount>0;
  const button=panel==='legacy'?$('load-legacy'):$(panel+'-retry');
  status.dataset.loading='true';
  status.textContent=(hasRows?'Updating ':'Loading ')+label+'…';
  if(panel==='legacy')button.disabled=true;
  else button.hidden=true;
  const current=()=>flow===generation&&settingsReads.get(panel)===pending&&allowed();
  const pending=api(path,panel==='legacy'?{}:undefined).then(result=>{
   if(!current())return;
   renderRows(result);status.textContent='';
  }).catch(error=>{
   if(!current())return;
   if(error.status===403){
    $(list).replaceChildren();
    if(panel==='team'){users=[];resetUser();$('assignments').replaceChildren();}
    status.textContent='Access to '+label+' is unavailable.';
   }else status.textContent=hasRows?'Couldn’t refresh. Showing the last checked '+label+'.':'Couldn’t load '+label+'.';
   if(panel!=='legacy')button.hidden=false;
  }).finally(()=>{
   if(!current())return;
   settingsReads.delete(panel);status.dataset.loading='false';
   if(panel==='legacy')button.disabled=false;
  });
  settingsReads.set(panel,pending);return pending;
 }
 function loadTeam(force=false){
  return readSettingsPanel('team','users','accounts','user-list',result=>{
   users=result.users;renderUsers(result.credentials);
  },force);
 }
 $('team-retry').addEventListener('click',()=>loadTeam());
 $('activity-retry').addEventListener('click',()=>loadActivity());
 function renderUsers(credentials=[]){
  $('team-signin-help').textContent=googleEnabled?'Approved coaches use Continue with Google. Copy the sign-in link to share; no temporary setup link is needed. New coaches also need to be enabled for Google sign-in before their first visit. No email is sent automatically.':'New accounts receive no email automatically. Copy a private setup link to share yourself.';
  $('user-list').replaceChildren(...users.map(u=>{const row=node('div','','account-row'),info=node('div'),actions=node('div','','account-actions');info.append(node('strong',u.name),node('p',(u.displayEmail||u.email)+' · '+({owner:'Owner',admin:'Admin',super_admin:'Super admin',coach:'Coach'})[u.role]+' · '+(u.active?'Active':'Disabled')));if(u.role!=='owner'){const edit=node('button','Edit access','secondary');edit.type='button';edit.addEventListener('click',()=>{editingUser=u;$('user-name').value=u.name;$('user-email').value=u.email;$('user-email').readOnly=true;$('user-role').value=u.role;$('user-active').checked=!!u.active;$('user-title').textContent='Update account access';$('user-cancel').hidden=false;});actions.append(edit);}if(u.active&&googleEnabled){const link=node('button','Copy sign-in link','secondary');link.type='button';link.addEventListener('click',async()=>{try{await navigator.clipboard.writeText(location.origin+'/workspace');notice('Sign-in link copied. Approved coaches can choose Continue with Google.');}catch{notice('Open '+location.host+'/workspace and choose Continue with Google.',true);}});actions.append(link);}else if(u.active&&!credentials.some(c=>c.email===u.email&&c.passkeys)){const invite=node('button','Copy setup link','secondary');invite.type='button';invite.addEventListener('click',async()=>{try{const v=await api('users/invite',{email:u.email});await navigator.clipboard.writeText(v.url);notice('Private setup link copied. It expires in 30 minutes. Share it only with '+u.name+'.');}catch(e){notice(e.message,true);}});actions.append(invite);}row.append(info,actions);return row;}));
  $('assignment-session').textContent=session()?day(session().date)+' · '+session().time:'Choose a session';
  $('assignments').replaceChildren(...users.filter(u=>u.role==='coach'&&u.active).map(u=>{
   const l=node('label','','inline-check'),i=document.createElement('input');i.type='checkbox';i.checked=u.assignments.includes(selected);i.disabled=!selected||saveBusy||loadingDesk;
   i.addEventListener('change',async()=>{
    const targetSession=selected,assigned=i.checked,flow=generation;
    if(saveBusy||loadingDesk||!targetSession){i.checked=u.assignments.includes(targetSession);return;}
    resetSettingsRead('team');
    const controls=[...document.querySelectorAll('#user-form input,#user-form select,#user-form button,#user-list button,#assignments input')].map(control=>[control,control.disabled]);
    saveBusy=true;stopDictation();controls.forEach(([control])=>control.disabled=true);renderAttendanceNavigation();
    try{
     await api('assign',{email:u.email,sessionId:targetSession,assigned});
     if(flow!==generation)return;
     u.assignments=assigned?[...new Set([...u.assignments,targetSession])]:u.assignments.filter(id=>id!==targetSession);
     notice('Coach assignment saved.');
    }catch(e){if(flow===generation){i.checked=u.assignments.includes(targetSession);notice(e.message,true);}}
    finally{saveBusy=false;if(flow===generation&&profile?.role==='owner'){controls.forEach(([control,disabled])=>control.disabled=disabled);renderUsers(credentials);renderAttendanceNavigation();}}
   });
   l.append(i,node('span',u.name));return l;
  }));
  if(!users.some(u=>u.role==='coach'&&u.active))$('assignments').append(empty('Add a coach account to assign sessions. Your owner account already has full access.'));
 }
 const accountTitle=$('user-title').textContent;
 function resetUser(){editingUser=null;$('user-form').reset();$('user-email').readOnly=false;$('user-active').checked=true;$('user-title').textContent=accountTitle;$('user-cancel').hidden=true;}
 async function saveUser(e){
  e.preventDefault();
  if(profile?.role!=='owner')return;
  const role=$('user-role').value,active=$('user-active').checked;
  const changed=editingUser&&(role!==editingUser.role||active!==!!editingUser.active);
  if(active&&(!editingUser||changed)){
   if(role==='super_admin'&&!confirm(data?.independentAcademy?
    'Allow this person to view coaching records and registrations, edit rosters and attendance, and record payments? Only the owner can void payments.':
    'Give this account access to family registrations, contact details, payments and all coaching records?'))return;
   if(role==='admin'&&!confirm(data?.independentAcademy?
    'Allow this person to view every session, coaching record and registration? Prices and payments stay private.':
    'Give this account access to every session and every coach’s notes?'))return;
  }
  if(editingUser?.active&&!active&&!confirm('Disable this account and sign out its active sessions?'))return;
  try{
   await api('users/save',{email:$('user-email').value.trim(),name:$('user-name').value.trim(),role,active,expectedVersion:editingUser?.session_version||null});
   resetUser();await loadTeam(true);
   notice(data?.independentAcademy&&changed?'Access updated. Previous setup links have expired. No email was sent.':'Account permissions saved. No email was sent.');
  }catch(e){notice(e.message,true);}
 }
 function loadActivity(){
  return readSettingsPanel('activity','audit','recent activity','activity-list',({events})=>{
   $('activity-list').replaceChildren(...events.map(event=>{
    const row=node('div','','audit-row');
    row.append(node('strong',event.action.replaceAll('-',' ')),node('p',event.actor_email+' · '+when(event.occurred_at)));return row;
   }));
   if(!events.length)$('activity-list').append(empty('Changes will appear here as the team uses Fieldesk.'));
  });
 }
 function loadLegacy(){
  return readSettingsPanel('legacy','legacy-notes','existing notes','legacy-list',({notes})=>{
   $('legacy-list').replaceChildren(...notes.map(note=>{
    const card=node('article','','note-card');
    card.append(node('h3',note.title||'Existing coaching record'),node('p','Legacy record · original authorship not verified','note-meta'));
    for(const [label,value]of Object.entries(note.fields||{}))if(value)card.append(node('strong',label),node('p',value,'note-body'));
    return card;
   }));
   if(!notes.length)$('legacy-list').append(empty('No written legacy coaching notes were returned.'));
  });
 }
 // A saved link from the full desk cannot enable features absent from an academy export.
 function supportedPanel(view){
  return !data?.independentAcademy||!['families','profiles','assessments','legacy'].includes(view);
 }
 function go(next,preserveSession=false,familyId=null,route=null){
  if(!supportedPanel(next))return;
  if(tab==='attention'&&intakeDraft&&(next!=='attention'||route?.reportView&&route.reportView!==reportView||
    route?.reportKind&&route.reportKind!==reportKind||(route?.reportItem||'')!==reportItem)){
   if(!canLeaveMatchIntake())return;
   closeMatchIntake();
  }
  const preview=next==='books'&&route?.bookTarget&&!route.receiptId&&!route.keepSelection?(tab==='home'?bookingPreview(route.bookTarget):route.bookPreview):null;
  if(next==='tasks')return;const shortcut=['attendance','notes'].includes(next),reopenGroup=shortcut&&hasOpenedGroup&&!!session();const requestedView=['attendance','notes'].includes(next)?next:next==='plan'&&!preserveSession?'plan':workspaceView;if(['attendance','notes'].includes(next))next='plan';
  const openingReceipt=tab==='home'&&next==='books'&&data&&(route?.bookTarget==='payments'||confirmedReceiptHref(route?.bookTarget,route?.receiptId));
  if(saveBusy||loadingDesk&&!openingReceipt||tacticsBusy()||plannerBusy()||!profile||!titles[next]||next==='ledger'&&(!data?.nativeLedgerAvailable||profile.role!=='owner')||next==='families'&&!profile.familyAccess||next==='books'&&!canViewBooks()||next==='team'&&profile.role!=='owner'||['activity','legacy','coaches'].includes(next)&&!full())return;if(next!==tab&&tab==='assessments'&&window.CoachAssessments?.isDirty()){if(!confirm('Discard the unsaved assessment changes?'))return;window.CoachAssessments.discard();}if(next!==tab&&tab==='tasks'&&taskDirty()){if(!confirm('Leave follow-ups and discard your unsaved task changes?'))return;resetTaskDraft();}if(next!==tab&&tab==='library'&&(window.CoachLibrary?.isDirty()||window.CoachResources?.isDirty())){if(!confirm('Leave resources and discard your unsaved draft?'))return;window.CoachLibrary?.discard();window.CoachResources?.discard();}if(next!==tab&&tab==='profiles'&&window.CoachProfiles?.isDirty()){if(!confirm('Leave this profile and discard your unsaved changes?'))return;window.CoachProfiles.discard();}if(next!==tab)stopDictation();if(next===tab&&next==='plan'&&planDirty())return;if(tab==='plan'&&next!=='plan'&&(noteDirty()||planDirty()||tacticsDirty()||plannerDirty())){if(!confirm('Leave the planner and discard unsaved changes?'))return;resetNote();restorePlanDraft();discardTactics();discardPlanner();}if(next==='plan'&&tab!=='plan'&&!preserveSession){const target=selected&&session()?selected:window.CoachPlanner?.nextSession(data?.sessions)?.id||'';if(!allowSessionChange(target))return;if(target!==selected){resetNote();resetRosterFilters();}selected=target;$('show-all').checked=true;}if(next==='attendance'){const target=attendanceDefault(attendanceSessions());if(!allowSessionChange(target))return;if(target!==selected){resetNote();resetRosterFilters();}selected=target;}else {
   const current=session();
   if(current&&current.status!=='Cancelled'&&!$('show-all').checked&&!sessionIncluded(current,false,today()))$('show-all').checked=true;
  }if(next!==tab&&!route?.keepSelection&&(tab==='home'||tab==='books'))resetBooks(true);if(tab==='families'&&next!==tab)resetFamilyRecords();
  if(next==='books'){
   if(bookTarget!==(route?.bookTarget||'')){$('booking-visit-payments').replaceChildren();$('books-visit-payments').replaceChildren();}
   bookTarget=route?.bookTarget||'';bookReceiptId=route?.receiptId||'';expandPayment=!!route?.expandPayment;
  }
  if(tab==='attention'&&(next!=='attention'||route?.reportView&&route.reportView!==reportView||route?.reviewFilter&&route.reviewFilter!==reviewFilter))$('roster-visit-payments').replaceChildren();
  if(next==='attention'){
    reportView=hasReportInbox()?(route?.reportView||reportView):'roster';
    if(data.personalInquiryInbox&&reportView==='completed')reportView='open';
    if(route?.reportKind)reportKind=route.reportKind;
    if(!route?.reportItem&&reportView!=='roster'&&(data.personalInquiryInbox&&reportKind!=='inquiries'||['other','advertising'].includes(reportKind)&&profile.role!=='owner'))reportKind='all';
    reportItem=reportView==='open'&&reportKind===route?.reportKind?(route.reportItem||''):'';
    if(reportItem)$('report-search').value='';
    reviewFilter=route?.reviewFilter||reviewFilter;
    if(!reviewTypes().some(([key])=>key===reviewFilter))reviewFilter='all';
   }
   if(!['families','profiles','attention'].includes(next)||next==='attention'&&reportView!=='roster'||next==='families'&&activeFamilyId!==familyId){
    $('review-update').hidden=true;
   }
   reviewSeat='';contactField=next==='families'&&familyId?route?.contactField||'':'';
   workspaceView=requestedView;tab=next;if(tab==='ledger'){ledgerTrail=[];showLedger(route?.ledgerRecord?{view:'record',id:route.ledgerRecord,...(/^rec/.test(route.ledgerRecord)?{kind:'Bookings'}:{})}:undefined);}else{ledgerRevision++;$('ledger-output').replaceChildren();}renderSelector();$('session-toolbar').hidden=true;$('settings-navigation').hidden=!settingsTabs.includes(tab);$('refresh').hidden=settingsTabs.includes(tab)||['families','books','ledger','attention','library','assessments'].includes(tab);if(tab==='attendance')renderAttendance();document.querySelectorAll('.tab-panel').forEach(p=>{p.hidden=p.id!=='panel-'+tab;});document.querySelectorAll('#navigation button[data-tab]').forEach(b=>{const active=b.dataset.tab===(tab==='plan'?'plan':tab)||b.dataset.tab==='settings'&&settingsTabs.includes(tab);b.classList.toggle('nav-active',active);if(active)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');});document.querySelectorAll('[data-settings-tab]').forEach(b=>{if(b.dataset.settingsTab===tab)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');});const t=tab==='plan'&&workspaceView!=='plan'?[titles[workspaceView][0],titles[workspaceView][1],'Choose a training group to open '+(workspaceView==='attendance'?'its attendance.':'its group and player notes.')]:titles[tab];$('page-eyebrow').textContent=t[0];$('page-title').textContent=t[1];$('page-copy').textContent=t[2];if(tab==='home'){renderHome();if(canViewBooks())loadBooks(true);if(data.familyFollowupsAvailable)loadOwnerFollowups();}if(tab==='attention'){renderReportPane();if(reportItem)($('attention-groups').querySelector('.report-subject')||$('report-item-back')).focus();if(reportView==='roster'&&profile.role==='owner'&&data.familyFollowupsAvailable&&['all','registrations'].includes(reviewFilter))loadOwnerFollowups();}if((profile.familyAccess||data.personalInquiryInbox) && (tab==='attention'&&reportView!=='roster'||tab==='home'&&data.attentionAvailable))loadAttention();if(tab==='books'&&!route?.keepSelection)loadBooks(false,preview);if(tab==='families')showFamilyView(familyId);if(tab==='notes')renderNotes();if(tab==='plan'){if(!preserveSession&&!reopenGroup)window.CoachPlanner?.exitFocus();if(preserveSession||reopenGroup||window.CoachPlanner?.isFocused())loadPlan();renderWorkspaceView();}if(tab==='tasks')renderTasks();if(tab==='settings')renderSettings();if(tab==='team')loadTeam();if(tab==='activity')loadActivity();publishCoachContext();if(reopenGroup){if(workspaceView==='attendance')renderAttendance();if(workspaceView==='notes')renderNotes();window.CoachPlanner?.focusSession(selected);}renderWorkspaceView();}
 function render(){
  if(!data)return;
  renderSelector();
  if(tab==='home')renderHome();
  if(tab==='plan'){
   if(workspaceView==='attendance')renderAttendance();
   if(workspaceView==='notes')renderNotes();
   if(!planDirty())loadPlan();
  }
  if(tab==='team')loadTeam();
  if(tab==='settings')renderSettings();
  publishCoachContext();
 }
 const opensOverview=()=>(fragment.get('view')||tab)==='home';
 const openingRosterMode=()=>['home','plan'].includes(fragment.get('view')||tab)?'last-checked':'';
 function renderRosterFreshness(){
  if(!data)return;
  const last=data.observedAt?'Last checked '+when(data.observedAt):'Last check unavailable';
  const activity=rosterCheck||loadingDesk?'Updating roster…':rosterLoadFailed?'Couldn’t update the roster.':'';
  const label=activity?last+' · '+activity:last;
  if($('attendance-freshness').textContent!==label)$('attendance-freshness').textContent=label;
  $('retry-roster-check').hidden=!rosterLoadFailed||!!rosterCheck||loadingDesk;
 }
 async function checkRosterInBackground(force=false){
  if(!profile||!data||loadingDesk||rosterCheck||!force&&Date.now()-rosterCheckedAt<60000)return;
  const check=beginAttendanceRead();
  const request={};
  rosterCheck=request;rosterLoadFailed=false;
  renderRosterFreshness();publishStatus();
  try{
   const fresh=await api('desk',undefined,false,false,'','refresh');
   if(rosterCheck!==request)return;
   if(!fresh.profile||profile.email!==fresh.profile.email||profile.role!==fresh.profile.role||
      profile.sessionVersion!==fresh.profile.sessionVersion||!!profile.familyAccess!==!!fresh.profile.familyAccess){
    showLogin();return;
   }
   if(fresh.rosterLastChecked||!Array.isArray(fresh.sessions))throw Error('Roster unavailable');
   // The coach may be editing a note, payment, or plan. Replace only the roster.
   data.sessions=mergeAttendanceRead(fresh,check).sessions;
   data.observedAt=fresh.observedAt;data.pendingSync=fresh.pendingSync;data.pendingAttendanceSync=fresh.pendingAttendanceSync;
   data.attendanceWritesEnabled=fresh.attendanceWritesEnabled;
   rosterCheckedAt=Date.now();
   if(selected&&!session()){
    selected='';noteFolder='';planSession=null;planPendingSession=null;planLoad++;
    resetNote();resetRosterFilters();
    if(tab==='plan'){
     discardTactics();window.CoachPlanner?.discard();window.CoachPlanner?.exitFocus();loadPlan();
    }
   }
   if(tab==='plan'){renderSelector();if(workspaceView==='attendance')renderAttendance();if(workspaceView==='notes')renderNotes();}
   if(tab==='home')renderHome();
   if(tab==='attention'&&reportView==='roster')renderRosterReviews();
   publishCoachContext();
   return true;
  }catch(error){
   if(rosterCheck!==request)return;
   if(error.status===403){showLogin();return;}
   rosterLoadFailed=true;
  }finally{
   if(rosterCheck===request){rosterCheck=null;renderRosterFreshness();publishStatus();}
  }
 }
 $('retry-roster-check').addEventListener('click',()=>checkRosterInBackground(true));
 async function loadDesk(refresh=false,initialDesk=null,balanceSnapshot=undefined,canRecord=false){
  if(saveBusy||loadingDesk||tacticsBusy()||plannerBusy())return;
  stopDictation();
  if(refresh&&(noteDirty()||planDirty()||tacticsDirty()||plannerDirty()||taskDirty())){
   if(!confirm('Refresh the roster and discard unsaved notes, plans, tactics or follow-ups?'))return;
   resetNote();restorePlanDraft();discardTactics();discardPlanner();resetTaskDraft();
  }
  const attendanceRead=beginAttendanceRead();
  rosterCheck=null;loadingDesk=true;rosterLoadFailed=false;
  publishStatus();
  $('desk-main').setAttribute('aria-busy','true');
  $('desk-loading').hidden=!refresh;
  $('refresh').textContent=refresh?'Refreshing…':'Refresh roster';
  $('refresh').disabled=true;
  $('global-error').hidden=true;
  // Leaving a group keeps the roster mounted. A manual refresh must lock
  // those controls too, without blocking marks during a background check.
  if(data&&(refresh||tab==='plan'&&workspaceView==='attendance'))renderAttendance();
  try{
   const opening=openingView||(balanceSnapshot!==undefined&&!data&&opensOverview()?startOpeningView(balanceSnapshot,canRecord):null);
   if(opening){$('opening-roster-retry').hidden=true;$('opening-roster-status').textContent='Loading roster…';}
   let fresh=initialDesk;
   if(refresh){
    fresh=await api('refresh',{},true);
    planSession=null;
   }
   // Older servers return only a scoped roster on refresh.
   if(!fresh?.profile||!Array.isArray(fresh.notes)||!Array.isArray(fresh.tasks)){
    fresh=await api('desk',undefined,false,!opening&&!refresh&&opensOverview(),'',!refresh?openingRosterMode():'');
   }
   // A link to a newly added session can predate its first appearance in the saved roster.
   const linkedSession=!data&&fragment.get('view')==='plan'&&fragment.get('session');
   if(fresh.rosterLastChecked&&linkedSession&&!fresh.sessions.some(row=>row.id===linkedSession)){
    fresh=await api('desk',undefined,false,false,'','refresh');
   }
   data=mergeAttendanceRead(fresh,attendanceRead);
   rosterCheckedAt=fresh.rosterLastChecked?0:Date.now();
   if(opening?.read&&openingView===opening&&data.booksAvailable&&!opening.target){
    if(opening.latest)data.unpaid=opening.latest;
    else {data.unpaid=opening.snapshot?{...opening.snapshot,refresh:true}:null;data.openingBalanceRead=opening.read;}
   }
   if(refresh)attendanceErrors.clear();
   if(selected&&!data.sessions.some(s=>s.id===selected)){
    selected='';noteFolder='';planSession=null;planPendingSession=null;planLoad++;resetNote();
   }
   profile=data.profile;
   window.CoachSessionCreator?.render({profile,data,api,refresh:()=>loadDesk(true),syncAttendance(sessionId,player){
    if(!data?.independentAcademy)return;
    const current=rosterPlayer(data,{...player,sessionId});
    if(!current||current.attendanceVersion>player.attendanceVersion)return;
    current.actualAttendance=player.actualAttendance;
    current.updatedAt=player.updatedAt;
    current.attendanceVersion=player.attendanceVersion;
    const key=sessionId+'|'+player.attendanceId;
    attendanceErrors.delete(key);
    confirmedAttendance.set(key,{status:player.actualAttendance,playerId:player.playerId,version:player.attendanceVersion,revision:++attendanceRevision});
    paintAttendanceSave();
   },assign(id){
    if(!data.sessions.some(item=>item.id===id)||!allowSessionChange(id))return;
    if(id!==selected){resetNote();resetRosterFilters();}
    selected=id;$('show-all').checked=true;go('team',true);
   }});
   const refreshedBookTarget=refresh&&tab==='books'?bookTarget:'';
   const refreshedReceiptId=refreshedBookTarget?bookReceiptId:'';
   const keepSelection=!!opening?.target&&opening===openingView&&data.booksAvailable===true&&
    hasFinanceRole()&&opening.canRecord===(data.paymentRecordingAvailable===true);
   const editing=keepSelection&&$('unpaid-bookings').contains(document.activeElement)?document.activeElement:null;
   const balanceFocus=opening&&!opening.target?rememberUnpaidFocus():null;
   const recentFocus=opening&&!opening.target&&$('home-recent-payments-list').contains(document.activeElement)?document.activeElement:null;
   const anchor=opening&&!opening.target&&$('home-unpaid-list').querySelector('a');
   const anchorTop=anchor?.getBoundingClientRect?.().top;
   clearAttention(refresh);resetFamilyRecords();
   const keepOverviewLinks=opening&&opening===openingView&&!opening.target&&!opening.denied&&data.booksAvailable===true&&hasFinanceRole();
   if(keepSelection)closeOpeningView();else resetBooks(data.booksAvailable===true&&profile.role==='owner'&&data.paymentRecordingAvailable===true&&!opening?.denied,keepOverviewLinks,
    data.booksAvailable===true&&hasFinanceRole()&&!opening?.denied);
   booksDenied=opening?.denied===true;
   $('nav-books').hidden=!canViewBooks();$('nav-ledger').hidden=profile?.role!=='owner'||!data?.nativeLedgerAvailable;
   if(tab==='books'&&!canViewBooks())tab='home';
   if(tab==='books'&&refreshedBookTarget){
    // Rebuilding the authorized panels can publish the current route before Books reloads.
    bookTarget=refreshedBookTarget;bookReceiptId=refreshedReceiptId;
   }
   $('nav-attention').hidden=false;
   $('nav-families').hidden=!profile.familyAccess||!supportedPanel('families');
   $('gmail-sync-settings').hidden=!data.gmailSyncAvailable;
   notes=data.notes;tasks=data.tasks;
   $('identity').textContent=profile.name+' · '+(profile.displayEmail||profile.email);
   const role=profile.role==='admin'&&profile.familyAccess?'super_admin':profile.role;
   $('role').textContent=({owner:'Owner · full access',admin:'Admin',super_admin:'Super admin',coach:'Coach · assigned sessions'})[role];
   document.querySelectorAll('[data-owner]').forEach(e=>e.hidden=profile.role!=='owner');
   document.querySelectorAll('[data-full]').forEach(e=>e.hidden=!full());
   if(data.independentAcademy){
    const viewOnly=role==='admin';
    document.documentElement.classList.toggle('academy-view-only',viewOnly);
    document.querySelector('[data-settings-tab="activity"]').hidden=role!=='owner';
    if(role!=='owner'&&tab==='activity')tab='settings';
    if(viewOnly)$('role').textContent='Admin · view only';
    for(const field of $('plan-form').querySelectorAll('textarea'))field.readOnly=viewOnly;
   }
   if(profile.role!=='owner'){
    resetSettingsRead('team');users=[];resetUser();$('user-list').replaceChildren();$('assignments').replaceChildren();
   }
   if(!full()){resetSettingsRead('activity');resetSettingsRead('legacy');$('activity-list').replaceChildren();$('legacy-list').replaceChildren();}
   $('login').hidden=true;$('app').hidden=false;$('boot').hidden=true;loadingDesk=false;
   if(!supportedPanel(tab)||tab==='families'&&!profile.familyAccess)tab='home';
   if(tab==='team'&&profile.role!=='owner'||['activity','legacy','coaches'].includes(tab)&&!full())tab='settings';
   if(tab==='plan'&&!selected){
    selected=window.CoachPlanner?.nextSession(data.sessions)?.id||'';
    $('show-all').checked=true;
   }
   if(refresh){
    // Replace any previously displayed records with the newly authorized roster.
    if(tab!=='home')renderHome();
    renderAttendance();renderNotes();
   }
   const requested=opening?.target&&canViewBooks()?{view:'books',bookTarget:opening.target,receiptId:opening.receiptId,keepSelection}:
    refresh&&tab==='attention'&&reportItem?{view:'attention',reportView,reportKind,reportItem}:undefined;
   if(!window.CoachNavigation?.openInitial(requested))go(requested?.view||tab,false,null,{bookTarget:requested?.bookTarget||refreshedBookTarget,receiptId:requested?.receiptId||refreshedReceiptId,keepSelection});
   if(editing?.isConnected)editing.focus({preventScroll:true});
   if(tab==='home'){
    restoreUnpaidFocus(balanceFocus);
    if(recentFocus?.isConnected&&recentFocus.getClientRects().length)recentFocus.focus({preventScroll:true});
    // The opening and full mobile headers can wrap differently. Keep the
    // visible family under the reader's finger when switching shells.
    if(anchor?.isConnected&&anchorTop>=0&&anchorTop<window.innerHeight){
     const delta=anchor.getBoundingClientRect().top-anchorTop;
     if(Math.abs(delta)>1){
      const targetScroll=Math.max(0,window.scrollY+delta);
      if(targetScroll+window.innerHeight>document.documentElement.scrollHeight){
       $('app').style.setProperty('--overview-scroll-space',Math.ceil(targetScroll)+'px');
      }
      window.scrollTo({top:targetScroll,behavior:'instant'});
     }
    }
   }
   if(fresh.rosterLastChecked)checkRosterInBackground();
  }catch(e){
   rosterLoadFailed=true;
   if(openingView&&profile&&!data&&e.code!=='ACCESS_DENIED'){
    $('opening-roster-status').textContent='Roster unavailable.';
    $('opening-roster-retry').hidden=false;return;
   }
   if(openingView)resetBooks();
   if(profile&&!data)showSignedInRecovery();
   notice(data?'The roster could not refresh. Showing the last loaded records. '+e.message:e.message,true);
  }finally{
   loadingDesk=false;
   $('desk-main').setAttribute('aria-busy','false');
   $('desk-loading').hidden=true;
   $('refresh').textContent='Refresh roster';$('refresh').disabled=false;
   // A successful manual refresh repaints the roster above with fresh data.
   if(data&&(refresh&&rosterLoadFailed||tab==='plan'&&workspaceView==='attendance'))renderAttendance();
   publishStatus();
  }
 }
 function exportNotes(){const esc=v=>'"'+String(v??'').replace(/^[=+@-]/,"'$&").replaceAll('"','""')+'"',rows=[['Player','Category','Note','Author','Updated','Review date'],...folderNotes().map(n=>[playerName(n.player_id),n.category,n.body,n.author_email,n.updated_at,n.review_date])],url=URL.createObjectURL(new Blob(['\ufeff'+rows.map(r=>r.map(esc).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'})),a=document.createElement('a');a.href=url;a.download=(club.showClubBrand!==false&&club.name?club.name.toLowerCase().replace(/[^a-z0-9]+/g,'-'):'fieldesk')+'-private-coach-notes.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
 document.querySelectorAll('[data-session-view]').forEach(button=>button.addEventListener('click',()=>setWorkspaceView(button.dataset.sessionView)));
 window.addEventListener('coach:workspace-view',event=>setWorkspaceView(event.detail?.view));
 window.addEventListener('coach:note-folder',event=>{const v=event.detail||{};let accepted=false;if(typeof v.resolve!=='function')return;if(saveBusy||loadingDesk||plannerBusy()||tacticsBusy()||tab!=='plan')return v.resolve(false);if(v.playerId!==''&&!groupRows().some(s=>s.players.some(p=>p.playerId===v.playerId)))return v.resolve(false);if(noteDirty()&&!confirm('Change player folders and discard the unsaved note?'))return v.resolve(false);stopDictation();noteFolder=v.playerId;resetNote();$('note-search').value='';$('note-category-filter').value='all';$('note-review-filter').checked=false;renderSelector();renderNotes();publishCoachContext();v.resolve(true);});
 $('google-signin-button').addEventListener('click',()=>signInWithGoogle());document.querySelectorAll('#navigation button[data-tab]').forEach(b=>b.addEventListener('click',()=>{if(tab==='profiles'&&b.dataset.tab==='profiles'&&window.CoachProfiles?.currentPlayer()){if(window.CoachProfiles.openPlayer(''))window.dispatchEvent(new Event('coach:profile-selection'));}else go(b.dataset.tab);}));$('signin-form').addEventListener('submit',e=>{e.preventDefault();authenticate(false);});$('enroll-button').addEventListener('click',()=>authenticate(true,'device'));$('enroll-phone-button').addEventListener('click',()=>authenticate(true,'phone'));$('existing-signin-button').addEventListener('click',()=>{enrollment=null;showLogin();});$('retry-workspace').addEventListener('click',openWorkspace);$('logout').addEventListener('click',async()=>{if(saveBusy||loadingDesk||tacticsBusy()||plannerBusy())return;if((noteDirty()||planDirty()||tacticsDirty()||plannerDirty()||taskDirty())&&!confirm('Sign out and discard unsaved changes?'))return;stopDictation();try{await api('logout',{});enrollment=null;tab=preferences.start;showLogin();const b=await api('bootstrap');csrf=b.csrfToken;}catch(e){notice(e.message,true);}});$('session').addEventListener('change',()=>{if(!allowSessionChange($('session').value)){$('session').value=selected;return;}selected=$('session').value;resetNote();resetRosterFilters();render();});$('show-all').addEventListener('change',()=>{const before=!$('show-all').checked,next=chosenSessions().some(s=>s.id===selected)?selected:chosenSessions()[0]?.id||'';if(!allowSessionChange(next)){$('show-all').checked=before;return;}if(next!==selected){resetNote();resetRosterFilters();}render();});$('attendance-upcoming').addEventListener('click',()=>setAttendanceView('upcoming'));$('attendance-past').addEventListener('click',()=>setAttendanceView('past'));$('attendance-past-day').addEventListener('change',()=>setAttendanceView('past',$('attendance-past-day').value));$('attendance-slot').addEventListener('change',()=>chooseAttendanceSession($('attendance-slot').value));$('attendance-history').addEventListener('change',()=>chooseAttendanceSession($('attendance-history').value));$('refresh').addEventListener('click',()=>loadDesk(true));$('go-attendance').addEventListener('click',()=>openCoachingSession(selected,'attendance'));$('go-plan').addEventListener('click',()=>openCoachingSession(selected,'plan'));$('note-form').addEventListener('submit',saveNote);$('note-cancel').addEventListener('click',()=>{if(noteUncertain&&!confirm('Clear this unverified draft? Refresh the roster and review the notes before adding it again.'))return;resetNote();renderNotes();});$('note-search').addEventListener('input',renderNotes);$('note-category-filter').addEventListener('change',renderNotes);$('note-review-filter').addEventListener('change',renderNotes);document.querySelectorAll('[data-task-filter]').forEach(b=>b.addEventListener('click',()=>{if(saveBusy||loadingDesk)return;taskView=b.dataset.taskFilter;renderTasks();}));$('roster-search').addEventListener('input',renderAttendance);$('roster-status-filter').addEventListener('change',renderAttendance);$('print-roster').addEventListener('click',printRoster);$('roster-search-clear').addEventListener('click',()=>{$('roster-search').value='';renderAttendance();$('roster-search').focus();});$('plan-form').addEventListener('submit',savePlan);$('task-form').addEventListener('submit',saveTask);$('user-form').addEventListener('submit',saveUser);$('user-cancel').addEventListener('click',resetUser);$('load-legacy').addEventListener('click',loadLegacy);$('export-notes').addEventListener('click',exportNotes);
 document.querySelectorAll('[data-settings-tab]').forEach(button=>button.addEventListener('click',()=>go(button.dataset.settingsTab)));
 $('open-profile').addEventListener('click',()=>{go('settings');if(tab==='settings')$('page-title').scrollIntoView({block:'start',behavior:'auto'});});
 $('preferences-form').addEventListener('submit',event=>event.preventDefault());
 for(const id of ['preference-start','preference-text-size','preference-session-view'])$(id).addEventListener('change',()=>savePreferences());
 $('reset-preferences').addEventListener('click',()=>savePreferences(true));
 $('copy-workspace-link').addEventListener('click',async()=>{if(!profile)return;try{await navigator.clipboard.writeText(location.origin+'/workspace');notice('Fieldesk link copied. Only approved accounts can sign in.');}catch{notice('Fieldesk link: '+location.origin+'/workspace');}});
 $('settings-navigation').addEventListener('keydown',event=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;const buttons=[...$('settings-navigation').querySelectorAll('button')].filter(b=>!b.hidden&&!b.disabled),index=buttons.indexOf(document.activeElement);if(index<0)return;event.preventDefault();buttons[event.key==='Home'?0:event.key==='End'?buttons.length-1:(index+(event.key==='ArrowLeft'?-1:1)+buttons.length)%buttons.length].focus();});
 $('note-player').addEventListener('change',()=>{stopDictation();publishCoachContext();});$('note-form').addEventListener('input',syncDraftIndicators);$('plan-form').addEventListener('input',syncDraftIndicators);window.addEventListener('coach:blocks-changed',syncDraftIndicators);window.addEventListener('coach:request-status',publishStatus);
 window.addEventListener('afterprint',clearPrintRoster);
 window.addEventListener('beforeunload',event=>{if(noteDirty()||planDirty()||tacticsDirty()||tacticsBusy()||plannerDirty()||plannerBusy()||taskDirty()){event.preventDefault();event.returnValue='';}});
 $('navigation').addEventListener('keydown',event=>{if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(event.key))return;const buttons=[...$('navigation').querySelectorAll('button')].filter(button=>!button.hidden&&!button.disabled&&button.getClientRects().length),index=buttons.indexOf(document.activeElement);if(index<0)return;event.preventDefault();const target=event.key==='Home'?0:event.key==='End'?buttons.length-1:(index+(['ArrowLeft','ArrowUp'].includes(event.key)?-1:1)+buttons.length)%buttons.length;buttons[target].focus();buttons[target].scrollIntoView({block:'nearest',inline:'nearest'});});
 const requestedView=fragment.get('view');if([...startViews,'settings'].includes(requestedView))tab=requestedView;
 $('attendance-past-day').replaceChildren(new Option('All days','all'),...trainingDays.map(d=>new Option(d.label,String(d.number))));
 async function openWorkspace(){
  if(openingSignIn)return;
  openingSignIn=true;
  clearTimeout(retryTimer);
  $('retry-workspace').disabled=true;
  $('access-copy').hidden=false;
  $('global-error').hidden=true;
  const early=window.CoachOverviewBootstrap,flow=generation;
  delete window.CoachOverviewBootstrap;
  try{
   const overview=!enrollment&&opensOverview();
   const b=early&&overview?await readResponse(await early,'bootstrap',flow):
    await api('bootstrap',undefined,!enrollment,overview,'',!enrollment?openingRosterMode():'');
   csrf=b.csrfToken;googleEnabled=!!b.googleEnabled;profile=b.profile;
   if(profile&&!enrollment)await loadDesk(false,b.desk,b.balanceSnapshot,b.paymentRecordingAvailable);
   else if(!enrollment&&googleEnabled&&b.resumeGoogle&&!googleFailure&&!fragment.has('google-interactive'))await signInWithGoogle(true);
   else showLogin();
  }catch(e){showUnavailable(e);}
  finally{openingSignIn=false;$('retry-workspace').disabled=false;}
 }
 openWorkspace();
})();

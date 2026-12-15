import {validatePlanContent} from './plan-blocks.mjs';
import {randomBytes} from 'node:crypto';
import {createCoachAssessments} from './coach-assessments.mjs';
import {createCoachResources} from './coach-resources.mjs';
import {createMatchAnalysisStore} from './coach-match-analysis.mjs';
import {createMatchLog} from './coach-match-log.mjs';
import {validateDiagram} from './tactics-validation.mjs';
export const OWNER_EMAIL='starsoccervancouver@gmail.com';
export class CoachError extends Error{constructor(code,status=400){super(code);this.code=code;this.status=status;}}
export const deny=(code='ACCESS_DENIED',status=403)=>{throw new CoachError(code,status);};
export const email=v=>{if(typeof v!=='string'||v.length>254||!/^[A-Z0-9.!#$%&'*+\/=?^_`{|}~-]+@[A-Z0-9.-]+\.[A-Z]{2,63}$/i.test(v))deny('INVALID_EMAIL',400);return v.toLowerCase();};
const rid=(v,nullable=false)=>{if(nullable&&v===null)return null;if(typeof v!=='string'||!/^rec[A-Za-z0-9]{14}$/.test(v))deny('INVALID_RECORD',400);return v;};
const txt=(v,max=6000)=>{if(typeof v!=='string'||!v.trim()||v.length>max||/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(v))deny('INVALID_TEXT',400);return v.trim();};
const token=prefix=>prefix+randomBytes(20).toString('base64url');
const drillId=value=>{if(typeof value!=='string'||!/^drill_[A-Za-z0-9_-]{27}$/.test(value))deny('INVALID_DRILL',400);return value;};
const drillText=(value,max,required=false,singleLine=false)=>{
 if(typeof value!=='string'||value.length>max||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)||singleLine&&/[\r\n\t]/.test(value)||required&&!value.trim())deny('INVALID_DRILL',400);
 return value.trim();
};
const drillFields=({title,skill='',minutes,target,setup='',coaching='',progression='',equipment='',diagram=null})=>{
 if(!Number.isSafeInteger(minutes)||minutes<1||minutes>120||!['warmup','technical','game'].includes(target))deny('INVALID_DRILL',400);
 const drawing=diagram===null?null:validateDiagram(diagram);
 const hasDrawing=!!(drawing?.items.length||drawing?.frames.some(frame=>frame.arrows?.length));
 return {title:drillText(title,80,true,true),skill:drillText(skill,80,false,true),minutes,target,setup:drillText(setup,2000,!hasDrawing),coaching:drillText(coaching,2000),progression:drillText(progression,2000),equipment:drillText(equipment,2000),diagram:drawing};
};
const drillRow=row=>{if(!row)return null;const {archived,...value}=row;return {...value,diagram:row.diagram===null?null:JSON.parse(row.diagram)};};
const drillSnapshot=value=>JSON.stringify(Object.fromEntries(['title','skill','minutes','target','setup','coaching','progression','equipment','diagram'].map(key=>[key,value[key]])));
const goalFields=value=>{
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(key=>!['successMeasure','status','evidence','drillId'].includes(key)))deny('INVALID_GOAL',400);
 const {successMeasure='',status='planned',evidence='',drillId:linkedDrill=null}=value;
 const text=(input,max)=>{if(typeof input!=='string'||input.length>max||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(input))deny('INVALID_GOAL',400);return input.trim();};
 if(!['planned','in-progress','achieved'].includes(status)||linkedDrill!==null&&(typeof linkedDrill!=='string'||!/^drill_[A-Za-z0-9_-]{27}$/.test(linkedDrill)))deny('INVALID_GOAL',400);
 return {successMeasure:text(successMeasure,1000),status,evidence:text(evidence,4000),drillId:linkedDrill};
};
const noteRow=row=>{if(!row)return null;const {goal_json,...note}=row;return {...note,goal:goal_json?JSON.parse(goal_json):null};};
export function createCoachStore({store,ownerEmail=OWNER_EMAIL,ownerName='Star Soccer Owner',clock=()=>new Date(),sessionExists=null}){
 ownerEmail=email(ownerEmail);ownerName=txt(ownerName,100);
 store.run(`CREATE TABLE IF NOT EXISTS coach_users(email TEXT PRIMARY KEY,name TEXT NOT NULL,role TEXT NOT NULL CHECK(role IN('owner','admin','coach')),active INTEGER NOT NULL DEFAULT 1,session_version INTEGER NOT NULL DEFAULT 1,created_at TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS coach_assignments(email TEXT NOT NULL REFERENCES coach_users(email),session_id TEXT NOT NULL,assigned_by TEXT NOT NULL,PRIMARY KEY(email,session_id));
 CREATE TABLE IF NOT EXISTS coach_notes(id TEXT PRIMARY KEY,author_email TEXT NOT NULL REFERENCES coach_users(email),player_id TEXT,session_id TEXT,category TEXT NOT NULL,body TEXT NOT NULL,review_date TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,version INTEGER NOT NULL,archived INTEGER NOT NULL DEFAULT 0,goal_json TEXT);
 CREATE TABLE IF NOT EXISTS coach_plans(session_id TEXT PRIMARY KEY,content TEXT NOT NULL,updated_by TEXT NOT NULL,updated_at TEXT NOT NULL,version INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS coach_diagrams(id TEXT PRIMARY KEY,session_id TEXT NOT NULL,title TEXT NOT NULL,content TEXT NOT NULL,created_by TEXT NOT NULL,updated_by TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,version INTEGER NOT NULL,archived INTEGER NOT NULL DEFAULT 0);
 CREATE INDEX IF NOT EXISTS coach_diagrams_session ON coach_diagrams(session_id,archived);
 CREATE TABLE IF NOT EXISTS coach_drills(id TEXT PRIMARY KEY,author_email TEXT NOT NULL REFERENCES coach_users(email),request_id TEXT NOT NULL,title TEXT NOT NULL,skill TEXT NOT NULL,minutes INTEGER NOT NULL CHECK(minutes BETWEEN 1 AND 120),target TEXT NOT NULL CHECK(target IN('warmup','technical','game')),setup TEXT NOT NULL,coaching TEXT NOT NULL,progression TEXT NOT NULL,equipment TEXT NOT NULL,diagram TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,updated_by TEXT NOT NULL REFERENCES coach_users(email),version INTEGER NOT NULL,archived INTEGER NOT NULL DEFAULT 0,UNIQUE(author_email,request_id));
 CREATE INDEX IF NOT EXISTS coach_drills_author ON coach_drills(author_email,archived,updated_at);
 CREATE TABLE IF NOT EXISTS coach_review_snoozes(review_key TEXT PRIMARY KEY,snoozed_at TEXT NOT NULL,actor_email TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS removed_player_profiles(player_id TEXT PRIMARY KEY,removed_at TEXT NOT NULL,removed_by TEXT NOT NULL REFERENCES coach_users(email),recovery TEXT);
 CREATE TABLE IF NOT EXISTS books_review_decisions(review_key TEXT PRIMARY KEY,decision TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS coach_pending_payments(id TEXT PRIMARY KEY,actor TEXT NOT NULL,payer TEXT NOT NULL,name TEXT NOT NULL,payload TEXT NOT NULL,awaiting_balance INTEGER NOT NULL DEFAULT 0,expected_due_cents INTEGER,UNIQUE(actor,payer));
 CREATE TABLE IF NOT EXISTS coach_tasks(id TEXT PRIMARY KEY,author_email TEXT NOT NULL,session_id TEXT,title TEXT NOT NULL,due_date TEXT,status TEXT NOT NULL,version INTEGER NOT NULL,created_at TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS coach_audit(id TEXT PRIMARY KEY,actor_email TEXT NOT NULL,action TEXT NOT NULL,target TEXT NOT NULL,occurred_at TEXT NOT NULL,detail TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS coach_attendance_saves(id TEXT PRIMARY KEY, actor TEXT NOT NULL, actor_version INTEGER NOT NULL, session_id TEXT NOT NULL, attendance_id TEXT NOT NULL, player_id TEXT NOT NULL, payload TEXT NOT NULL, outcome TEXT);
 CREATE INDEX IF NOT EXISTS coach_attendance_saves_actor ON coach_attendance_saves(actor,actor_version) WHERE outcome IS NULL;
 CREATE INDEX IF NOT EXISTS coach_attendance_saves_seat ON coach_attendance_saves(session_id,attendance_id,player_id) WHERE outcome IS NULL;
 CREATE TABLE IF NOT EXISTS coach_attendance_commands(id TEXT PRIMARY KEY,actor_email TEXT NOT NULL,session_id TEXT NOT NULL,attendance_id TEXT NOT NULL,payload TEXT NOT NULL,state TEXT NOT NULL,created_at TEXT NOT NULL);`);
 // Additive and repeatable for existing local SQLite and Durable Object databases.
 if(!store.all('PRAGMA table_info(coach_pending_payments)').some(column=>column.name==='expected_due_cents'))store.run('ALTER TABLE coach_pending_payments ADD COLUMN expected_due_cents INTEGER');
 if(!store.all('PRAGMA table_info(coach_notes)').some(column=>column.name==='goal_json'))store.run('ALTER TABLE coach_notes ADD COLUMN goal_json TEXT');
 // Presentation only: canonical email continues to own every record and permission.
 if(!store.all('PRAGMA table_info(coach_users)').some(column=>column.name==='display_email'))store.run('ALTER TABLE coach_users ADD COLUMN display_email TEXT');
 if(!store.all('PRAGMA table_info(coach_users)').some(column=>column.name==='family_access'))store.run('ALTER TABLE coach_users ADD COLUMN family_access INTEGER NOT NULL DEFAULT 0 CHECK(family_access IN (0,1))');
 if(!store.all('PRAGMA table_info(removed_player_profiles)').some(column=>column.name==='recovery'))store.run('ALTER TABLE removed_player_profiles ADD COLUMN recovery TEXT');
 const stamp=()=>clock().toISOString(),audit=(actor,action,target,detail)=>store.run('INSERT INTO coach_audit VALUES(?,?,?,?,?,?)',token('audit_'),actor.email,action,target,stamp(),JSON.stringify(detail));
 const activeAttendanceSaves=new Map();
 const removedProfileIds=()=>new Set(store.all('SELECT player_id FROM removed_player_profiles').map(row=>row.player_id));
 function userProfile(row){
  if(!row||!row.active)deny('ACCOUNT_NOT_ACTIVE');
  return {email:row.email,name:row.name,role:row.role,...(row.role==='owner'||row.role==='admin'&&row.family_access?{familyAccess:true}:{}),sessionVersion:row.session_version,...(row.display_email?{displayEmail:row.display_email}:{})};
 }
 const existingOwners=store.all("SELECT email FROM coach_users WHERE role='owner'");
 if(existingOwners.length>1||existingOwners.some(owner=>owner.email!==ownerEmail))throw Error('COACH_OWNER_CONFIGURATION_MISMATCH');
 const existingOwnerAccount=store.get('SELECT role FROM coach_users WHERE email=?',ownerEmail);if(existingOwnerAccount&&existingOwnerAccount.role!=='owner')throw Error('COACH_OWNER_CONFIGURATION_MISMATCH');
 store.run('INSERT OR IGNORE INTO coach_users(email,name,role,created_at) VALUES(?,?,?,?)',ownerEmail,ownerName,'owner',stamp());
 const api={
  ownerEmail,
  reviewSnoozes(actor){api.owner(actor);return store.all('SELECT review_key FROM coach_review_snoozes').map(row=>row.review_key);},
  snoozeReviews(actor,keys,snoozed){
   api.owner(actor);
   if(!Array.isArray(keys)||!keys.length||keys.length>256||keys.some(key=>typeof key!=='string'||!/^([a-f0-9]{64})$/.test(key))||typeof snoozed!=='boolean')deny('INVALID_REQUEST',400);
   return store.transaction(()=>{
    for(const key of new Set(keys)){
     if(snoozed)store.run('INSERT OR IGNORE INTO coach_review_snoozes VALUES(?,?,?)',key,stamp(),actor.email);
     else store.run('DELETE FROM coach_review_snoozes WHERE review_key=?',key);
     audit(actor,snoozed?'review-snoozed':'review-restored',key,{});
    }
    return {reviewSnoozes:api.reviewSnoozes(actor)};
   });
  },
  actor(address){return userProfile(store.get('SELECT * FROM coach_users WHERE email=?',email(address)));},
  full(actor){return ['owner','admin'].includes(api.actor(actor.email).role);},
  owner(actor){if(api.actor(actor.email).role!=='owner')deny('OWNER_ONLY');},
  requireFamilyAccess(actor){if(!api.actor(actor.email).familyAccess)deny();},
  playerProfileRemoved(actor,playerId){
   api.requireFamilyAccess(actor);
   return !!store.get('SELECT player_id FROM removed_player_profiles WHERE player_id=?',rid(playerId));
  },
  removePlayerProfile(actor,playerId,profile){
   return store.transaction(()=>{
    if(!api.playerProfileRemoved(actor,playerId)){
     const recovery=JSON.stringify({...profile,removalKey:token('removal_')});
     store.run('INSERT INTO removed_player_profiles(player_id,removed_at,removed_by,recovery) VALUES(?,?,?,?)',playerId,stamp(),actor.email,recovery);
     audit(actor,'player-profile-removed',playerId,{});
    }
    return {playerId};
   });
  },
  deletedPlayerProfiles(actor){
   api.requireFamilyAccess(actor);
   return store.all(`SELECT d.player_id AS id,d.removed_at AS removedAt,u.name AS removedBy,d.recovery
    FROM removed_player_profiles d JOIN coach_users u ON u.email=d.removed_by
    ORDER BY d.removed_at DESC,d.player_id`).map(({recovery,...row})=>({
     ...row,removalKey:row.removedAt,...JSON.parse(recovery||'{}')
    }));
  },
  restorePlayerProfile(actor,playerId,removalKey){
   return store.transaction(()=>{
    api.requireFamilyAccess(actor);rid(playerId);
    if(typeof removalKey!=='string'||!removalKey.trim()||removalKey.length>100)deny('INVALID_REQUEST',400);
    const row=store.get("SELECT COALESCE(json_extract(recovery,'$.removalKey'),removed_at) AS removalKey FROM removed_player_profiles WHERE player_id=?",playerId);
    if(!row){
     const restored=store.get("SELECT 1 AS found FROM coach_audit WHERE action='player-profile-restored' AND target=? AND json_extract(detail,'$.removalKey')=? LIMIT 1",playerId,removalKey);
     if(!restored)deny('DELETED_PROFILE_NOT_FOUND',404);
    }else{
     if(row.removalKey!==removalKey)deny('PROFILE_DELETION_CHANGED',409);
     store.run('DELETE FROM removed_player_profiles WHERE player_id=?',playerId);
     audit(actor,'player-profile-restored',playerId,{removalKey});
    }
    return {playerId};
   });
  },
  activeRegisteredPlayers(actor,players){
   api.requireFamilyAccess(actor);
   const removed=removedProfileIds();
   return players.filter(player=>!removed.has(player.id));
  },
  canSession(actor,sessionId){
   rid(sessionId);
   if(sessionExists&&!sessionExists(sessionId))return false;
   return api.full(actor)||!!store.get('SELECT email FROM coach_assignments WHERE email=? AND session_id=?',actor.email,sessionId);
  },
  requireSession(actor,sessionId){if(!api.canSession(actor,sessionId))deny();},
  scope(actor,data){
   const row=store.get('SELECT coach_users.*, (SELECT json_group_array(player_id) FROM removed_player_profiles) AS removed_profiles FROM coach_users WHERE email=?',email(actor.email));
   const fresh=userProfile(row);
   let sessions;
   if(['owner','admin'].includes(fresh.role)){
    sessions=data.sessions.map(s=>({...s,...(!fresh.familyAccess?{issues:(s.issues||[]).map(({player,reason})=>({player,reason}))}:{})}));
   }else{
    const assigned=new Set(store.all('SELECT session_id FROM coach_assignments WHERE email=?',fresh.email).map(row=>row.session_id));
    sessions=data.sessions.filter(s=>assigned.has(rid(s.id))).map(s=>({...s,issues:[],players:s.players.map(p=>({
     attendanceId:p.attendanceId,age:p.age,playerId:p.playerId,name:p.name,kind:p.kind,status:p.status,response:p.response,
     actualAttendance:p.actualAttendance,updatedAt:p.updatedAt,issues:[],
     ...(Number.isSafeInteger(p.attendanceVersion)?{attendanceVersion:p.attendanceVersion}:{})
    }))}));
   }
   const removed=new Set(JSON.parse(row.removed_profiles));
   if(removed.size)for(const session of sessions){
    if(session.players?.some(player=>removed.has(player.playerId))){
     session.players=session.players.map(player=>removed.has(player.playerId)?{...player,profileRemoved:true}:player);
    }
   }
   return {...data,sessions,profile:fresh};
  },
  users(actor){api.owner(actor);return store.all("SELECT email,name,CASE WHEN role='admin' AND family_access=1 THEN 'super_admin' ELSE role END AS role,active,session_version,display_email FROM coach_users ORDER BY role,email").map(({display_email,...u})=>({...u,...(display_email?{displayEmail:display_email}:{}),assignments:store.all('SELECT session_id FROM coach_assignments WHERE email=?',u.email).map(s=>s.session_id)}));},
  coachingTeam(actor){if(!api.full(actor))deny();return store.all("SELECT email,name,CASE WHEN role='admin' AND family_access=1 THEN 'super_admin' ELSE role END AS role,active FROM coach_users ORDER BY role,email").map(u=>({email:u.email,name:u.name,role:u.role,active:u.active,assignments:store.all('SELECT session_id FROM coach_assignments WHERE email=? ORDER BY session_id',u.email).map(s=>s.session_id)}));},
  coachingNotes(actor,address){if(!api.full(actor))deny();address=email(address);if(!store.get('SELECT email FROM coach_users WHERE email=?',address))deny('COACH_NOT_FOUND',404);return store.all('SELECT * FROM coach_notes WHERE archived=0 AND author_email=? ORDER BY updated_at DESC,id LIMIT 200',address).map(noteRow);},
  saveUser(actor,{email:address,name,role,active=true,expectedVersion=null}){
   api.owner(actor);
   address=email(address);
   if(!['admin','super_admin','coach'].includes(role)||address===ownerEmail||typeof active!=='boolean')deny('INVALID_ACCOUNT_CHANGE',400);
   name=txt(name,100);
   const familyAccess=role==='super_admin'?1:0, coachingRole=familyAccess?'admin':role;
   return store.transaction(()=>{
    const old=store.get('SELECT session_version FROM coach_users WHERE email=?',address);
    if((old?.session_version??null)!==expectedVersion)deny('ACCOUNT_CHANGED',409);
    if(old)store.run('UPDATE coach_users SET name=?,role=?,family_access=?,active=?,session_version=session_version+1 WHERE email=?',name,coachingRole,familyAccess,+active,address);
    else store.run('INSERT INTO coach_users(email,name,role,family_access,active,created_at) VALUES(?,?,?,?,?,?)',address,name,coachingRole,familyAccess,+active,stamp());
    audit(actor,old?'account-updated':'account-created',address,{role,active});
    return api.users(actor);
   });
  },
  assign(actor,{email:address,sessionId,assigned}){if(!api.full(actor))deny();const user=api.actor(address);if(user.role!=='coach'||typeof assigned!=='boolean')deny('INVALID_ASSIGNMENT',400);rid(sessionId);if(assigned)store.run('INSERT OR IGNORE INTO coach_assignments VALUES(?,?,?)',user.email,sessionId,actor.email);else store.run('DELETE FROM coach_assignments WHERE email=? AND session_id=?',user.email,sessionId);audit(actor,assigned?'coach-assigned':'coach-unassigned',sessionId,{email:user.email});return {saved:true};},
  notes(actor,{sessionId=null,playerId=null}={}){if(sessionId)api.requireSession(actor,sessionId);if(playerId)rid(playerId);const clauses=['archived=0'],params=[];if(!api.full(actor)){clauses.push('author_email=?');params.push(actor.email);}if(sessionId){clauses.push('session_id=?');params.push(sessionId);}if(playerId){clauses.push('player_id=?');params.push(playerId);}return store.all('SELECT * FROM coach_notes WHERE '+clauses.join(' AND ')+' ORDER BY updated_at DESC LIMIT 200',...params).map(noteRow);},
  saveNote(actor,{id=null,playerId=null,sessionId,category='General',body,reviewDate=null,expectedVersion=0,goal}){
   api.requireSession(actor,sessionId);rid(playerId,true);
   if(!['General','Technical','Tactical','Physical','Confidence','Goal','Session review'].includes(category))deny('INVALID_CATEGORY',400);
   body=txt(body);if(reviewDate!==null&&(!/^\d{4}-\d{2}-\d{2}$/.test(reviewDate)||new Date(reviewDate+'T00:00:00Z').toISOString().slice(0,10)!==reviewDate))deny('INVALID_DATE',400);
   if(goal!==undefined&&goal!==null){if(category!=='Goal'||!playerId)deny('INVALID_GOAL',400);goal=goalFields(goal);}
   return store.transaction(()=>{
    const old=id?store.get('SELECT * FROM coach_notes WHERE id=?',id):null;
    if(id&&(!old||old.archived||(!api.full(actor)&&old.author_email!==actor.email)))deny();
    if(old&&(old.session_id!==sessionId||old.player_id!==playerId))deny('NOTE_TARGET_CHANGED',409);
    if((old?.version||0)!==expectedVersion)deny('NOTE_CHANGED',409);
    const previousGoal=noteRow(old)?.goal,details=category==='Goal'?(goal===undefined?previousGoal??null:goal):null;
    if(details?.drillId&&details.drillId!==previousGoal?.drillId){
     const drill=store.get('SELECT author_email,archived FROM coach_drills WHERE id=?',details.drillId);
     if(!drill||drill.archived||!api.full(actor)&&drill.author_email!==actor.email)deny('INVALID_GOAL_DRILL',400);
    }
    id=old?.id||token('note_');const at=stamp(),goalJSON=details===null?null:JSON.stringify(details);
    if(old)store.run('UPDATE coach_notes SET category=?,body=?,review_date=?,updated_at=?,version=version+1,goal_json=? WHERE id=?',category,body,reviewDate,at,goalJSON,id);
    else store.run('INSERT INTO coach_notes(id,author_email,player_id,session_id,category,body,review_date,created_at,updated_at,version,archived,goal_json) VALUES(?,?,?,?,?,?,?,?,?,1,0,?)',id,actor.email,playerId,sessionId,category,body,reviewDate,at,at,goalJSON);
    audit(actor,old?'note-updated':'note-created',id,{author:old?.author_email||actor.email,previousVersion:old?.version||0});
    return noteRow(store.get('SELECT * FROM coach_notes WHERE id=?',id));
   });
  },
  archiveNote(actor,{id,expectedVersion}){return store.transaction(()=>{const old=store.get('SELECT * FROM coach_notes WHERE id=?',id);if(!old||(!api.full(actor)&&old.author_email!==actor.email))deny();api.requireSession(actor,old.session_id);if(old.version!==expectedVersion)deny('NOTE_CHANGED',409);store.run('UPDATE coach_notes SET archived=1,version=version+1,updated_at=? WHERE id=?',stamp(),id);audit(actor,'note-archived',id,{version:old.version});return {saved:true};});},
  plan(actor,sessionId){api.requireSession(actor,sessionId);const p=store.get('SELECT * FROM coach_plans WHERE session_id=?',sessionId);return p?{...p,content:JSON.parse(p.content)}:{session_id:sessionId,version:0,content:{}};},
  savePlan(actor,{sessionId,content,expectedVersion}){api.requireSession(actor,sessionId);validatePlanContent(content);return store.transaction(()=>{const old=api.plan(actor,sessionId);if(old.version!==expectedVersion)deny('PLAN_CHANGED',409);store.run('INSERT INTO coach_plans VALUES(?,?,?,?,?) ON CONFLICT(session_id) DO UPDATE SET content=excluded.content,updated_by=excluded.updated_by,updated_at=excluded.updated_at,version=excluded.version',sessionId,JSON.stringify(content),actor.email,stamp(),old.version+1);audit(actor,'plan-updated',sessionId,{version:old.version+1});return api.plan(actor,sessionId);});},
  tasks(actor){const full=api.full(actor);return store.all('SELECT * FROM coach_tasks ORDER BY status,due_date,created_at').filter(t=>full||t.author_email===actor.email);},
  drills(actor){
   const fresh=api.actor(actor.email),full=['owner','admin'].includes(fresh.role);
   return store.all('SELECT * FROM coach_drills WHERE archived=0'+(full?'':' AND author_email=?')+' ORDER BY updated_at DESC,id',...(full?[]:[fresh.email])).map(drillRow);
  },
  saveDrill(actor,{id=null,requestId,expectedVersion=0,...input}){
   const fresh=api.actor(actor.email),full=['owner','admin'].includes(fresh.role),fields=drillFields(input);
   if(!Number.isSafeInteger(expectedVersion)||expectedVersion<0)deny('INVALID_DRILL',400);
   if(id!==null){drillId(id);if(requestId!==undefined&&requestId!==null)deny('INVALID_DRILL',400);}
   else if(typeof requestId!=='string'||!/^[A-Za-z0-9_-]{16,100}$/.test(requestId))deny('INVALID_DRILL',400);
   return store.transaction(()=>{
    const old=id?store.get('SELECT * FROM coach_drills WHERE id=?',id):store.get('SELECT * FROM coach_drills WHERE author_email=? AND request_id=?',fresh.email,requestId);
    if(id&&(!old||!full&&old.author_email!==fresh.email))deny();
    if(old?.archived)deny('DRILL_ARCHIVED',409);
    if(!id&&old){
     if(expectedVersion!==0||old.version!==1)deny('DRILL_CHANGED',409);
     if(drillSnapshot(drillRow(old))!==drillSnapshot(fields))deny('DRILL_REQUEST_REUSED',409);
     return drillRow(old); // Exact retry of a verified create, never a second record or audit event.
    }
    if((old?.version||0)!==expectedVersion)deny('DRILL_CHANGED',409);
    if(!old&&store.get('SELECT COUNT(*) AS count FROM coach_drills WHERE author_email=? AND archived=0',fresh.email).count>=200)deny('DRILL_LIMIT',409);
    const at=stamp(),diagram=fields.diagram===null?null:JSON.stringify(fields.diagram);
    if(old)store.run('UPDATE coach_drills SET title=?,skill=?,minutes=?,target=?,setup=?,coaching=?,progression=?,equipment=?,diagram=?,updated_by=?,updated_at=?,version=version+1 WHERE id=?',fields.title,fields.skill,fields.minutes,fields.target,fields.setup,fields.coaching,fields.progression,fields.equipment,diagram,fresh.email,at,id);
    else{id=token('drill_');store.run('INSERT INTO coach_drills(id,author_email,request_id,title,skill,minutes,target,setup,coaching,progression,equipment,diagram,created_at,updated_at,updated_by,version,archived) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,0)',id,fresh.email,requestId,fields.title,fields.skill,fields.minutes,fields.target,fields.setup,fields.coaching,fields.progression,fields.equipment,diagram,at,at,fresh.email);}
    audit(fresh,old?'drill-updated':'drill-created',id,{author:old?.author_email||fresh.email,version:(old?.version||0)+1});
    return drillRow(store.get('SELECT * FROM coach_drills WHERE id=?',id));
   });
  },
  archiveDrill(actor,{id,expectedVersion}){
   const fresh=api.actor(actor.email),full=['owner','admin'].includes(fresh.role);drillId(id);
   if(!Number.isSafeInteger(expectedVersion)||expectedVersion<1)deny('INVALID_DRILL',400);
   return store.transaction(()=>{
    const old=store.get('SELECT * FROM coach_drills WHERE id=?',id);
    if(!old||!full&&old.author_email!==fresh.email)deny();
    if(old.archived){if(old.version===expectedVersion+1)return {saved:true};deny('DRILL_ARCHIVED',409);}
    if(old.version!==expectedVersion)deny('DRILL_CHANGED',409);
    store.run('UPDATE coach_drills SET archived=1,updated_by=?,updated_at=?,version=version+1 WHERE id=?',fresh.email,stamp(),id);
    audit(fresh,'drill-archived',id,{author:old.author_email,version:old.version+1});return {saved:true};
   });
  },
  diagrams(actor,sessionId){api.requireSession(actor,sessionId);return store.all('SELECT id,session_id,title,content,created_by,updated_by,created_at,updated_at,version FROM coach_diagrams WHERE session_id=? AND archived=0 ORDER BY updated_at DESC,id',sessionId).map(row=>({...row,content:JSON.parse(row.content)}));},
  saveDiagram(actor,{id=null,sessionId,title,content,expectedVersion=0}){
   api.requireSession(actor,sessionId);title=txt(title,80);content=validateDiagram(content);
   if(!Number.isSafeInteger(expectedVersion)||expectedVersion<0||id!==null&&(typeof id!=='string'||!/^diagram_[A-Za-z0-9_-]{27}$/.test(id)))deny('INVALID_DIAGRAM',400);
   return store.transaction(()=>{
    const old=id?store.get('SELECT * FROM coach_diagrams WHERE id=?',id):null;
    if(id&&(!old||old.session_id!==sessionId))deny();
    if(old?.archived)deny('DIAGRAM_ARCHIVED',409);
    if((old?.version||0)!==expectedVersion)deny('DIAGRAM_CHANGED',409);
    if(!old&&store.get('SELECT COUNT(*) AS count FROM coach_diagrams WHERE session_id=? AND archived=0',sessionId).count>=20)deny('DIAGRAM_LIMIT',409);
    id=old?.id||token('diagram_');const at=stamp();
    if(old)store.run('UPDATE coach_diagrams SET title=?,content=?,updated_by=?,updated_at=?,version=version+1 WHERE id=?',title,JSON.stringify(content),actor.email,at,id);
    else store.run('INSERT INTO coach_diagrams VALUES(?,?,?,?,?,?,?,?,1,0)',id,sessionId,title,JSON.stringify(content),actor.email,actor.email,at,at);
    audit(actor,old?'diagram-updated':'diagram-created',id,{sessionId,version:(old?.version||0)+1});
    return api.diagrams(actor,sessionId).find(row=>row.id===id);
   });
  },
  archiveDiagram(actor,{id,sessionId,expectedVersion}){
   api.requireSession(actor,sessionId);
   if(typeof id!=='string'||!/^diagram_[A-Za-z0-9_-]{27}$/.test(id)||!Number.isSafeInteger(expectedVersion)||expectedVersion<1)deny('INVALID_DIAGRAM',400);
   return store.transaction(()=>{
    const old=store.get('SELECT * FROM coach_diagrams WHERE id=?',id);
    if(!old||old.session_id!==sessionId)deny();
    if(old.archived)deny('DIAGRAM_ARCHIVED',409);
    if(old.version!==expectedVersion)deny('DIAGRAM_CHANGED',409);
    store.run('UPDATE coach_diagrams SET archived=1,updated_by=?,updated_at=?,version=version+1 WHERE id=?',actor.email,stamp(),id);
    audit(actor,'diagram-archived',id,{sessionId,version:old.version+1});return {saved:true};
   });
  },
  saveTask(actor,{id=null,title,sessionId=null,dueDate=null,status='open',expectedVersion=0}){if(sessionId)api.requireSession(actor,sessionId);title=txt(title,250);if(!['open','done'].includes(status)||dueDate!==null&&(!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)||new Date(dueDate+'T00:00:00Z').toISOString().slice(0,10)!==dueDate))deny('INVALID_TASK',400);return store.transaction(()=>{const old=id?store.get('SELECT * FROM coach_tasks WHERE id=?',id):null;if(id&&(!old||!api.full(actor)&&old.author_email!==actor.email))deny();if((old?.version||0)!==expectedVersion)deny('TASK_CHANGED',409);id=old?.id||token('task_');if(old)store.run('UPDATE coach_tasks SET title=?,due_date=?,status=?,version=version+1 WHERE id=?',title,dueDate,status,id);else store.run('INSERT INTO coach_tasks VALUES(?,?,?,?,?,?,1,?)',id,actor.email,sessionId,title,dueDate,status,stamp());audit(actor,'task-saved',id,{status});return api.tasks(actor);});},
  audit(actor){if(!api.full(actor))deny();return store.all('SELECT id,actor_email,action,target,occurred_at,detail FROM coach_audit ORDER BY occurred_at DESC LIMIT 100');},
  bookDecisions(){return new Map(store.all('SELECT * FROM books_review_decisions').map(r=>[r.review_key,r.decision]));},
  trackAttendanceSave(actor,input){
   api.requireSession(actor,input.sessionId);
   const id=input.commandId,payload=JSON.stringify(input),old=store.get('SELECT actor,actor_version,payload FROM coach_attendance_saves WHERE id=?',id);
   if(old&&(old.actor!==actor.email||old.actor_version!==actor.sessionVersion||old.payload!==payload))deny('COMMAND_CONFLICT',409);
   if(!old)store.run('INSERT INTO coach_attendance_saves(id,actor,actor_version,session_id,attendance_id,player_id,payload) VALUES(?,?,?,?,?,?,?)',
    id,actor.email,actor.sessionVersion,input.sessionId,input.attendanceId,input.playerId,payload);
   activeAttendanceSaves.set(id,(activeAttendanceSaves.get(id)||0)+1);
   return ()=>{
    const remaining=activeAttendanceSaves.get(id)-1;
    if(remaining)activeAttendanceSaves.set(id,remaining);else activeAttendanceSaves.delete(id);
   };
  },
  pendingAttendance(actor,sessions){
   const pending=store.all('SELECT session_id,attendance_id,player_id,payload FROM coach_attendance_saves WHERE actor=? AND actor_version=? AND outcome IS NULL ORDER BY rowid',actor.email,actor.sessionVersion);
   if(!pending.length)return [];
   const bySession=new Map(sessions.map(row=>[row.id,row]));
   return pending.filter(row=>bySession.get(row.session_id)?.players.some(p=>p.attendanceId===row.attendance_id&&p.playerId===row.player_id)).map(row=>JSON.parse(row.payload));
  },
  attendanceSaveStatus(actor,id){
   const saved=store.get('SELECT session_id,outcome,payload FROM coach_attendance_saves WHERE id=? AND actor=? AND actor_version=?',id,actor.email,actor.sessionVersion);
   if(!saved||!api.canSession(actor,saved.session_id))deny('ATTENDANCE_COMMAND_NOT_FOUND',404);
   const outcome=saved.outcome?JSON.parse(saved.outcome):{state:'pending',...(!activeAttendanceSaves.has(id)?{retry:true}:{})};
   return {...outcome,command:JSON.parse(saved.payload)};
  },
  finishAttendanceSave(input,outcome){
   store.transaction(()=>{
    store.run('UPDATE coach_attendance_saves SET outcome=? WHERE id=? AND outcome IS NULL',JSON.stringify(outcome),input.commandId);
    if(outcome.state==='failed'&&['ATTENDANCE_CHANGED','ATTENDANCE_IDENTITY_CHANGED'].includes(outcome.error)){
     store.run("UPDATE coach_attendance_commands SET state='superseded' WHERE id=? AND state='pending'",input.commandId);
    }
    // Once a later command confirms this seat, an abandoned older command can never write over it.
    if(outcome.state==='confirmed'){
     const superseded={state:'failed',error:'ATTENDANCE_CHANGED',currentStatus:outcome.status,message:'A later attendance change was saved. Review the current mark.'};
     const olderOnSeat='session_id=? AND attendance_id=? AND player_id=? AND outcome IS NULL AND rowid<(SELECT rowid FROM coach_attendance_saves WHERE id=?)';
     const seat=[input.sessionId,input.attendanceId,input.playerId,input.commandId];
     store.run("UPDATE coach_attendance_commands SET state='superseded' WHERE state='pending' AND id IN (SELECT id FROM coach_attendance_saves WHERE "+olderOnSeat+')',...seat);
     store.run('UPDATE coach_attendance_saves SET outcome=? WHERE '+olderOnSeat,JSON.stringify(superseded),...seat);
    }
   });
  },
  rememberPayment(actor,input,name,expectedDueCents){
   api.owner(actor);
   const old=store.get('SELECT actor,payload FROM coach_pending_payments WHERE id=?',input.id);
   const resume=Object.keys(input).length===1;
   if(old){
    if(old.actor!==actor.email||(!resume&&old.payload!==JSON.stringify(input)))deny('PAYMENT_CONFLICT',409);
    return JSON.parse(old.payload);
   }
   if(resume)return input; // Existing ledger receipts can predate the Overview marker.
   const payer=input.familyId||input.playerId;
   if(store.get('SELECT id FROM coach_pending_payments WHERE actor=? AND payer=?',actor.email,payer))deny('PAYMENT_PENDING',409);
   // Keep the display estimate separate from the validated command used to recover the receipt.
   const estimate=!input.receiptId&&Number.isSafeInteger(expectedDueCents)&&expectedDueCents>=0?expectedDueCents:null;
   store.run('INSERT INTO coach_pending_payments(id,actor,payer,name,payload,expected_due_cents) VALUES(?,?,?,?,?,?)',input.id,actor.email,payer,name,JSON.stringify(input),estimate);
   return input;
  },
  pendingPayments(actor){
   api.owner(actor);
   return store.all('SELECT id,name,payload,expected_due_cents FROM coach_pending_payments WHERE actor=?',actor.email).map(row=>{
    const {familyId,playerId}=JSON.parse(row.payload);
    return {id:row.id,name:row.name,...(familyId?{familyId}:{playerId}),...(row.expected_due_cents!==null?{expectedDueCents:row.expected_due_cents}:{}),resumeOnOpen:true};
   });
  },
  forgetPayment(actor,id){store.run('DELETE FROM coach_pending_payments WHERE actor=? AND id=?',actor.email,id);},
  awaitPaymentBalance(actor,id){store.run('UPDATE coach_pending_payments SET awaiting_balance=1 WHERE actor=? AND id=?',actor.email,id);},
  paymentsAwaitingBalance(actor){
   api.owner(actor);
   return store.all('SELECT id,payload FROM coach_pending_payments WHERE actor=? AND awaiting_balance=1',actor.email).map(row=>{
    const {familyId,playerId}=JSON.parse(row.payload);
    return {id:row.id,...(familyId?{familyId}:{playerId})};
   });
  },
  decideBookReview(actor,key,decision){
   api.owner(actor);
   if(!['Already handled','Duplicate entry','No further action','Deleted','Reopen'].includes(decision))deny('INVALID_REQUEST',400);
   return store.transaction(()=>{
    if(decision==='Reopen')store.run('DELETE FROM books_review_decisions WHERE review_key=?',key);
    else store.run('INSERT OR REPLACE INTO books_review_decisions VALUES(?,?)',key,decision);
    audit(actor,'books-review-decision',key,{decision});
    return {saved:true};
   });
  },
  recordAudit:audit
 };
 const components={store,coaches:api,deny,audit,clock};
 Object.assign(api,createCoachResources(components),createMatchAnalysisStore(components),createMatchLog(components));
 Object.assign(api,createCoachAssessments(components));
 return Object.freeze(api);
}

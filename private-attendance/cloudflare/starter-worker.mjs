// Independent installation only. A pinned, short-lived restore mode has no
// ordinary staff or registration routes and accepts only an empty destination.
import {Buffer} from 'node:buffer';
import publicClub from '../club-config.json' with {type: 'json'};
import {validateClubConfig} from '../club-config.mjs';
import {deploymentIdentity} from '../deployment-config.mjs';
import {createCoachAuth} from '../coach-auth.mjs';
import {createCoachHandler} from '../coach-http.mjs';
import {deny} from '../coach-store.mjs';
import {initializeNativeStarter} from '../native-starter.mjs';
import {createBackup,restoreHandler,validBackupKey} from '../native-backup.mjs';
import {backupCron,backupRoute,offsiteBackups,readOffsiteArchive} from '../native-offsite.mjs';
import {createNativeRecovery} from '../native-recovery.mjs';
import {programmeApi} from '../programme-page.mjs';
import {registrationHandler} from '../registration-http.mjs';
import {durableSqliteStore} from './storage.mjs';
import {serveCoachAssets} from './coach-assets.mjs';

const name = 'academy-v1'; // Never select a different object on owner or domain changes.
const restoring=env=>['RESTORE_SHA256','RESTORE_UNTIL','RESTORE_OBJECT','RESTORE_AUTH_HASH'].some(key=>env[key]!==undefined);
const restorePath='/workspace/api/recovery/restore';
const routes = new Set([
  'bootstrap','desk','refresh','session','logout','users','users/save','users/invite','assign','audit',
  'coaching-team','coaching-team/notes','sessions/create',
  'programmes','programmes/save','programmes/preview','programmes/publish','programmes/withdraw',
  'programmes/registrations','programmes/resolve',
  'programmes/draft','programmes/retry-draft',
  'programmes/payments','programmes/record-payment','programmes/void-payment',
  'camp-attendance','roster-options','roster-add','roster-remove','roster-restore',
  'auth/register-options','auth/register-finish','auth/login-options','auth/login-finish',
  'auth/recover-options','auth/recover-finish','recovery/authorize','recovery/issue','recovery/replace','recovery/backup',
  'plans/save','notes/save','notes/archive','tasks/save','drills/list','drills/save','drills/archive',
  'resources/list','resources/save','resources/archive','diagrams/list','diagrams/save','diagrams/archive'
]);
function unavailable(status = 503) {
  return Response.json({error: status === 404 ? 'NOT_FOUND' : 'STARTER_UNAVAILABLE'},
    {status, headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
}
function configuration(env, club) {
  if (env.ATTENDANCE_MODE !== 'live' || env.OWNER_APPROVED !== 'true' ||
      env.COACH_DASHBOARD_ENABLED !== 'true' || env.COACH_DESK_ONLY !== 'true' ||
      env.LEDGER_DATA_PROVIDER !== 'native' || env.LIVE_AIRTABLE_WRITES !== 'false' ||
      env.LIVE_EMAIL_SENDS !== 'false' || ![undefined,'disabled','local'].includes(env.CONFIRMATION_DRAFTS) ||
      (env.CONFIRMATION_DRAFTS==='local' && !new URL(club.siteUrl).hostname.endsWith('.test')) ||
      !env.ATTENDANCE_COORDINATOR?.idFromName ||
      !env.ATTENDANCE_COORDINATOR?.get || !env.COACH_OWNER_NAME || !env.COACH_OWNER_EMAIL ||
      !env.COACH_ORIGIN || !/^[a-z][a-z0-9-]{2,47}$/.test(env.CLUB_ID || '') ||
      !/^[A-Za-z0-9_-]{43}$/.test(env.COOKIE_KEY || '') || new Set(env.COOKIE_KEY).size < 16 ||
      Object.keys(env).some(k => /^(AIRTABLE_|GMAIL_|GOOGLE_|MAILBOX_|ADMIN_KEY$)/.test(k))) {
    throw Error('INDEPENDENT_CONFIGURATION_REQUIRED');
  }
  const identity = deploymentIdentity(env);
  const site = new URL(club.siteUrl).hostname.replace(/^www\./,'');
  const host = new URL(identity.origin).hostname;
  if (!host.endsWith('.' + site) || identity.origin === new URL(club.siteUrl).origin ||
      host.endsWith('.invalid') || identity.ownerEmail.endsWith('.invalid') ||
      !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(host)) throw Error('INVALID_CLUB_HOST');
  return {...identity, clubSite:club.siteUrl, timeZone:club.timeZone, clubId:env.CLUB_ID};
}

// A technician supplies a hash, never the invitation itself. Its original expiry
// is fixed before startup. An eviction cannot renew a link or undo enrollment.
function ownerSetup(env) {
  const hash = env.OWNER_SETUP_HASH, until = Number(env.OWNER_SETUP_UNTIL);
  if (!/^[a-f0-9]{64}$/.test(hash || '') || !Number.isSafeInteger(until) ||
      until <= Date.now() || until > Date.now() + 1800000) throw Error('NEW_OWNER_SETUP_REQUIRED');
  return {hash,until};
}
function setupOwner(store, env, email) {
  if (store.get('SELECT 1 FROM staff_passkeys WHERE email=? LIMIT 1',email)) return;
  const {hash,until} = ownerSetup(env);
  const previous = store.get('SELECT * FROM staff_invites WHERE token_hash=?',hash);
  if (previous) {
    if (previous.used || previous.email !== email || previous.expires_at !== until) throw Error('SETUP_MISMATCH');
    return;
  }
  store.transaction(()=>{
    store.run('UPDATE staff_invites SET used=1 WHERE email=? AND used=0',email);
    store.run('INSERT INTO staff_invites VALUES(?,?,?,0)',hash,email,until);
  });
}
function apiPath(url) {
  const prefix = '/workspace/api/';
  return !url.search && url.pathname.startsWith(prefix) && routes.has(url.pathname.slice(prefix.length));
}
function registrationToken(url,method) {
  if (url.search || !['GET','HEAD','POST'].includes(method)) return null;
  return /^\/register\/([a-f0-9]{32})$/.exec(url.pathname)?.[1] || null;
}

export function createStarter(config) {
  const club = validateClubConfig(config);
  class AttendanceCoordinator {
    constructor(ctx, env) {
      const identity = configuration(env, club);
      const expected = env.ATTENDANCE_COORDINATOR.idFromName(name);
      if (!ctx.id || ctx.id.toString() !== expected.toString()) throw Error('WRONG_COORDINATOR');
      this.origin = identity.origin;
      const store = durableSqliteStore(ctx.storage);
      if(restoring(env)){
        this.restore=restoreHandler({store,identity,club,env,checkSetup:()=>ownerSetup(env),
          readPinned:()=>readOffsiteArchive(env,identity)});
        return;
      }
      // Refuse to claim a fresh store if the initial approval link is absent.
      if (!store.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='staff_passkeys'")) {
        ownerSetup(env);
      }
      const {coaches, createSession, overview, programmes, registrations, confirmations, payments, attendance, rosterEditor} = initializeNativeStarter({
        store,...identity,confirmationClub:env.CONFIRMATION_DRAFTS==='local'?club:null
      });
      const accepting = env.PARENT_REGISTRATION_ENABLED === 'true';
      this.register = registrationHandler({club,registrations,accepting,origin:this.origin,key:env.COOKIE_KEY});
      const auth = createCoachAuth({store,coaches,origin:this.origin,rpName:club.name+' Coach Desk'});
      const recovery=createNativeRecovery({store,coaches,auth,origin:this.origin,rpName:club.name+' Coach Desk'});
      const backupEnabled=validBackupKey(env.ACADEMY_BACKUP_KEY) && env.ACADEMY_BACKUP_KEY!==env.COOKIE_KEY;
      // An old invitation must never enroll a newly promoted or reactivated user.
      // Revoke it in the same transaction as the owner's access change.
      store.run(`CREATE TRIGGER IF NOT EXISTS academy_revoke_staff_setup
        AFTER UPDATE OF role,family_access,active ON coach_users
        WHEN NEW.role<>OLD.role OR NEW.family_access<>OLD.family_access OR NEW.active<>OLD.active
        BEGIN
          UPDATE staff_invites SET used=1 WHERE email=OLD.email AND used=0;
          UPDATE staff_challenges SET used=1 WHERE email=OLD.email AND used=0;
        END;`);
      setupOwner(store,env,identity.ownerEmail);
      this.offsite=offsiteBackups({store,identity,env});
      const staff = {
        ...coaches, createDatedSession:createSession,
        recovery,
        downloadBackup:backupEnabled ? async actor=>{
          coaches.owner(actor);
          const createdAt=new Date().toISOString();
          const archive=await createBackup({store,key:env.ACADEMY_BACKUP_KEY,createdAt});
          return {archive:Buffer.from(archive).toString('base64'),createdAt};
        }:null,
        programmes:programmeApi(programmes,club,this.origin,registrations,accepting,confirmations,payments),
        markCampAttendance:attendance.mark, rosterEditor,
        assign(actor,input) {
          coaches.owner(actor);
          return store.transaction(()=>{
            const coach = coaches.actor(input.email);
            if (coach.role !== 'coach' || typeof input.assigned !== 'boolean') deny('INVALID_ASSIGNMENT',400);
            if (coaches.canSession(coach,input.sessionId) === input.assigned) return {saved:true};
            return coaches.assign(actor,input);
          });
        },
        saveUser(actor,input) {
          coaches.owner(actor);
          if (!['coach','admin','super_admin'].includes(input.role)) deny('INVALID_ACCOUNT_CHANGE',400);
          return coaches.saveUser(actor,input);
        }
      };
      this.handler = createCoachHandler({
        coaches:staff, auth, origin:this.origin, timeZone:club.timeZone, cookieKey:env.COOKIE_KEY,
        overview:(_,actor)=>({...overview(actor),independentAcademy:true,campRegistrationEnabled:accepting,
          ...(actor?.role==='owner'?{backupEnabled,recoveryReady:recovery.ready(actor),offsiteBackup:this.offsite.status()}:{}),
          attendanceWritesEnabled:actor?.role==='owner' || actor?.role==='coach' || (actor?.role==='admin' && actor.familyAccess===true)}), assets:{}
      });
    }
    async fetch(request) {
      const url = new URL(request.url);
      if (url.origin !== this.origin) return unavailable(404);
      if(this.restore)return this.restore(request);
      // Internal binding only. The public Worker never forwards this route.
      if(url.pathname===backupRoute && request.method==='POST' && !url.search){
        try {
          await this.offsite.run(Number(request.headers.get('x-academy-scheduled-at')));
          return new Response(null,{status:204});
        } catch { return unavailable(); }
      }
      const token = registrationToken(url,request.method);
      if (token) return this.register(request,token);
      if (!apiPath(url)) return unavailable(404);
      return this.handler(request);
    }
  }
  const worker = {
    async scheduled(event,env) {
      if(restoring(env) || env.OFFSITE_BACKUPS===undefined || env.OFFSITE_BACKUPS==='disabled')return;
      if(env.OFFSITE_BACKUPS!=='hourly' || event.cron!==backupCron || !Number.isSafeInteger(event.scheduledTime))
        throw Error('OFFSITE_SCHEDULE_MISMATCH');
      const {origin}=configuration(env,club);
      const ns=env.ATTENDANCE_COORDINATOR;
      const result=await ns.get(ns.idFromName(name)).fetch(new Request(origin+backupRoute,{
        method:'POST',headers:{'x-academy-scheduled-at':String(event.scheduledTime)}
      }));
      if(!result.ok)throw Error('OFFSITE_BACKUP_FAILED');
    },
    async fetch(request, env) {
      try {
        const url = new URL(request.url);
        if (url.origin !== configuration(env, club).origin) return unavailable(404);
        if (url.pathname===backupRoute) return unavailable(404);
        if(restoring(env)){
          if(url.pathname!==restorePath || url.search)return unavailable();
          const ns=env.ATTENDANCE_COORDINATOR;
          return await ns.get(ns.idFromName(name)).fetch(request);
        }
        if (apiPath(url) || registrationToken(url,request.method)) {
          const ns = env.ATTENDANCE_COORDINATOR;
          return await ns.get(ns.idFromName(name)).fetch(request);
        }
        if (url.pathname === '/workspace' || url.pathname === '/workspace/' ||
            url.pathname.startsWith('/workspace/assets/') || url.pathname.startsWith('/assets/')) {
          const response = serveCoachAssets(request);
          if (!response) return unavailable(404);
          if (url.pathname === '/workspace' || url.pathname === '/workspace/') {
            // Only the independent editor embeds a script-free preview.
            response.headers.set('Content-Security-Policy',response.headers.get('Content-Security-Policy')+"; frame-src 'self'");
          }
          return response;
        }
        return unavailable(404);
      } catch { return unavailable(); }
    }
  };
  return {worker, AttendanceCoordinator};
}

const starter = createStarter(publicClub);
export const AttendanceCoordinator = starter.AttendanceCoordinator;
export default starter.worker;

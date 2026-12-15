// Independent academies only. The HTTP layer verifies an owner passkey for
// each issue / staff replacement. Recovery itself requires a new passkey.
import {createHash,randomBytes,timingSafeEqual} from 'node:crypto';
import {Buffer} from 'node:buffer';
import {generateRegistrationOptions,verifyRegistrationResponse} from '@simplewebauthn/server';
import {academyAccess} from './native-access.mjs';
import {deny,email} from './coach-store.mjs';
import {validateWorkspaceOrigin} from './deployment-config.mjs';

const purpose='owner-recovery';
const algorithms=[-7,-257];
const hash=value=>createHash('sha256').update(value).digest('hex');
const identifier=value=>typeof value==='string' && /^[A-Za-z0-9_-]{43}$/.test(value);
const expired=()=>deny('SIGN_IN_EXPIRED',401);
const invalid=()=>deny('RECOVERY_INVALID',401);
const failed=()=>deny('PASSKEY_VERIFICATION_FAILED',401);

export function createNativeRecovery({store,coaches,auth,origin,rpName='Coach Desk',clock=()=>Date.now()}) {
  origin=validateWorkspaceOrigin(origin);
  const rpID=new URL(origin).hostname, owner=coaches.ownerEmail;
  store.run(`CREATE TABLE IF NOT EXISTS staff_recovery(
    email TEXT PRIMARY KEY REFERENCES coach_users(email),code_hash TEXT NOT NULL,user_version INTEGER NOT NULL
  )`);
  const digest=code=>hash(JSON.stringify([purpose,origin,owner,code]));
  const recovery=()=>store.get('SELECT * FROM staff_recovery WHERE email=?',owner);
  function authorized(actor) {
    const fresh=academyAccess(coaches,actor,'owner');
    if (!store.get('SELECT 1 FROM staff_passkeys WHERE email=? LIMIT 1',fresh.email)) deny('SIGN_IN_REQUIRED',401);
    return fresh;
  }
  function issue(actor) {
    return store.transaction(()=>{
      const fresh=authorized(actor),code=randomBytes(32).toString('hex').toUpperCase();
      store.run('DELETE FROM staff_challenges WHERE email=? AND purpose=?',owner,purpose);
      store.run(`INSERT INTO staff_recovery VALUES(?,?,?) ON CONFLICT(email) DO UPDATE SET
        code_hash=excluded.code_hash,user_version=excluded.user_version`,owner,digest(code),fresh.sessionVersion);
      coaches.recordAudit(fresh,'owner-recovery-issued',owner,{});
      return {code};
    });
  }
  function revoke(address) {
    store.run('UPDATE coach_users SET session_version=session_version+1 WHERE email=?',address);
    store.run('DELETE FROM staff_passkeys WHERE email=?',address);
    store.run('DELETE FROM staff_sessions WHERE email=?',address);
    store.run('DELETE FROM staff_challenges WHERE email=?',address);
    store.run('UPDATE staff_invites SET used=1 WHERE email=? AND used=0',address);
  }
  function replace(actor,input) {
    return store.transaction(()=>{
      const fresh=authorized(actor),address=email(input?.email);
      if (address===owner) deny('INVALID_REPLACEMENT',400);
      const target=coaches.actor(address);
      if (!['coach','admin'].includes(target.role)) deny('INVALID_REPLACEMENT',400);
      revoke(address);
      coaches.recordAudit(fresh,'staff-passkey-reset',address,{});
      return auth.issueInvite(fresh,address);
    });
  }
  function ownerFor(codeHash) {
    const row=recovery();
    if (!row || !timingSafeEqual(Buffer.from(row.code_hash),Buffer.from(codeHash))) invalid();
    const actor=coaches.actor(owner);
    if (actor.role!=='owner' || row.user_version!==actor.sessionVersion) invalid();
    return actor;
  }
  async function options({code,browser}) {
    if (!identifier(browser)) deny('INVALID_BROWSER',403);
    if (typeof code!=='string' || code.length>100) invalid();
    const normalized=code.replace(/[\s-]/g,'').toUpperCase();
    if (!/^[0-9A-F]{64}$/.test(normalized)) invalid();
    const codeHash=digest(normalized), actor=ownerFor(codeHash);
    const options=await generateRegistrationOptions({
      rpName,rpID,userName:owner,userDisplayName:actor.name,userID:new Uint8Array(createHash('sha256').update(owner).digest()),
      attestationType:'none',preferredAuthenticatorType:'localDevice',supportedAlgorithmIDs:algorithms,
      authenticatorSelection:{residentKey:'required',userVerification:'required'}
    });
    // A rotation or another completed recovery during generation invalidates this attempt.
    return store.transaction(()=>{
      ownerFor(codeHash);
      const id=randomBytes(32).toString('base64url'),now=clock();
      store.run('DELETE FROM staff_challenges WHERE purpose=? AND expires_at<=?',purpose,now);
      store.run('INSERT INTO staff_challenges VALUES(?,?,?,?,?,?,?,0)',id,owner,purpose,options.challenge,
        hash(browser),hash(id+codeHash),now+300000);
      return {challengeId:id,options,email:owner};
    });
  }
  function check(id,browser) {
    if (!identifier(id) || !identifier(browser)) expired();
    const row=store.get('SELECT * FROM staff_challenges WHERE id=?',id);
    if (!row || row.used || row.purpose!==purpose || row.email!==owner ||
        row.browser_hash!==hash(browser) || row.expires_at<=clock()) expired();
    const current=recovery();
    if (!current || row.invite_hash!==hash(id+current.code_hash)) expired();
    return {challenge:row.challenge,actor:ownerFor(current.code_hash)};
  }
  async function finish({challengeId,response,browser}) {
    const {challenge}=check(challengeId,browser);
    let verified;
    try {
      verified=await verifyRegistrationResponse({
        response,expectedChallenge:challenge,expectedOrigin:origin,expectedRPID:rpID,
        requireUserVerification:true,requireUserPresence:true,supportedAlgorithmIDs:algorithms
      });
    } catch { failed(); }
    const key=verified.registrationInfo?.credential;
    if (!verified.verified || !key || response.id!==key.id) failed();
    const publicKey=Buffer.from(key.publicKey).toString('base64url');
    return store.transaction(()=>{
      const fresh=check(challengeId,browser);
      if (fresh.challenge!==challenge) expired();
      if (store.get('SELECT 1 FROM staff_passkeys WHERE id=? OR public_key=?',key.id,publicKey)) failed();
      revoke(owner);
      store.run('INSERT INTO staff_passkeys VALUES(?,?,?,?,?,?)',key.id,owner,publicKey,key.counter,
        JSON.stringify(key.transports||[]),new Date(clock()).toISOString());
      store.run('DELETE FROM staff_recovery WHERE email=?',owner);
      coaches.recordAudit(fresh.actor,'owner-passkey-recovered',owner,{});
      return auth.createVerifiedSession(owner);
    });
  }
  function ready(actor) {
    return actor?.role==='owner' && actor.email===owner && !!store.get(
      'SELECT 1 FROM staff_recovery WHERE email=? AND user_version=?',owner,actor.sessionVersion);
  }
  return Object.freeze({issue,replace,options,finish,ready});
}

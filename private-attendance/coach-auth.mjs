import {randomBytes,createHash} from 'node:crypto';
import {Buffer} from 'node:buffer';
import {generateRegistrationOptions,verifyRegistrationResponse,generateAuthenticationOptions,verifyAuthenticationResponse} from '@simplewebauthn/server';
import {email,deny,OWNER_EMAIL} from './coach-store.mjs';
import {validateWorkspaceOrigin} from './deployment-config.mjs';
import {validateCoachPath} from './coach-path.mjs';
const rand=()=>randomBytes(32).toString('base64url'),hash=v=>createHash('sha256').update(v).digest('hex');
export function createCoachAuth({store,coaches,origin='https://attendance.starsoccer.ca',basePath='/workspace',rpName='Star Soccer Coach Desk',clock=()=>Date.now()}){
 origin=validateWorkspaceOrigin(origin);basePath=validateCoachPath(basePath);const rpID=new URL(origin).hostname,ownerEmail=coaches.ownerEmail||OWNER_EMAIL;if(typeof rpName!=='string'||!rpName.trim()||rpName.length>100)throw Error('INVALID_COACH_NAME');
 store.run(`CREATE TABLE IF NOT EXISTS staff_passkeys(id TEXT PRIMARY KEY,email TEXT NOT NULL REFERENCES coach_users(email),public_key TEXT NOT NULL,counter INTEGER NOT NULL,transports TEXT NOT NULL,created_at TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS staff_invites(token_hash TEXT PRIMARY KEY,email TEXT NOT NULL,expires_at INTEGER NOT NULL,used INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS staff_challenges(id TEXT PRIMARY KEY,email TEXT NOT NULL,purpose TEXT NOT NULL,challenge TEXT NOT NULL,browser_hash TEXT NOT NULL,invite_hash TEXT,expires_at INTEGER NOT NULL,used INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS staff_sessions(token_hash TEXT PRIMARY KEY,email TEXT NOT NULL,user_version INTEGER NOT NULL,csrf TEXT NOT NULL,expires_at INTEGER NOT NULL);`);
 const cleanup=()=>{store.run('DELETE FROM staff_challenges WHERE expires_at<?',clock());store.run('DELETE FROM staff_sessions WHERE expires_at<?',clock());store.run('DELETE FROM staff_invites WHERE expires_at<?',clock());};
 const keys=address=>store.all('SELECT * FROM staff_passkeys WHERE email=?',address),binding=v=>{if(typeof v!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(v))deny('INVALID_BROWSER',403);return hash(v);};
 function invite(token){if(typeof token!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(token))deny('INVITE_EXPIRED',401);const i=store.get('SELECT * FROM staff_invites WHERE token_hash=?',hash(token));if(!i||i.used||i.expires_at<=clock())deny('INVITE_EXPIRED',401);coaches.actor(i.email);if(keys(i.email).length)deny('ACCOUNT_ALREADY_ENROLLED',409);return i;}
 function challenge(id,purpose,browser){const c=store.get('SELECT * FROM staff_challenges WHERE id=?',id);if(!c||c.used||c.purpose!==purpose||c.browser_hash!==binding(browser)||c.expires_at<=clock())deny('SIGN_IN_EXPIRED',401);return c;}
 // The server may bind a passkey check to a particular owner action and
 // signed-in session. Never take a purpose from the browser's request body.
 function stepUp(purpose){
  if(purpose==='login')return false;
  if(typeof purpose!=='string'||!/^step-up:[a-f0-9]{64}$/.test(purpose))deny('INVALID_REQUEST',400);
  return true;
 }
 function session(address){const actor=coaches.actor(address),token=rand(),csrf=rand(),expiresAt=clock()+12*3600000;store.run('INSERT INTO staff_sessions VALUES(?,?,?,?,?)',hash(token),actor.email,actor.sessionVersion,csrf,expiresAt);return {token,csrf,profile:actor,expiresAt:new Date(expiresAt).toISOString()};}
 return {
  createVerifiedSession(address){return session(email(address));},
  bootstrapOwner(){if(keys(ownerEmail).length)deny('ACCOUNT_ALREADY_ENROLLED',409);return this.issueInvite(coaches.actor(ownerEmail),ownerEmail);},
  issueInvite(actor,address){coaches.owner(actor);address=email(address);coaches.actor(address);if(keys(address).length)deny('ACCOUNT_ALREADY_ENROLLED',409);const token=rand(),expiresAt=clock()+30*60000;store.run('UPDATE staff_invites SET used=1 WHERE email=?',address);store.run('INSERT INTO staff_invites VALUES(?,?,?,0)',hash(token),address,expiresAt);coaches.recordAudit(actor,'passkey-enrollment-issued',address,{});return {url:origin+basePath+'#enroll='+token,expiresAt:new Date(expiresAt).toISOString()};},
  session(raw){if(typeof raw!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(raw))return null;const s=store.get('SELECT * FROM staff_sessions WHERE token_hash=?',hash(raw));if(!s||s.expires_at<=clock())return null;let actor;try{actor=coaches.actor(s.email);}catch{return null;}if(actor.sessionVersion!==s.user_version)return null;return {actor,csrf:s.csrf,expiresAt:new Date(s.expires_at).toISOString()};},
  logout(raw){if(typeof raw==='string')store.run('DELETE FROM staff_sessions WHERE token_hash=?',hash(raw));},
  async registrationOptions({token,browser,method='device'}){if(!['device','phone'].includes(method))deny('INVALID_SIGN_IN_METHOD',400);cleanup();const i=invite(token),address=i.email,options=await generateRegistrationOptions({rpName,rpID,userID:new Uint8Array(createHash('sha256').update(address).digest()),userName:address,userDisplayName:coaches.actor(address).name,attestationType:'none',preferredAuthenticatorType:method==='phone'?'remoteDevice':'localDevice',authenticatorSelection:{residentKey:'required',userVerification:'required'},supportedAlgorithmIDs:[-7,-257]});const id=rand();store.run('INSERT INTO staff_challenges VALUES(?,?,?,?,?,?,?,0)',id,address,'register',options.challenge,binding(browser),i.token_hash,clock()+300000);return {challengeId:id,options,email:address};},
  async verifyRegistration({challengeId,response,browser}){const c=challenge(challengeId,'register',browser),i=store.get('SELECT * FROM staff_invites WHERE token_hash=?',c.invite_hash);if(!i||i.used||i.expires_at<=clock()||keys(c.email).length)deny('INVITE_EXPIRED',401);let v;try{v=await verifyRegistrationResponse({response,expectedChallenge:c.challenge,expectedOrigin:origin,expectedRPID:rpID,requireUserVerification:true,requireUserPresence:true});}catch{deny('PASSKEY_VERIFICATION_FAILED',401);}if(!v.verified||!v.registrationInfo)deny('PASSKEY_VERIFICATION_FAILED',401);return store.transaction(()=>{challenge(challengeId,'register',browser);const fresh=store.get('SELECT * FROM staff_invites WHERE token_hash=?',c.invite_hash);if(!fresh||fresh.used||fresh.expires_at<=clock()||keys(c.email).length)deny('INVITE_EXPIRED',401);const k=v.registrationInfo.credential;store.run('INSERT INTO staff_passkeys VALUES(?,?,?,?,?,?)',k.id,c.email,Buffer.from(k.publicKey).toString('base64url'),k.counter,JSON.stringify(k.transports||[]),new Date(clock()).toISOString());store.run('UPDATE staff_challenges SET used=1 WHERE id=?',challengeId);store.run('UPDATE staff_invites SET used=1 WHERE token_hash=?',c.invite_hash);coaches.recordAudit(coaches.actor(c.email),'passkey-enrolled',c.email,{});return session(c.email);});},
  async loginOptions({address,browser},purpose='login'){
   const elevated=stepUp(purpose);
   cleanup();address=email(address);
   if(elevated&&address!==ownerEmail)deny('OWNER_ONLY');
   let list=[];
   try{coaches.actor(address);list=keys(address);}catch{}
   if(elevated&&!list.length)deny('SIGN_IN_REQUIRED',401);
   const options=await generateAuthenticationOptions({rpID,allowCredentials:list.map(k=>({id:k.id,transports:JSON.parse(k.transports)})),userVerification:'required'}),id=rand();
   store.run('INSERT INTO staff_challenges VALUES(?,?,?,?,?,?,?,0)',id,address,purpose,options.challenge,binding(browser),null,clock()+300000);
   return {challengeId:id,options};
  },
  async verifyLogin({challengeId,response,browser},purpose='login'){
   const elevated=stepUp(purpose);
   const c=challenge(challengeId,purpose,browser),k=store.get('SELECT * FROM staff_passkeys WHERE id=?',response?.id||'');
   if(!k||k.email!==c.email)deny('SIGN_IN_FAILED',401);
   const actor=coaches.actor(c.email);
   if(elevated&&(actor.email!==ownerEmail||actor.role!=='owner'))deny('OWNER_ONLY');
   let v;
   try{
    v=await verifyAuthenticationResponse({response,expectedChallenge:c.challenge,expectedOrigin:origin,expectedRPID:rpID,
     credential:{id:k.id,publicKey:new Uint8Array(Buffer.from(k.public_key,'base64url')),counter:k.counter,transports:JSON.parse(k.transports)},
     requireUserVerification:true});
   }catch{deny('SIGN_IN_FAILED',401);}
   if(!v.verified)deny('SIGN_IN_FAILED',401);
   return store.transaction(()=>{
    challenge(challengeId,purpose,browser);
    if(elevated){
     const fresh=coaches.actor(c.email),key=store.get('SELECT * FROM staff_passkeys WHERE id=? AND email=?',k.id,c.email);
     if(fresh.role!=='owner'||actor.sessionVersion!==fresh.sessionVersion||key?.public_key!==k.public_key||
        key.counter!==k.counter)deny('SIGN_IN_EXPIRED',401);
    }
    store.run('UPDATE staff_challenges SET used=1 WHERE id=?',challengeId);
    store.run('UPDATE staff_passkeys SET counter=? WHERE id=?',v.authenticationInfo.newCounter,k.id);
    return elevated?{actor}:session(c.email);
   });
  },
  credentialSummary(actor){coaches.owner(actor);return store.all('SELECT email,COUNT(*) AS passkeys FROM staff_passkeys GROUP BY email');}
 };
}

import {WorkerEntrypoint} from 'cloudflare:workers';
import {validCheckpoint} from '../ledger-checkpoint.mjs';
import {matchingMailboxHistory} from '../mailbox-cutover.mjs';
import {randomBytes} from 'node:crypto';
import {AttendanceCoordinator as LiveCoordinator} from './production-worker.mjs';
import {inMemoryRestore} from './restore-wasm.mjs';
import {withRecoveryCheck} from '../backup-watch.mjs';
export {default} from './production-worker.mjs';
export class AttendanceCoordinator extends withRecoveryCheck(LiveCoordinator,inMemoryRestore){}

// Named entrypoint for a Cloudflare account operator's service binding only.
// The default public Worker never dispatches these methods.
export class LedgerMigration extends WorkerEntrypoint{
 async fetch(){return new Response(null,{status:404});}
 async restore(slot,copy){
  if(!['candidate','recovery'].includes(slot)||!validCheckpoint(copy?.id))throw Error('Invalid checkpoint');
  return post(this.env,'operations-ledger-'+slot+'-'+copy.id,'install',copy);
 }
 async status(){return post(this.env,'single-private-writer-v1','status',{});}
 async rehearseMailbox(id){
  if(!validCheckpoint(id))throw Error('Invalid checkpoint');
  return post(this.env,'private-gmail-ledger-v1','mailbox-rehearse',{id});
 }
 async rehearseWorkers(id){
  const mailbox=await this.rehearseMailbox(id);
  const probe=randomBytes(16).toString('hex'),result={mailbox};
  for(const role of ['coach','mailbox','studio']){
   const instance=role==='coach'?'single-private-writer-v1':'private-gmail-ledger-v1';
   result[role+'Connection']=await post(this.env,instance,'shared-worker-relay',{id,queueHash:mailbox.queueHash,role,probe});
  }
  return result;
 }
 async handoffStatus(){
  return {coach:await post(this.env,'single-private-writer-v1','handoff-status',{}),
   mailbox:await post(this.env,'private-gmail-ledger-v1','handoff-status',{})};
 }
 async prepareWriter(id,token){
  if(!validCheckpoint(id))throw Error('Invalid checkpoint');
  const candidate=await post(this.env,'operations-ledger-candidate-'+id,'check',{id});
  const recovery=await post(this.env,'operations-ledger-recovery-'+id,'check',{id});
  if(candidate.id!==id||JSON.stringify(candidate)!==JSON.stringify(recovery))throw Error('Restore difference');
  const verified=await this.rehearseWorkers(id);
  if(!matchingMailboxHistory(verified.mailbox.history)||!verified.studioConnection.sharedWritesConfirmed)throw Error('Verification failed');
  const result=await post(this.env,'private-gmail-ledger-v1','prepare-writer',{id,queueHash:verified.mailbox.queueHash,token});
  return {...result,verification:verified};
 }
 async cutoverStatus(){
  return {coach:await this.#cutover('single-private-writer-v1','status'),
   mailbox:await this.#cutover('private-gmail-ledger-v1','status')};
 }
 async pauseCutover(token){
  const coach=await this.#cutover('single-private-writer-v1','pause',token);
  try{
   const mailbox=await this.#cutover('private-gmail-ledger-v1','pause',token);
   return {pausedAt:Math.max(coach.pausedAt,mailbox.pausedAt)};
  }catch(error){
   await this.abortCutover(token);
   throw error;
  }
 }
 async abortCutover(token){
  const current=await this.cutoverStatus();
  if(current.coach.phase==='native'||current.mailbox.phase==='native')throw Error('The native ledger is already writable');
  if(current.mailbox.phase==='paused')await this.#cutover('private-gmail-ledger-v1','abort',token);
  if(current.coach.phase==='paused')await this.#cutover('single-private-writer-v1','abort',token);
  return this.cutoverStatus();
 }
 async enableNative(id,token){
  if(!validCheckpoint(id)||!/^[a-f0-9]{32}$/.test(token||''))throw Error('Invalid cutover');
  await this.#cutover('private-gmail-ledger-v1','enable',token,id);
  await this.#cutover('single-private-writer-v1','enable',token,id);
  return this.cutoverStatus();
 }
 async #cutover(instance,action,token,id){
  return post(this.env,instance,'cutover',{action,token,id});
 }
 async activate(id,previous){
  if(!validCheckpoint(id)||!(previous===null||validCheckpoint(previous)))throw Error('Invalid checkpoint');
  const candidate=await post(this.env,'operations-ledger-candidate-'+id,'check',{id});
  const recovery=await post(this.env,'operations-ledger-recovery-'+id,'check',{id});
  if(candidate.id!==id||JSON.stringify(candidate)!==JSON.stringify(recovery))throw Error('Restore difference');
  await post(this.env,'single-private-writer-v1','activate',{id,previous});
  return candidate;
 }
 async withdraw(previous){
  if(!validCheckpoint(previous))throw Error('Invalid checkpoint');
  return post(this.env,'single-private-writer-v1','activate',{id:null,previous});
 }
}
async function post(env,name,op,data){
 const binding=env.ATTENDANCE_COORDINATOR,stub=binding.get(binding.idFromName(name));
 const result=await stub.fetch('https://ledger-migration.internal/'+op,{method:'POST',body:JSON.stringify(data)});
 if(!result.ok)throw Error('Ledger operation failed ('+result.status+')');
 return result.json();
}

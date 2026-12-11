import {WorkerEntrypoint} from 'cloudflare:workers';
import {validCheckpoint} from '../ledger-checkpoint.mjs';
export {default,AttendanceCoordinator} from './production-worker.mjs';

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

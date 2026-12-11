import {createNativeFamilyOperations,nativeFamilyWorkflows} from './native-family-workflows.mjs';
import {createSharedLedgerQueue} from './shared-ledger-queue.mjs';
import {runDraftJob} from './draft-job.mjs';
import {studioDraftControl,studioDraftKey} from './studio-draft-check.mjs';
import {studioInquiryReplies} from './studio-inquiry-reply.mjs';
import {deferParentDetails,deferStudioInquiry,handleStudioLedger,replayStudioInquiries} from './studio-ledger.mjs';

// One writable binding supplies each workflow. The mailbox transport stays
// outside SQLite so an uncertain Gmail response can be recovered by draft key.
export function createSharedNativeLedger({db,today,actorFor,clock=Date.now,placementSince,readPublished,mailbox,schedule}){
 const options={clock,placementSince,readPublished};
 const workflows=nativeFamilyWorkflows(db,today,options);
 const coach=createNativeFamilyOperations(db,today,actorFor,options);
 const queue=createSharedLedgerQueue(db,{schedule}),records=workflows.correspondence;
 const replies=mailbox?.inquiries&&studioInquiryReplies({db:records,storage:queue,clock,...mailbox.inquiries});
 const parent=mailbox?.parentNotes&&{...mailbox.parentNotes,queue:entry=>deferParentDetails(queue,entry,clock())};
 const draftControl=operation=>studioDraftControl(queue,operation,clock(),mailbox?.connected);
 let draftRun;
 function drafts({queuedOnly=false}={}){
  if(draftRun)return draftRun;
  draftRun=(async()=>{
   const studio=await queue.get(studioDraftKey);
   if(queuedOnly&&studio?.pendingAt==null)return null;
   const result=await runDraftJob({db:records,storage:queue,mail:mailbox.drafts,now:clock(),bookingMailOnly:queuedOnly});
   if(studio?.pendingAt!=null)await queue.transaction(async tx=>{
    const current=await tx.get(studioDraftKey);
    if(current?.pendingAt===studio.pendingAt)await tx.put(studioDraftKey,{...current,pendingAt:null,completedAt:clock()});
   });
   return result;
  })().finally(()=>{draftRun=null;});
  return draftRun;
 }
 return {
  coach,queue,records,
  registration:workflows.registrationEvent,
  studio(request,env,verify){
   return handleStudioLedger(request,env,verify,()=>{throw Error('Native ledger required');},
    body=>deferStudioInquiry(queue,body,clock()),parent,mailbox?.drafts&&draftControl,replies&&replies.run,
    {run:workflows.studio,records,writes:true,correspondence:true});
  },
  drafts,
  async replayCorrespondence(){
   await replayStudioInquiries(queue,records,clock(),parent?.sentIds);
   await replies?.replay();
  }
 };
}

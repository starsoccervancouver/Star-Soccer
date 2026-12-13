import {localDay} from './draft-rules.mjs';

export const studioDraftKey='mail-drafts:studio-check:v1';
const quarter=15*60000;
const stamp=value=>Number.isFinite(value)?new Date(value).toISOString():null;

export function studioDraftStatus(state){
 return {status:state?.pendingAt!=null?'queued':state?.completedAt!=null?'checked':'ready',
  requestedAt:stamp(state?.requestedAt),completedAt:stamp(state?.completedAt)};
}

// Calls and alarms run on the same serialized mailbox coordinator. A retry shares its original queue entry.
export async function studioDraftControl(storage,operation,now,connected){
 const state=await storage.get(studioDraftKey)||{};
 if(!(connected?await connected():await storage.get('refresh'))||!await storage.get('filing:enabled')||!await storage.get('mail-drafts:baseline:v1')){
  return {...studioDraftStatus(state),status:'unavailable'};
 }
 if(operation==='draft-status')return studioDraftStatus(state);
 if(operation!=='draft-queue')throw Error('INVALID_REQUEST');
 if(state.pendingAt==null){
  if(Math.floor(state.requestedAt/quarter)===Math.floor(now/quarter))return studioDraftStatus(state);
  state.requestedAt=now;
  state.pendingAt=now;
  await storage.put(studioDraftKey,state);
 }
 const alarm=await storage.getAlarm();
 if(alarm==null||alarm>now+1000)await storage.setAlarm(now+1000);
 return studioDraftStatus(state);
}

export function draftRunDue({now,last,previous,studio,urgent,registrationPending,draftError,pollInterval}){
 const elapsed=now-last;
 const studioActive=studio?.requestedAt!=null&&now-studio.requestedAt<quarter+5*60000;
 const fallback=studioActive?quarter+5*60000:quarter;
 if(urgent||!previous?.sourcesChecked||previous.renewals!==localDay(now)||
   elapsed>=(previous.waitingRenewal?pollInterval:fallback))return 'all';
 if(registrationPending)return 'booking-mail';
 if(studio?.pendingAt==null)return null;
 if(draftError)return 'all';
 // A deposit may already have completed this sweep just before a Studio tick.
 return last&&elapsed<90000?'current':'booking-mail';
}

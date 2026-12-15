import {claimPaymentIds} from './payment-claim.mjs';

// Technical timing stays with the existing native event. Never add synthetic
// columns to a club's imported schema or infer a time from a calendar day.
export function instant(value){
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)||!Number.isFinite(Date.parse(value)))return;
 return new Date(value).toISOString();
}
export function gmailInstant(value){
 if(!/^\d{10,15}$/.test(String(value)))return;
 return new Date(Number(value)).toISOString();
}

export function activityForWrite({kind,patch,before,activity,mailEvent,time}){
 const result={};
 if(!before && ['Email Intake','Website Registrations','Payments'].includes(kind))result.recognizedAt=time;
 if(kind==='Email Intake' && mailEvent?.id && patch['Message ID']===mailEvent.id)result.arrivalAt=instant(mailEvent.received);
 if(['Email Draft Log','Email Intake'].includes(kind) && patch['Gmail draft ID'] && !before?.['Gmail draft ID']){
  result.firstDraftAt=instant(activity?.firstDraftAt);
  result.draftObservedAt=instant(activity?.draftObservedAt);
 }
 const sent=kind==='Email Draft Log'?patch['Sent Gmail ID']:kind==='Website Registrations'?patch['Confirmation Gmail ID']:
  kind==='Email Intake'&&patch['Reply workflow']==='Sent - confirmed'?activity?.sentId:null;
 if(sent){
  result.sentId=sent;
  result.sentAt=instant(sent===mailEvent?.id?mailEvent.received:activity?.sentAt);
  result.sentObservedAt=time;
 }
 return Object.values(result).some(Boolean)?result:undefined;
}

function add(index,key,value){
 if(!key)return;
 if(!index.has(key))index.set(key,[]);
 index.get(key).push(value);
}

// Called during the existing revision-cached native projection. Index only
// correspondence edges. Opening one timeline needs no additional table scan.
export function timelineIndex(){
 const times=new Map(),messages=new Map(),logs=new Map(),registrations=new Map(),allocations=new Map(),sources=new Map(),claims=new Map();
 return {times,messages,logs,registrations,allocations,sources,claims,
  event(id,time,fields,activity){
   const existing=times.get(id)||{};
   if(fields['Booking status']==='Accepted')existing.acceptedAt=instant(time);
   if(fields.Verification==='Verified')existing.verifiedAt=instant(time);
   if(activity){
    for(const key of ['recognizedAt','arrivalAt','firstDraftAt','draftObservedAt']){
     if(activity[key]&&!existing[key])existing[key]=instant(activity[key]);
    }
    if(activity.sentId && existing.sentId!==activity.sentId){
     existing.sentId=activity.sentId;
     existing.sentAt=instant(activity.sentAt);
     existing.sentObservedAt=instant(activity.sentObservedAt);
    }
   }
   if(!times.has(id)&&Object.keys(existing).length)times.set(id,existing);
  },
  row(row,fields){
   if(row.kind==='Email Intake')add(messages,String(fields['Message ID']||'').toLowerCase(),row.source_id);
   if(row.kind==='Payments')for(const id of claimPaymentIds(fields))add(claims,id,row.source_id);
   if(row.kind==='Email Draft Log')add(logs,fields['Email key'],row.source_id);
   if(row.kind==='Bookings'||row.kind==='Payments')sources.set(row.id,row.source_id);
  },
  link(row){
   if(row.kind==='Website Registrations'&&row.field==='Booking')add(registrations,row.target,row.source_id);
   if(row.kind==='Payment Allocations'&&row.field==='Payment')add(allocations,row.target,row.source_id);
  }
 };
}

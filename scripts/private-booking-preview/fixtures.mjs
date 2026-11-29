import {randomUUID} from 'node:crypto';
import {classifyMessage} from '../../private-attendance/gmail-message.mjs';
import {syncLedgerEvent} from '../../private-attendance/gmail-ledger.mjs';
import {confirmationTitle} from '../../private-attendance/private-booking.mjs';

export const parent='fixture-parent@example.invalid', coach='romeo@starsoccer.ca';
const id=()=>randomUUID().replaceAll('-','').slice(0,16);
export function ledger(){
  const tables={intake:[],bookings:[],families:[]};
  return {tables,async list(name,fields,filter){
    if(name==='families')return [];
    const terms=[...filter.matchAll(/\{([^}]+)\}='([^']+)'/g)].map(m=>[m[1],m[2]]);
    return tables[name].filter(r=>terms.some(([k,v])=>r.fields[k]===v));
  },async save(name,values,options){
    const table=tables[name];
    let row=table.find(r=>options.id?r.id===options.id:r.fields[options.key]===values[options.key]);
    if(!row){row={id:'rec'+id().slice(0,14),fields:{}};table.push(row);}
    Object.assign(row.fields,Object.fromEntries(Object.entries(values).filter(([,v])=>v!=null)));
    return row;
  }};
}
export function mail(fields,subject,from,to,sent=false,received=Date.now()){
  const body=typeof fields==='string'?fields:Object.entries(fields).map(([k,v])=>k+':\n'+v).join('\n');
  return {id:id(),threadId:id(),internalDate:String(received),labelIds:sent?['SENT']:['INBOX'],payload:{
    headers:[{name:'From',value:from},{name:'To',value:to},{name:'Subject',value:subject},
      {name:'Authentication-Results',value:'mx.google.com; dmarc=pass header.from='+from.split('@')[1]}],
    mimeType:'text/plain',body:{data:Buffer.from(body).toString('base64url')}}};
}
export const classify=m=>classifyMessage(m,{},'starsoccervancouver@gmail.com',coach);
export const formMail=(fields,received)=>mail({...fields,email:parent},'Star Soccer private coaching inquiry','noreply@formspree.io',coach,false,received);
export const confirmation=(ref,to=parent,received)=>mail('Sample coach and family agreed the time and field.',confirmationTitle(ref),coach,to,true,received);
export async function deliver(db,m){
  const e=classify(m);
  if(!e)throw Error('The sample message could not be classified.');
  await syncLedgerEvent(db,e);
  return e;
}

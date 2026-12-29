import {coachReply} from './coach-reply.mjs';
import {backupOwnerAlert} from './backup-watch.mjs';
import {randomBytes,createHash,createCipheriv,createDecipheriv} from 'node:crypto';
import {Buffer} from 'node:buffer';
import {createFollowupJob} from './registration-followup-job.mjs';
import {reviewWorkspace,recordDecision,reviewPrefix,rememberTestLinks,attachReceiptNotice} from './owner-review-tools.mjs';
import {ownerWorkflows,fields as reportFields} from './owner-workflows.mjs';
import {syncSessionCalendar,readSessionCalendarLinks} from './session-calendar.mjs';
import {auditFinancialWrites} from './financial-journal.mjs';
import {runDraftJob,observeDraftSend,senderIssue} from './draft-job.mjs';
import {draftRunDue,studioDraftControl,studioDraftKey,studioDraftStatus} from './studio-draft-check.mjs';
import {draftMailbox} from './draft-mailbox.mjs';
import {draftParentReportEmail,findParentReportEmail} from './parent-report-email.mjs';
import {outcomeFiling} from './gmail-outcome-labels.mjs';
import {reportCompletions} from './report-completions.mjs';
import {coachInquiryPage,attentionPage,filterReportItems,matchAnalysisSource,attachCompletedInquiryNotes} from './attention-inbox.mjs';
import {classifyMessage,depositLabel,messageText,normalize} from './gmail-message.mjs';
import {acceptedInquiry} from './inquiry-acceptance.mjs';
import {airtableClient,syncLedgerEvent} from './gmail-ledger.mjs';
import {campRetryTarget,searchAutomationHistory} from './automation-history.mjs';
import {campVersions} from './camp-placement.mjs';
import {createAirtableTransport} from './airtable-transport.mjs';
import {publishedReader} from './weekly-publication.mjs';
import {STAR_SOCCER_OWNER} from './deployment-config.mjs';
import {replayStudioInquiries} from './studio-ledger.mjs';
import {parentEmailSource} from './studio-parent-notes.mjs';
import {studioInquiryReplies,observeInquiryReplySent} from './studio-inquiry-reply.mjs';

const scope='https://www.googleapis.com/auth/gmail.readonly';
const calendarScope='https://www.googleapis.com/auth/calendar.events.readonly';
const calendarWriteScope='https://www.googleapis.com/auth/calendar.events.owned';
const labelScope='https://www.googleapis.com/auth/gmail.modify';
const root='https://gmail.googleapis.com/gmail/v1/users/me/';
const pendingConfirmationKey='mail-drafts:confirmation-pending';
// Romeo approved a labelled issue date for newly recorded native transfers.
// Older receipts (including sent placeholders) retain their prior holds.
const receiptPolicySince='2026-12-29T05:17:41Z';
const pollInterval=120000, retryDelay=300000, googleToken='https://oauth2.googleapis.com/token';
const random=()=>randomBytes(32).toString('base64url');
const hash=s=>createHash('sha256').update(s).digest('base64url');
const redirect='https://starsoccer.ca/coachdesk/api/auth/google/callback';
export const gmailHost='gmail-sync.internal';
function seal(value, secret) {
  const iv=randomBytes(12),key=createHash('sha256').update('gmail-offline-v1:'+secret).digest();
  const cipher=createCipheriv('aes-256-gcm',key,iv);
  const data=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);
  return [iv,cipher.getAuthTag(),data].map(v=>v.toString('base64url')).join('.');
}
function open(value,secret) {
  const [iv,tag,data]=value.split('.').map(v=>Buffer.from(v,'base64url'));
  const key=createHash('sha256').update('gmail-offline-v1:'+secret).digest();
  const cipher=createDecipheriv('aes-256-gcm',key,iv);cipher.setAuthTag(tag);
  return Buffer.concat([cipher.update(data),cipher.final()]).toString('utf8');
}
export function writeScannedLedgerEvent(db,event,options,nativeRegistration){
  if(nativeRegistration&&event?.type==='registration'&&event.form&&event.sender==='noreply@formspree.io')
    return nativeRegistration(event);
  return syncLedgerEvent(db,event,options);
}
export function createCloudMail(storage,env,{fetchFn=fetch,clock=Date.now,nativeRegistration,nativeLedger,nativeEvent,nativeLink,onCampPlaced}={}) {
  const config=JSON.parse(env.AIRTABLE_CONFIG);
  const native=env.LEDGER_DATA_PROVIDER==='native';
  if(native&&(!config.baseId||nativeLedger?.baseId!==config.baseId||!nativeEvent||!nativeLedger.nativeCampPlacement))
    throw Error('WRONG_LEDGER');
  const readPublished=publishedReader(fetchFn,clock);
  const ledger=nativeLedger||airtableClient(config,env.AIRTABLE_TOKEN,createAirtableTransport({fetchFn}));
  function followupLinks(report){
    if(!nativeLink||!report?.items?.length)return report;
    // A scheduled mailbox check can predate an allocation or cancellation.
    // Consult only its exact bookings in the current club projection.
    const current=nativeLedger?.reportProjection?.();
    const items=[];
    for(const item of report.items){
      const bookingId=item.bookingId||/^new-player-followup:(rec[A-Za-z0-9]{14})$/.exec(item.key)?.[1];
      if(current){
        const booking=current.records.get('Bookings').get(bookingId);
        if(!booking||['Cancelled','Completed','Declined'].includes(booking['Booking status'])||booking['Verified applied CAD']>0)continue;
      }
      const bookingUrl=nativeLink(item.bookingUrl);
      items.push({...item,bookingId,bookingUrl:bookingUrl?.includes('#view=ledger&record=')?bookingUrl:undefined});
    }
    return {...report,items};
  }
  const campPlacementSince=native||config.exclusiveWriter===true&&config.tables.sessions&&config.tables.attendance
    ? env.CAMP_AUTO_PLACE_SINCE?.trim() : undefined;
  const draftStart=Date.parse('2026-11-22T07:30:00Z');
  const placementOptions=confirmedDraftFlow=>({campPlacementSince,confirmedDraftFlow,readPublished,now:new Date(clock()),
    onCampPlaced,queueConfirmation:async()=>{
      await storage.put(pendingConfirmationKey,true);
      const alarm=await storage.getAlarm?.();
      if(storage.setAlarm&&(alarm==null||alarm>clock()+3000))await storage.setAlarm(clock()+3000);
    }});
  async function token(grant){
    const res=await fetchFn(googleToken,{method:'POST',redirect:'manual',headers:{'Content-Type':'application/x-www-form-urlencoded'},signal:AbortSignal.timeout(15000),body:new URLSearchParams({...grant,client_id:env.GOOGLE_CLIENT_ID,client_secret:env.GOOGLE_CLIENT_SECRET}).toString()});
    const data=await res.json().catch(()=>({}));
    if(!res.ok||!data.access_token)throw Error(data.error==='invalid_grant'?'GOOGLE_RECONNECT':'GOOGLE_TOKEN_FAILED');
    return data;
  }
  async function gmail(access,path,params=[]) {
    const url=new URL(path,root); for(const [key,value] of params)url.searchParams.append(key,value);
    const r=await fetchFn(url,{redirect:'manual',signal:AbortSignal.timeout(15000),headers:{Authorization:'Bearer '+access}});
    if(!r.ok){
      if(r.status===403){const data=await r.json().catch(()=>({}));if((data.error?.details||[]).some(d=>d.reason==='SERVICE_DISABLED')||data.error?.errors?.some(d=>d.reason==='accessNotConfigured'))throw Error('GMAIL_API_DISABLED');}
      throw Error('GMAIL_'+r.status);
    }
    return r.json();
  }
  async function bootstrap(access,prior,allowedAddress,checkRename=false) {
    const profile=await gmail(access,'profile');
    const address=profile.emailAddress?.toLowerCase();
    if(!address||![STAR_SOCCER_OWNER,allowedAddress].includes(address)||!profile.historyId)throw Error('WRONG_MAILBOX');
    if(checkRename&&address!==STAR_SOCCER_OWNER){
      // A Workspace rename can preserve this owner's Google identity. Confirm
      // that the account still holds an actual registration from this ledger.
      const rows=await ledger.list('registrations',['Source Gmail ID']);
      const ids=[...new Set(rows.map(row=>row.fields['Source Gmail ID']).filter(id=>/^[a-f0-9]{12,32}$/i.test(id)))].slice(-5);
      let found=false;
      for(const id of ids){
        try{if((await gmail(access,'messages/'+id,[['format','minimal']])).id===id){found=true;break;}}
        catch(error){if(error.message!=='GMAIL_404')throw error;}
      }
      if(!found)throw Error('WRONG_MAILBOX');
    }
    return {phase:'recent',start:prior?.lastScan||prior?.start||clock()-86400000,history:profile.historyId};
  }
  async function readLabels(access){
    const data=await gmail(access,'labels');
    return Object.fromEntries(data.labels.map(l=>[l.name,l.id]));
  }
  async function ensureLabels(access){
    const labels=await readLabels(access);
    if(!labels[depositLabel])throw Error('PAYMENT_LABELS_MISSING');
    return labels;
  }
  async function enqueue(ids,scan){
    await storage.transaction(async tx=>{
      for(const id of new Set(ids))if(/^[a-zA-Z0-9_-]{1,100}$/.test(id))await tx.put('q:'+id,true);
      await tx.put('scan',scan);
    });
  }
  async function scanPage(access,scan,labels){
    const params=[['maxResults','50']];if(scan.page)params.push(['pageToken',scan.page]);
    if(scan.phase!=='history'){
      if(scan.phase==='recent'){
        const confirmed=followupEnabled||campPlacementSince?'subject:confirmed':'subject:"private lesson confirmed"';
        const incoming='{-in:sent (in:sent '+confirmed+') (in:sent subject:"Private Coaching Availability")}';
        params.push(['q','after:'+Math.floor((scan.start-300000)/1000)+' '+incoming+' -in:drafts -in:spam -in:trash']);
      }
      else params.push(['labelIds',labels[depositLabel]]);
      const data=await gmail(access,'messages',params);
      const next={...scan,page:data.nextPageToken||''};
      if(!data.nextPageToken)next.phase=scan.phase==='recent'?'deposits':'history';
      await enqueue((data.messages||[]).map(m=>m.id),next);return;
    }
    let data;
    try{data=await gmail(access,'history',[...params,['startHistoryId',scan.history],['historyTypes','messageAdded'],['historyTypes','labelAdded']]);}
    catch(err){if(err.message!=='GMAIL_404')throw err;await storage.put('scan',await bootstrap(access,scan,await storage.get('ownerAddress')));return;}
    const relevant=new Set([depositLabel,'Payments - Incoming','Leads','Registrations'].map(k=>labels[k]).filter(Boolean));
    const ids=[];
    for(const change of data.history||[]){
      for(const added of change.messagesAdded||[])ids.push(added.message.id);
      for(const add of change.labelsAdded||[])if(add.labelIds.some(id=>relevant.has(id)))ids.push(add.message.id);
    }
    if(!data.historyId)throw Error('GMAIL_HISTORY_INCOMPLETE');
    await enqueue(ids,data.nextPageToken?{...scan,page:data.nextPageToken}:{phase:'history',history:data.historyId,lastScan:clock()});
  }
  const followupEnabled=env.FOLLOWUP_24H_ENABLED==='true';
  const replyWorker=(access,labels,owner)=>{
    const read=(path,params)=>gmail(access,path,params);
    const mail=draftMailbox({read,fetchFn,access,owner});
    return studioInquiryReplies({storage,db:ledger,read,create:mail.createInquiryReply,labels,owner,clock,
      verifiedSender:native?mail.verifiedSender:undefined,ensureIntake:native?event=>nativeEvent(event,{}):undefined});
  };
  async function checkFollowups(access,force=false){
    return createFollowupJob({storage,ledger,read:(path,params)=>gmail(access,path,params),config,clock}).step({force});
  }
  async function cycle(){
    const encrypted=await storage.get('refresh');if(!encrypted)return;
    // Schedule before external calls so a Worker interruption cannot stop the loop.
    await storage.setAlarm(clock()+pollInterval);
    try{
      const credentials=await token({grant_type:'refresh_token',refresh_token:open(encrypted,env.COOKIE_KEY)});
      if(credentials.refresh_token)await storage.put('refresh',seal(credentials.refresh_token,env.COOKIE_KEY));
      const access=credentials.access_token,labels=await ensureLabels(access);
      if(await storage.get('calendar:write')&&clock()-(await storage.get('club-calendar:last')||0)>=300000){
        try{await syncSessionCalendar({ledger,storage,access,fetchFn,now:clock()});await storage.put('club-calendar:last',clock());}
        catch{await storage.put('club-calendar:issues',[{reason:'Calendar sync could not complete. Check the Calendar connection.'}]);}
      }
      const filing=await storage.get('filing:enabled')?outcomeFiling({storage,ledger,labels,clock,owners:[STAR_SOCCER_OWNER,await storage.get('ownerAddress')],read:(path,params)=>gmail(access,path,params),modify:async(id,addLabelIds)=>{
       const r=await fetchFn(new URL('messages/'+id+'/modify',root),{method:'POST',redirect:'manual',signal:AbortSignal.timeout(15000),headers:{Authorization:'Bearer '+access,'Content-Type':'application/json'},body:JSON.stringify({addLabelIds})});
       if(!r.ok)throw Error('GMAIL_'+r.status);
      }}):null;
      const owner=await storage.get('ownerAddress')||STAR_SOCCER_OWNER;
      let acceptanceSince=await storage.get('inquiry-acceptance:since');
      if(env.INQUIRY_ACCEPTANCE_ENABLED==='true'){
        if(acceptanceSince==null){acceptanceSince=clock();await storage.put('inquiry-acceptance:since',acceptanceSince);}
      }else if(env.INQUIRY_ACCEPTANCE_ENABLED==='false'&&acceptanceSince!=null){await storage.delete('inquiry-acceptance:since');acceptanceSince=null;}
      const mail=draftMailbox({read:(path,params)=>gmail(access,path,params),fetchFn,access,owner});
      const previousSend=await storage.get('mail-drafts:recent-send');
      // Revisit deposited notices received since receipt drafting was activated.
      // Use the normal queue so retries retain the original Interac and Gmail keys.
      const repairKey='mail-drafts:interac-name-replay:v1';
      const repair=await storage.get(repairKey);
      if(filing && repair!=='done'){
        const activated=(await storage.get('mail-drafts:report'))?.activated;
        if(Number.isFinite(Date.parse(activated))){
          const params=[['labelIds',labels[depositLabel]],['q','from:notify@payments.interac.ca after:'+Math.floor(Date.parse(activated)/1000)+' -in:trash -in:spam'],['maxResults','50']];
          if(repair)params.push(['pageToken',repair]);
          const page=await gmail(access,'messages',params);
          await storage.transaction(async tx=>{
            for(const m of page.messages||[])await tx.put('q:'+m.id,true);
            await tx.put(repairKey,page.nextPageToken||'done');
          });
        }
      }
      let processedDeposit=false;
      let pending=await storage.list({prefix:'q:',limit:1});
      if(!pending.size){
        const scan=await storage.get('scan')||await bootstrap(access,null,await storage.get('ownerAddress'));
        await scanPage(access,scan,labels);
        pending=await storage.list({prefix:'q:',limit:1});
      }
      for(const key of pending.keys()){
        const id=key.slice(2),previous=await storage.get('retry:'+id);
        if(previous?.after>clock()){await storage.delete(key);continue;}
        try{
        let message;
        try{message=await gmail(access,'messages/'+key.slice(2),[['format','full']]);}
        catch(err){if(err.message!=='GMAIL_404')throw err;}
        if(message){
          if(filing?.isReceipt(message))await storage.put('filing:receipt:'+message.id,message.id);
            if(filing&&message.labelIds?.includes('SENT'))await observeInquiryReplySent({message,storage,db:ledger});
            if(filing&&await observeDraftSend({message,db:ledger,storage,mail,owner})){
              await storage.put('mail-drafts:recent-send',message.id);
            }
            const mailbox=campPlacementSince||followupEnabled?(await storage.get('ownerAddress')||STAR_SOCCER_OWNER):undefined;
            let event=classifyMessage(message,labels,STAR_SOCCER_OWNER,mailbox,followupEnabled||!!campPlacementSince);
            if(acceptanceSince!=null&&(!event||event.type==='inquiry'||event.type==='registration'&&!event.form)&&message.payload?.headers?.some(h=>h.name.toLowerCase()==='in-reply-to')){
              event=await acceptedInquiry(message,{activatedAt:acceptanceSince,owners:[STAR_SOCCER_OWNER,owner],
                readThread:id=>gmail(access,'threads/'+id,[['format','full']])})||event;
            }
            const confirmedDraftFlow=!!filing&&Date.parse(event?.received)>=draftStart;
            const writer=event?auditFinancialWrites(ledger,storage,{source:'gmail:'+message.id,actor:'Star Soccer Gmail intake',reason:event.type,clock}):ledger;
            const options={...placementOptions(confirmedDraftFlow),trackConfirmation:followupEnabled||confirmedDraftFlow,
              readPrivateForm:async id=>{
                try{return classifyMessage(await gmail(access,'messages/'+id,[['format','full']]),labels,STAR_SOCCER_OWNER,mailbox);}
                catch(error){if(error.message==='GMAIL_404')return null;throw error;}
              }};
            if(nativeEvent){
              const result=await nativeEvent(event,options);
              if(result?.retryable&&(previous?.attempts||0)<3)throw Error('PLACEMENT_READ_RETRY');
              if(event?.type==='payment'&&event.verified){
                // Persist the wake-up before acknowledging the Gmail queue entry.
                await storage.put(pendingConfirmationKey,true);
                await onCampPlaced?.();
              }
            }
            else await writeScannedLedgerEvent(writer,event,options,nativeRegistration);
            processedDeposit=event?.type==='payment'&&event.verified;
        }
        }catch(err){
          const attempts=(previous?.attempts||0)+1,at=clock();
          const error=/^(?:(?:AIRTABLE|GMAIL)_\d{3}|PLACEMENT_READ_RETRY)$/.test(err.message)?err.message:'MESSAGE_RETRY';
          await storage.transaction(async tx=>{
            await tx.put('retry:'+id,{attempts,firstFailure:previous?.firstFailure||at,lastFailure:at,error,
              after:at+Math.min(86400000,retryDelay*2**Math.min(attempts-1,9))});
            await tx.delete(key);
          });
          continue;
        }
        await storage.transaction(async tx=>{
          if(previous)await tx.put('recovered:'+id,{attempts:(previous.attempts||0)+1,firstFailure:previous.firstFailure||null,completed:clock()});
          await tx.delete(key);if(previous)await tx.delete('retry:'+id);
        });
      }
      const state=await storage.get('scan');
      const retries=await storage.list({prefix:'retry:'});
      for(const [key,retry] of retries)if(retry.after<=clock())await storage.put('q:'+key.slice(6),true);
      await storage.put('report',{lastCheck:new Date(clock()).toISOString(),error:retries.size?retries.values().next().value.error:null,pendingRetries:retries.size});
      const follow=followupEnabled?await checkFollowups(access).catch(()=>({state:'unavailable'})):null;
      const filingPending=filing?await filing.step():false;
      const previousDraftCheck=await storage.get('mail-drafts:report');
      const studio=await storage.get(studioDraftKey),last=await storage.get('mail-drafts:last')||0;
      const registrationPending=await storage.get(pendingConfirmationKey);
      const draftError=await storage.get('confirmation:error');
      const run=filing&&draftRunDue({now:clock(),last,previous:previousDraftCheck,studio,
        urgent:processedDeposit||previousSend,registrationPending,draftError,pollInterval});
      if(run){
        try{
          let completedAt=last;
          if(run!=='current'){
            const partial=run==='booking-mail'&&!draftError;
            const report=await runDraftJob({db:ledger,storage,mail,now:clock(),bookingMailOnly:partial,
              receiptIssueFrom:native?(env.RECEIPT_ISSUE_DATE_FROM??(config.baseId==='appnaG94HQpEaRios'?receiptPolicySince:undefined)):undefined,nativeLink});
            // One cached read per scheduled check, even when all candidates
            // have since been handled manually. Never report an alias as
            // healthy merely because the scanner completed.
            if(native){
              try{await mail.verifiedSender();report.senderIssue=null;}
              catch(error){report.senderIssue=senderIssue(error.message);}
            }
            await storage.put('mail-drafts:report',partial?{...previousDraftCheck,...report}:report);
            if(previousSend&&await storage.get('mail-drafts:recent-send')===previousSend)await storage.delete('mail-drafts:recent-send');
            completedAt=clock();
            await storage.put('mail-drafts:last',completedAt);
            await storage.put('confirmation:last',completedAt);
            await storage.delete('confirmation:error');
            if(registrationPending)await storage.delete(pendingConfirmationKey);
          }
          if(studio?.pendingAt!=null)await storage.put(studioDraftKey,{...studio,pendingAt:null,completedAt});
        }catch(error){
          await storage.put('confirmation:error','Check the three email draft rules and Email Draft Log. '+(/^(GMAIL|AIRTABLE)_[A-Z0-9_]+$/.test(error.message)?error.message:''));
        }
      }
      if(filingPending||pending.size||state?.phase!=='history'||state.page||follow?.state==='checking')await storage.setAlarm(clock()+3000);
      if(env.STUDIO_LEDGER_NOTES==='true'&&config.baseId==='appnaG94HQpEaRios')await replayStudioInquiries(storage,ledger,clock(),id=>sentIds(access,id)).catch(()=>{});
      if(filing&&config.baseId==='appnaG94HQpEaRios'&&env.LIVE_EMAIL_SENDS==='false')
        await replyWorker(access,labels,owner).replay();
    }catch(err){
      const allowed=/^(AIRTABLE_\d{3}|GMAIL_\d{3}|GMAIL_API_DISABLED|PAYMENT_LABELS_MISSING|GOOGLE_RECONNECT|GOOGLE_TOKEN_FAILED)$/;
      const report=await storage.get('report')||{};
      await storage.setAlarm(clock()+retryDelay);
      await storage.put('report',{...report,error:allowed.test(err.message)?err.message:'SYNC_RETRY'});
    }
  }
  // Fetches on this mailbox coordinator are serialized. Reuse successful reads across
  // categories/pages within the same 30-second lifetime as the report itself.
  let reportWindow;
  async function reportContext() {
    const encrypted=await storage.get('refresh');
    if(!encrypted){reportWindow=null;throw Error('GOOGLE_RECONNECT');}
    if(reportWindow?.encrypted===encrypted && reportWindow.until>clock()){
      // A Books save can arrive between two reads in the same Gmail window.
      // Invalidate the rendered rows without renewing the OAuth grant.
      const revision=ledger.projectionVersion?.();
      if(revision!==reportWindow.revision){
        reportWindow.pages.clear();
        reportWindow.tables.clear();
        reportWindow.revision=revision;
      }
      return reportWindow;
    }
    const grant=await token({grant_type:'refresh_token',refresh_token:open(encrypted,env.COOKIE_KEY)});
    const ttl=Math.min(30000,(grant.expires_in??3600)*1000);
    const tables=new Map();
    const reportLedger={reportProjection:ledger.reportProjection,async list(name,fields,filter){
      // Reconcile each new payments page against the current receipt ledger.
      if(filter||name!=='intake'&&name!=='registrations')return ledger.list(name,fields,filter);
      const key=JSON.stringify([name,fields]);
      if(tables.has(key))return tables.get(key).rows;
      for(const entry of tables.values()){
        if(entry.name===name&&fields.every(field=>entry.fields.includes(field))){
          return entry.rows.map(row=>({...row,fields:Object.fromEntries(fields.filter(f=>Object.hasOwn(row.fields,f)).map(f=>[f,row.fields[f]]))}));
        }
      }
      const rows=await ledger.list(name,fields);
      tables.set(key,{name,fields,rows});
      return rows;
    }};
    reportWindow={encrypted,access:grant.access_token,until:clock()+ttl,ledger:reportLedger,pages:new Map(),
      tables,revision:ledger.projectionVersion?.()};
    return reportWindow;
  }
  const completions=reportCompletions(storage,env.COOKIE_KEY);
  async function handle(op,payload){
    if(op==='retry-camp-placement'){
      const {messageId,reference}=payload;
      if(!native||!campRetryTarget(messageId,reference)||!Number.isFinite(Date.parse(campPlacementSince)))return {status:'review'};
      const {access}=await reportContext();
      const message=await gmail(access,'messages/'+messageId,[['format','full']]);
      const event=classifyMessage(message,{},STAR_SOCCER_OWNER,await storage.get('ownerAddress'),true);
      if(event?.id!==messageId||event.type!=='registration'||!event.form||event.sender!=='noreply@formspree.io'||
         event.reference!==reference||!campVersions.includes(event.version)||
         !(Date.parse(event.received)>=Date.parse(campPlacementSince)))return {status:'review'};
      const drafts=!!await storage.get('filing:enabled')&&Date.parse(event.received)>=draftStart;
      // Do not rely on the history card from a previous page load. The same
      // booking may now be declined, claimed, sent, or owned by another source.
      const history=await searchAutomationHistory(ledger,messageId,'Ledger',{projection:ledger.reportProjection()});
      if(!history.results.some(({retryCampPlacement:r})=>r?.messageId===messageId&&r.reference===reference))
        return {status:'review'};
      const result=await nativeEvent(event,placementOptions(drafts));
      return {status:result?.status||'review'};
    }
    if(op==='parent-report-email-draft'||op==='parent-report-email-draft-status'){
      if(config.baseId!=='appnaG94HQpEaRios')throw Error('REPORT_MAIL_UNAVAILABLE');
      const owner=await storage.get('ownerAddress');
      const getMail=async()=>{
        if(!owner)throw Error('REPORT_MAIL_UNAVAILABLE');
        const {access}=await reportContext();
        return draftMailbox({read:(path,params)=>gmail(access,path,params),fetchFn,access,owner});
      };
      if(op==='parent-report-email-draft-status')return findParentReportEmail({storage,getMail,payload,owner});
      return draftParentReportEmail({storage,mail:await getMail(),payload,owner});
    }
    if(op==='weekly-rsvp-draft'){
      if(config.baseId!=='appnaG94HQpEaRios'||!await storage.get('filing:enabled'))throw Error('GMAIL_DRAFT_UNAVAILABLE');
      const c=payload;
      if(!/^SS-RSVP-[A-F0-9]{20}$/.test(c.key)||!Object.values(config.verifiedContacts||{}).some(v=>v.evidence&&v.email===c.to))throw Error('CONTACT_NOT_VERIFIED');
      const {access}=await reportContext();
      const mail=draftMailbox({read:(path,params)=>gmail(access,path,params),fetchFn,access,owner:await storage.get('ownerAddress')});
      const stateKey='weekly-rsvp:'+c.key;
      const state=await storage.get(stateKey);
      if(state?.id)return state;
      const recovered=await mail.findManagedDraft(c.key,c.to);
      if(recovered)return {id:recovered.id};
      if(state||await mail.prior(c))throw Error('RSVP_REVIEW');
      await storage.put(stateKey,{creating:true});
      const draft=await mail.create(c);
      if(!draft?.id)throw Error('RSVP_REVIEW');
      await storage.put(stateKey,{id:draft.id});
      return {id:draft.id};
    }
    if(op==='owner-review-decision'&&payload.input?.kind==='receipt-evidence'){
      if(!nativeLedger||!/^rec[A-Za-z0-9]{14}$/.test(payload.input.receiptId)||!(/^[a-f0-9]{16}$/i.test(payload.input.id)))
        throw Error('Invalid receipt evidence request');
      const context=await reportContext(),id=payload.input.id.toLowerCase();
      const message=await gmail(context.access,'messages/'+id,[['format','full']]);
      if(message.id!==id)throw Error('The original Gmail message was not verified');
      const event=classifyMessage(message,await readLabels(context.access),STAR_SOCCER_OWNER,await storage.get('ownerAddress'));
      return attachReceiptNotice(ledger,payload.input.receiptId,event);
    }
    if(op==='owner-workflows'||op==='owner-review-decision'){
      if(config.baseId!=='appnaG94HQpEaRios')throw Error('WRONG_LEDGER');
      const data={};for(const [name,columns] of Object.entries(reportFields))data[name]=await ledger.list(name,columns);
      const from=clock()-86400000,until=from+9*86400000;
      let notices=null,calendar=null,calendarReason='Calendar permission is missing. Reconnect in Settings.';
      const encrypted=await storage.get('refresh');
      if(encrypted){
       try{
        const {access_token:access}=await token({grant_type:'refresh_token',refresh_token:open(encrypted,env.COOKIE_KEY)});
        const labels=await readLabels(access),label=labels[depositLabel];if(!label)throw Error('PAYMENT_LABELS_MISSING');
        let page,ids=[];do{const q=[['labelIds',label],['q','from:notify@payments.interac.ca'],['maxResults','500']];if(page)q.push(['pageToken',page]);const batch=await gmail(access,'messages',q);ids.push(...(batch.messages||[]).map(m=>m.id));page=batch.nextPageToken;}while(page);notices=ids;
        if(await storage.get('calendar:enabled')){
          const events=[];let cursor;do{const url=new URL('https://www.googleapis.com/calendar/v3/calendars/primary/events');url.search=new URLSearchParams({timeMin:new Date(from).toISOString(),timeMax:new Date(until).toISOString(),singleEvents:'true',maxResults:'250',fields:'nextPageToken,items(id,recurringEventId,iCalUID,status,start,end,location,summary)',...(cursor?{pageToken:cursor}:{})});
          const res=await fetchFn(url,{headers:{Authorization:'Bearer '+access},signal:AbortSignal.timeout(12000)});if(!res.ok){const info=await res.json().catch(()=>({}));calendarReason=info.error?.details?.some(x=>x.reason==='SERVICE_DISABLED')||info.error?.errors?.some(x=>x.reason==='accessNotConfigured')?'Enable the Google Calendar API in the Coach Desk cloud project.':'Check Calendar permissions (Google HTTP '+res.status+').';throw Error('CALENDAR_UNAVAILABLE');}const batch=await res.json();events.push(...(batch.items||[]));cursor=batch.nextPageToken;}while(cursor);calendar=events;
        }
       }catch{/* Surface unavailable reads in the report. */}
      }
      const drafts=await storage.list({prefix:'confirmation:booking:'});
      const state=await storage.list({prefix:reviewPrefix});
      const {clean,controls,hidden}=reviewWorkspace(data,notices,state);
      if(op==='owner-review-decision'){
       const saved=await recordDecision(storage,payload.input,controls,payload.actor);
       reportWindow=null;
       return saved;
      }
      await rememberTestLinks(storage,controls.tests,state);
      const desk=payload.desk?{...payload.desk,sessions:payload.desk.sessions.filter(s=>!hidden.sessions.has(s.sessionId)).map(s=>({...s,players:s.players.filter(p=>!hidden.attendance.has(p.attendanceId))}))}:null;
      const result=ownerWorkflows(clean,{reviewControls:controls,published:await readPublished().catch(()=>null),now:clock(),notices,desk,calendar,calendarReason,draftStates:[...drafts.values()],draftError:await storage.get('confirmation:error')});
      try{
        const response=await fetchFn('https://api.github.com/repos/starsoccervancouver/Star-Soccer/actions/workflows/deploy-pages.yml/runs?branch=main&status=success&per_page=1',{headers:{'User-Agent':'Star-Soccer-Coach-Desk','Accept':'application/vnd.github+json'},signal:AbortSignal.timeout(4000),cf:{cacheTtl:120}});
        const run=response.ok&&(await response.json()).workflow_runs?.[0];
        if(run?.conclusion==='success'&&Number.isSafeInteger(run.id)&&/^[0-9a-f]{40}$/.test(run.head_sha)&&Number.isFinite(Date.parse(run.updated_at))){
          result.pagesRelease={id:run.id,revision:run.head_sha,finished:run.updated_at};
        }
      }catch{/* Reports remain available while GitHub is unavailable. */}
      result.reviewControls=controls;
      result.calendarLinks=await readSessionCalendarLinks({sessions:clean.sessions,storage,calendar,from,until});
      if(await storage.get('calendar:write'))for(const issue of await storage.get('club-calendar:issues')||[])result.items.push({group:'Sessions',title:'Calendar sync needs review',action:issue.reason,link:issue.id?'https://airtable.com/appnaG94HQpEaRios/tblcJQZMT2JKEUS2B/'+issue.id:'https://starsoccer.ca/coachdesk#view=settings'});
      for(const entry of (await storage.list({prefix:'finance:pending:'})).values()){
        if(clock()-Date.parse(entry.requestedAt)>=3600000)result.items.push({group:'Payments',title:'Financial write needs verification',
          action:'Compare the original message and ledger record before resolving this unfinished operation.',
          link:'https://mail.google.com/mail/u/'+encodeURIComponent(await storage.get('ownerAddress')||STAR_SOCCER_OWNER)+'/#all/'+encodeURIComponent(entry.source.slice(6))});
      }
      for(const [key,retry] of await storage.list({prefix:'retry:'})){
        if(retry.attempts>=3)result.items.push({group:'Gmail intake',title:'Message processing needs review',
          action:retry.error+' after '+retry.attempts+' attempts. Check the linked message and ledger before making changes.',
          link:'https://mail.google.com/mail/u/'+encodeURIComponent(await storage.get('ownerAddress')||STAR_SOCCER_OWNER)+'/#all/'+encodeURIComponent(key.slice(6))});
      }
      if(nativeLink){
        const links=rows=>rows.forEach(row=>{row.link=nativeLink(row.link);});
        links(result.items);links(result.closeout);links(controls.receipts);links(controls.camps);
        for(const test of controls.tests)links(test.records);
      }
      return result;
    }
    if(op==='family-followups'||op==='preview-family-followups'){
      const encrypted=await storage.get('refresh');
      if(!encrypted)return {enabled:followupEnabled,state:'unavailable'};
      if(op==='preview-family-followups'){
        const grant=await token({grant_type:'refresh_token',refresh_token:open(encrypted,env.COOKIE_KEY)});
        const report=await checkFollowups(grant.access_token,true);
        return {enabled:followupEnabled,...followupLinks(report)};
      }
      if(!followupEnabled)return {enabled:false,state:'off'};
      const report=await storage.get('rf:report');
      if(await storage.get('rf:start'))return {enabled:true,state:'checking'};
      if(!report||(report.state==='ready'&&report.lastScheduledAt==null))return {enabled:true,state:'checking'};
      if(report.state!=='ready'||clock()-report.checkedAt>3900000)return {enabled:true,state:'unavailable'};
      return {enabled:true,...followupLinks(report)};
    }
    if(op==='attention'&&payload.action==='match-analysis-source'){
      const context=await reportContext();
      const source=await matchAnalysisSource({ledger,labels:await readLabels(context.access),
        read:(path,params)=>gmail(context.access,path,params)},payload.id,payload.mailbox);
      if(!source||payload.mailbox)return source;
      const account=await storage.get('ownerAddress')||STAR_SOCCER_OWNER;
      return {...source,href:'https://mail.google.com/mail/u/?authuser='+encodeURIComponent(account)+'#all/'+source.messageId};
    }
    if(op==='attention'&&payload.action==='coach-message'){
      const context=await reportContext();
      return coachReply({storage,ledger:context.ledger,labels:await readLabels(context.access),
        read:(path,params)=>gmail(context.access,path,params),send:body=>fetchFn(new URL('messages/send',root),{
          method:'POST',redirect:'manual',signal:AbortSignal.timeout(15000),
          headers:{Authorization:'Bearer '+context.access,'Content-Type':'application/json'},body:JSON.stringify(body)})},payload);
    }
    if(op==='attention'){
      if(payload.mailbox){
        if(payload.kind!=='inquiries'||payload.completionToken!==undefined)throw Error('INVALID_REQUEST');
        if(payload.history)return {items:[],resolved:[],next:null};
        const context=await reportContext();
        return coachInquiryPage({ledger:context.ledger,labels:await readLabels(context.access),
          read:(path,params)=>gmail(context.access,path,params)},payload.mailbox,payload.cursor);
      }
      const allowOwnerApprovals=payload.kind==='registrations'&&payload.allowOwnerApprovals===true;
      const allowStudioInquiryNotes=payload.kind==='inquiries'&&payload.allowStudioInquiryNotes===true;
      if(!payload.history&&payload.completionToken!==undefined)return completions.set(payload.kind,payload.completionToken,payload.completed,payload.receipt,allowOwnerApprovals);
      // Cap archived metadata reads per request and advance by the underlying storage cursor.
      const history=payload.history?await completions.history(payload.kind,payload.cursor,12,allowOwnerApprovals):null;
      if(history&&!history.items.length)return history;
      async function includePage(value){
        if(!allowStudioInquiryNotes)return completions.include(payload.kind,value);
        const notes=new Map(value.items.filter(item=>item.inquiryNote).map(item=>[item.key,item.inquiryNote]));
        const items=value.items.map(({inquiryNote,...item})=>item);
        const result=await completions.include(payload.kind,{...value,items});
        return {...result,items:result.items.map(item=>notes.has(item.key)?{...item,inquiryNote:notes.get(item.key)}:item)};
      }
      const key=payload.kind+'|'+allowOwnerApprovals+'|'+allowStudioInquiryNotes+'|'+(payload.cursor||'');
      const context=await reportContext();
      if(!history&&context.pages.has(key))return includePage(context.pages.get(key));
      const read=(path,params)=>gmail(context.access,path,params);
      try{
        // A mailbox label can be added, removed or renamed between categories.
        // Always classify uncached live pages and saved history against current filing.
        const labels=await readLabels(context.access);
        const labelRevision=JSON.stringify(Object.entries(labels).sort(([a],[b])=>a.localeCompare(b)));
        if(context.labelRevision!==labelRevision)context.pages.clear();
        context.labelRevision=labelRevision;
        if(history){
          const filtered=await filterReportItems(history,payload.kind,{read,labels});
          if(!allowStudioInquiryNotes)return filtered;
          try{return await attachCompletedInquiryNotes(filtered,context.ledger);}
          catch{return filtered;} // The archive stays available if Airtable cannot supply its optional notes.
        }
        const decisions=payload.kind==='other'?await storage.list({prefix:reviewPrefix+'payment:'}):new Map();
        const handledNotices=new Set(),reopenedNotices=new Set(),paymentLinks=new Map();
        for(const [key,decision] of decisions){
          const id=key.slice((reviewPrefix+'payment:').length);
          if(decision.value==='accounted')handledNotices.add(id);
          if(decision.value==='review')reopenedNotices.add(id);
          if(decision.value==='link')paymentLinks.set(id,decision.receiptId);
        }
        const value=await attentionPage({handledNotices,reopenedNotices,paymentLinks,ledger:context.ledger,read,labels,
          mailbox:await storage.get('ownerAddress')||STAR_SOCCER_OWNER,now:clock(),allowOwnerApprovals,allowStudioInquiryNotes},payload.kind,payload.cursor);
        if(context.pages.size<128)context.pages.set(key,value);
        return includePage(value);
      }catch(error){
        if(error.message==='GMAIL_401')reportWindow=null;
        throw error;
      }
    }
    if(op==='status'){
      const report=await storage.get('report')||{};
      const scan=await storage.get('scan'),pending=await storage.list({prefix:'q:',limit:1});
      const filing=await storage.get('filing:progress');
      const since=env.INQUIRY_ACCEPTANCE_ENABLED==='false'?null:await storage.get('inquiry-acceptance:since');
      const inquiryAcceptanceEnabled=env.INQUIRY_ACCEPTANCE_ENABLED==='true'||Number.isFinite(since);
      return {inquiryAcceptanceEnabled,inquiryAcceptanceActivatedAt:Number.isFinite(since)?new Date(since).toISOString():null,
        studioDraftCheck:studioDraftStatus(await storage.get(studioDraftKey)),
        draftAutomations:await storage.get('mail-drafts:report')||null,draftAutomationError:await storage.get('confirmation:error')||null,placementEnabled:Number.isFinite(Date.parse(campPlacementSince)),calendarEnabled:!!await storage.get('calendar:enabled'),confirmationCheckedAt:await storage.get('confirmation:last')||null,connected:!!await storage.get('refresh'),labelFiling:!!await storage.get('filing:enabled'),labelCheckedAt:filing?.checkedAt?new Date(filing.checkedAt).toISOString():null,labelError:filing?.error||null,...report,historyCheckedAt:scan?.lastScan?new Date(scan.lastScan).toISOString():null,caughtUp:!!scan?.lastScan&&scan.phase==='history'&&!scan.page&&!pending.size&&!report.pendingRetries&&!report.error};
    }
    if(op==='stop-labels'){await storage.put('filing:enabled',false);return {labelFiling:false};}
    if(op==='start'){
      const state='ledger.'+random(),browser=random(),verifier=random();
      const ownerAddress=payload.ownerAddress?.toLowerCase()||STAR_SOCCER_OWNER;
      const requested=payload.calendarWrite===true?labelScope+' '+calendarWriteScope:payload.calendar===true?labelScope+' '+calendarScope:payload.labelFiling===true?labelScope:scope;
      await storage.put('consent',{state:hash(state),browser:hash(browser),verifier,ownerAddress,requested,expires:clock()+600000});
      const url=new URL('https://accounts.google.com/o/oauth2/v2/auth');
      url.search=new URLSearchParams({client_id:env.GOOGLE_CLIENT_ID,redirect_uri:redirect,response_type:'code',scope:requested,state,code_challenge:hash(verifier),code_challenge_method:'S256',access_type:'offline',prompt:'consent',login_hint:ownerAddress}).toString();
      return {url:url.href,browser};
    }
    if(op==='finish'){
      const pending=await storage.get('consent');
      if(!pending||pending.expires<clock()||!payload.code||pending.state!==hash(payload.state||'')||pending.browser!==hash(payload.browser||''))throw Error('CONSENT_EXPIRED');
      await storage.delete('consent');
      const grant=await token({grant_type:'authorization_code',code:payload.code,code_verifier:pending.verifier,redirect_uri:redirect});
      if(!grant.refresh_token||!(pending.requested||scope).split(' ').every(s=>grant.scope?.split(' ').includes(s)))throw Error('GOOGLE_RECONNECT');
      const initial=await bootstrap(grant.access_token,await storage.get('scan'),pending.ownerAddress,true);
      await ensureLabels(grant.access_token);
      await storage.transaction(async tx=>{
        await tx.put('refresh',seal(grant.refresh_token,env.COOKIE_KEY));
        await tx.put('ownerAddress',pending.ownerAddress);
        await tx.put('filing:enabled',(pending.requested||scope).split(' ').includes(labelScope));
        const writable=(pending.requested||scope).split(' ').includes(calendarWriteScope);
        await tx.put('calendar:enabled',writable||(pending.requested||scope).split(' ').includes(calendarScope));
        await tx.put('calendar:write',writable);
        if(!await tx.get('scan'))await tx.put('scan',initial);
        await tx.put('report',{error:null});
        await tx.setAlarm(clock()+1000);
      });
      reportWindow=null;return {connected:true};
    }
    if(op==='disconnect'){
      reportWindow=null;
      await storage.delete(['refresh','consent','filing:enabled']);await storage.deleteAlarm();
      await storage.delete('report');return {connected:false};
    }
    throw Error('INVALID_ACTION');
  }
  async function sentIds(access,id){
    try{
      const thread=await gmail(access,'threads/'+id,[['format','metadata'],['fields','id,messages(id,labelIds)']]);
      return thread.id===id?(thread.messages||[]).filter(m=>m.labelIds?.includes('SENT')&&!m.labelIds.some(k=>['DRAFT','TRASH','SPAM'].includes(k))).map(m=>m.id):[];
    }catch(error){if(error.message==='GMAIL_404')return [];throw error;}
  }
  const parentNotes={
    async source(id){
      const context=await reportContext();
      let message;
      try{message=await gmail(context.access,'messages/'+id,[['format','full']]);}
      catch(error){if(error.message==='GMAIL_404')return null;throw error;}
      if(message.id!==id)return null;
      context.noteLabels??=await readLabels(context.access);
      return parentEmailSource(message,context.noteLabels,await storage.get('ownerAddress')||STAR_SOCCER_OWNER);
    },
    async sentIds(id){return sentIds((await reportContext()).access,id);}
  };
  async function studioReplies(input){
    if(!await storage.get('filing:enabled'))throw Error('GMAIL_DRAFT_UNAVAILABLE');
    const ctx=await reportContext();
    ctx.noteLabels??=await readLabels(ctx.access);
    return replyWorker(ctx.access,ctx.noteLabels,await storage.get('ownerAddress')||STAR_SOCCER_OWNER).run(input);
  }
  async function readDeposit({messageId,sentId,family,person}){
    if(!native)throw Error('WRONG_LEDGER');
    const {access}=await reportContext(),owner=await storage.get('ownerAddress')||STAR_SOCCER_OWNER;
    const read=id=>gmail(access,'messages/'+id,[['format','full']]);
    const event=classifyMessage(await read(messageId),await readLabels(access),STAR_SOCCER_OWNER,owner);
    if(!event?.verified||event.type!=='payment'||event.id!==messageId)return null;
    if(!sentId)return event;
    const sent=await read(sentId),headers=sent.payload?.headers||[];
    const values=name=>headers.filter(h=>h.name.toLowerCase()===name).map(h=>h.value);
    const address=name=>values(name).length===1&&!/[,;]/.test(values(name)[0])&&values(name)[0].split('@').length===2?
     values(name)[0].trim().toLowerCase().replace(/^.*<([^>]+)>$/,'$1'):'';
    const recipient=address('to'),body=messageText(sent.payload);
    const amounts=[...body.matchAll(/\$([\d,]+\.\d\d)\b/g)].map(m=>Number(m[1].replaceAll(',','')));
    if(sent.id!==sentId||!sent.labelIds?.includes('SENT')||sent.labelIds.some(x=>['DRAFT','SPAM','TRASH'].includes(x))||
       ![owner.toLowerCase(),STAR_SOCCER_OWNER,'romeo@starsoccer.ca'].includes(address('from'))||
       !recipient||![family.Email,family['Secondary guardian email']].some(x=>x?.toLowerCase()===recipient)||
       values('cc').length||values('bcc').length||!/^Star Soccer payment receipt\b/i.test(values('subject')[0]||'')||
       !amounts.includes(event.amount)||!(' '+normalize(body)+' ').includes(' '+normalize(person.Player)+' ')||
       !(Number(sent.internalDate)>=Date.parse(event.received)))return null;
    return {...event,sentId,recipient};
  }
  // Internal alarm only. There is no public mail operation for this.
  async function backupFailure(code){
    if(!native||env.COACH_MAIN_ORIGIN!=='https://starsoccer.ca'||env.LIVE_EMAIL_SENDS!=='false')return {delivered:false};
    const {access}=await reportContext();
    return backupOwnerAlert({storage,code,now:clock(),
      profile:()=>gmail(access,'profile'),
      sent:id=>gmail(access,'messages',[['q','in:sent rfc822msgid:'+id],['maxResults','1']]),
      post:raw=>fetchFn(new URL('messages/send',root),{method:'POST',redirect:'manual',signal:AbortSignal.timeout(15000),
        headers:{Authorization:'Bearer '+access,'Content-Type':'application/json'},body:JSON.stringify({raw})})});
  }
  return {cycle,handle,parentNotes,studioReplies,readDeposit,backupFailure,studioDrafts:operation=>studioDraftControl(storage,operation,clock())};
}

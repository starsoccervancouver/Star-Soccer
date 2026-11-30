const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');

const playerId = 'rec00000000000001', familyId = 'rec00000000000002';
const recipient = 'parent@example.test', playerName = 'Maya Rowan';

test('family report email requires one active named player and a reciprocal parent link with one address',async()=>{
  const {createFamilyLedger} = await import('../private-attendance/family-ledger.mjs');
  const parent = {Players:[playerId],Email:recipient,'Guardian name':'Alex Rowan'};
  const player = {Family:[familyId],Player:playerName};
  async function resolve(p,f){
    const ledger=createFamilyLedger(async (table,fields,ids)=>{
      assert.deepEqual(ids,table==='players'?[playerId]:[familyId]);
      return [{id:ids[0],fields:table==='players'?p:f}];
    });
    return ledger.reportRecipient(playerId);
  }
  assert.deepEqual(await resolve(player,parent),{playerName,familyId,recipient,guardianName:'Alex Rowan'});
  for(const p of [{Family:[]},{Family:[familyId,'rec00000000000003']},{'Player status':'Inactive'},{Player:'Child (name pending)'}])
    assert.equal(await resolve({...player,...p},parent),null);
  for(const f of [{Players:[]},{Email:''},{Email:'second@example.test, '+recipient},{Email:recipient+'\r\nBcc: other@example.test'}])
    assert.equal(await resolve(player,{...parent,...f}),null);
});

test('retries recover a timed-out create and refuse a moved parent or edited draft without writing twice',async()=>{
  const {draftParentReportEmail} = await import('../private-attendance/parent-report-email.mjs');
  const report = {observationSummary:'A first touch under pressure.',strengths:'Close control.',
    trainingFocus:'Look over the shoulder.',checkId:false,progress:''};
  const payload={report,recipient,guardianName:'Alex Rowan',familyId,playerId,playerName,
    reportId:'00000000-0000-4000-8000-000000000004',version:1};
  const items=new Map(),storage={get:k=>items.get(k),put:(k,v)=>items.set(k,v),delete:k=>items.delete(k),transaction:fn=>fn(storage)};
  let created=0,valid=true,captured;
  const mail={
    async createReportDraft(draft){captured=draft;created++;throw Error('Lost response after Gmail accepted the draft');},
    async findReportDraft(request){
      assert.equal(request.recipient,recipient);assert.equal(request.reference,captured.reference);
      assert.equal(request.filename,captured.filename);
      assert.equal(request.digest,createHash('sha256').update(captured.bytes).digest('hex'));
      return valid?{id:'existing-draft'}:null;
    }
  };
  const create=p=>draftParentReportEmail({storage,mail,payload:p});
  await assert.rejects(create(payload),/Lost response/);
  assert.deepEqual(await create(payload),{draftId:'existing-draft'});
  await assert.rejects(create({...payload,recipient:'different@example.test'}),/REPORT_DRAFT_REVIEW/);
  valid=false;
  await assert.rejects(create(payload),/REPORT_DRAFT_REVIEW/);
  assert.equal(created,1);
});

test('Gmail draft recovery checks the actual recipient, draft labels, Message-ID and attachment bytes',async()=>{
  const {draftMailbox} = await import('../private-attendance/draft-mailbox.mjs');
  const filename='Maya Rowan - Parent match report.pdf', reference='ss-parent-report-123';
  const draftId='r-9000123', owner='coach+desk@example.test', messageId='a100000000000001';
  const compose='https://mail.google.com/mail/u/?authuser=coach%2Bdesk%40example.test#drafts?compose=';
  const bytes=Buffer.from('fixture bytes'),digest=createHash('sha256').update(bytes).digest('hex');
  const headers=[{name:'To',value:recipient},{name:'Message-ID',value:'<'+reference+'@starsoccer.ca>'}];
  const text={mimeType:'text/plain'},pdf={mimeType:'application/pdf',filename,body:{attachmentId:'attachment'}};
  let response;
  const mail=draftMailbox({owner,read:async path=>{
    if(path==='drafts/'+draftId)return {id:draftId,message:{id:messageId,threadId:'1000000000000001',labelIds:['DRAFT'],...response}};
    assert.equal(path,'messages/'+messageId+'/attachments/attachment');return {data:bytes.toString('base64url')};
  }});
  const check=()=>mail.findReportDraft({draftId,reference,recipient,filename,digest});
  const payload={headers,mimeType:'multipart/mixed',parts:[text,pdf]};
  response={payload};
  assert.deepEqual(await check(),{id:draftId,draftUrl:compose+'%23thread-f:1152921504606846977%2Bmsg-a:'+draftId});
  response={payload,threadId:undefined};
  assert.deepEqual(await check(),{id:draftId,draftUrl:compose+messageId});
  for(const change of [{headers:[...headers,{name:'Bcc',value:'extra@example.test'}]},
    {headers:[...headers,{name:'To',value:recipient}]},{headers:[headers[0]]},{parts:[text,pdf,pdf]},
    {parts:[text,{...pdf,body:{data:Buffer.from('different attachment').toString('base64url')}}]}]){
    response={payload:{...payload,...change}};assert.equal(await check(),null);
  }
  response={payload,labelIds:['SENT']};assert.equal(await check(),null);
});

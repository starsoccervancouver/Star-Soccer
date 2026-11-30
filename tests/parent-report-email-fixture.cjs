/* Real family ledger and Gmail draft operation. Only the external providers are in memory. */
const assert = require('node:assert/strict');
const path = require('node:path');
const {execFileSync} = require('node:child_process');

async function reportEmailFixture({testPlayer, sibling, familyId, recordId, now}) {
  const [{createFamilyLedger}, {createCloudMail}, {STAR_SOCCER_OWNER}, {depositLabel}] = await Promise.all([
    import('../private-attendance/family-ledger.mjs'), import('../private-attendance/gmail-cloud.mjs'),
    import('../private-attendance/deployment-config.mjs'), import('../private-attendance/gmail-message.mjs')
  ]);
  const row = (id, fields) => ({id, fields});
  const otherFamily = recordId(300), otherPlayer = recordId(301);
  const tables = {
    families: [
      row(otherFamily, {'Guardian name':'Jordan Reed', Email:'jordan@example.test', Players:[otherPlayer]}),
      row(familyId, {'Guardian name':'Test Guardian', Email:'guardian@example.test', Players:[testPlayer.id,sibling.id]})
    ],
    players: [
      row(otherPlayer, {Player:'Quinn Reed', Family:[otherFamily]}),
      ...[testPlayer,sibling].map(player => row(player.id, {Player:player.name, Family:[familyId]}))
    ]
  };
  const familyLedger = createFamilyLedger(async (table, fields, ids) => {
    assert.ok(table in tables, 'This walkthrough only reads families and players');
    return tables[table].filter(entry => !ids || ids.includes(entry.id))
      .map(({id,fields:values}) => row(id,Object.fromEntries(fields.filter(key => key in values).map(key => [key,values[key]]))));
  });

  const records = new Map(), drafts = [], gmailCalls = [];
  const storage = {
    get:key=>records.get(key), put:(key,value)=>records.set(key,value), delete:key=>records.delete(key),
    transaction:callback=>callback(storage), setAlarm:()=>{}
  };
  const mail = createCloudMail(storage, {
    COOKIE_KEY:'fictional-test-only', AIRTABLE_CONFIG:JSON.stringify({baseId:'appnaG94HQpEaRios',tables:{}}),
    GOOGLE_CLIENT_ID:'fictional-client', GOOGLE_CLIENT_SECRET:'fictional-secret'
  }, {clock:()=>now, fetchFn:async (address, options) => {
    const url = new URL(address), method = options.method || 'GET';
    if (url.href === 'https://oauth2.googleapis.com/token' && method === 'POST') {
      return Response.json({access_token:'fixture-only', refresh_token:'fixture-refresh',
        scope:'https://www.googleapis.com/auth/gmail.modify'});
    }
    assert.equal(url.origin, 'https://gmail.googleapis.com');
    assert.ok(url.pathname.startsWith('/gmail/v1/users/me/'));
    const resource = url.pathname.slice('/gmail/v1/users/me/'.length);
    gmailCalls.push({method,resource});
    if (method === 'GET' && resource === 'profile') return Response.json({emailAddress:STAR_SOCCER_OWNER,historyId:'1'});
    if (method === 'GET' && resource === 'labels') return Response.json({labels:[{name:depositLabel,id:'fixture-label'}]});
    if (method === 'POST' && resource === 'drafts') {
      const {message} = JSON.parse(options.body);
      assert.deepEqual(Object.keys(message), ['raw']);
      const raw = Buffer.from(message.raw,'base64url');
      const payload = JSON.parse(execFileSync(process.platform === 'win32' ? 'python' : 'python3',
        [path.join(__dirname,'verify_parent_report_email.py'),'--gmail-payload'], {input:raw,encoding:'utf8'}));
      const sequence = String(drafts.length + 1);
      const id = 'r-123456789012345678' + sequence;
      // Deliberately group both drafts: a thread-only link would pass a weaker test.
      const stored = {id, message:{id:'a20000000000000' + sequence, threadId:'b300000000000010', labelIds:['DRAFT'], payload},raw};
      drafts.push(stored);
      return Response.json({id,message:{id:stored.message.id,threadId:stored.message.threadId,labelIds:['DRAFT']}});
    }
    if (method === 'GET' && resource.startsWith('drafts/')) {
      assert.equal(url.searchParams.get('format'),'full');
      const draft = drafts.find(d=>resource === 'drafts/'+d.id);
      return draft ? Response.json({id:draft.id,message:draft.message}) : new Response(null,{status:404});
    }
    if (method === 'GET' && resource.startsWith('messages/')) {
      assert.equal(url.searchParams.get('format'),'minimal');
      const found = drafts.find(d=>resource === 'messages/'+d.message.id);
      if (!found) return new Response(null,{status:404});
      const {id,threadId,labelIds} = found.message;
      return Response.json({id,threadId,labelIds});
    }
    throw Error('Unexpected operation in isolated Gmail: ' + method + ' ' + resource);
  }});
  // Runs the real connection permission checks with a fake token and in-memory mailbox.
  const start = await mail.handle('start',{labelFiling:true});
  await mail.handle('finish',{state:new URL(start.url).searchParams.get('state'),browser:start.browser,code:'fixture-code'});
  const parentReportEmail = payload => mail.handle('parent-report-email-draft',payload);
  const findParentReportEmail = payload => mail.handle('parent-report-email-draft-status',payload);
  // Seed a genuine second candidate, with a different family and a different PDF.
  const other = await parentReportEmail({
    ...await familyLedger.reportRecipient(otherPlayer), playerId:otherPlayer,
    reportId:'00000000-0000-4000-8000-000000000301',version:1,
    report:{observationSummary:'Quinn played a pass to the far wing.',strengths:'Passing across the pitch.',
      trainingFocus:'Look for the wide teammate.',checkId:false,progress:''}
  });
  return {familyLedger,drafts,gmailCalls,parentReportEmail,findParentReportEmail,otherDraftId:other.draftId,mailbox:STAR_SOCCER_OWNER};
}

module.exports = {reportEmailFixture};

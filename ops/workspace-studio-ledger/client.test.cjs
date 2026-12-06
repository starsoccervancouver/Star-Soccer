const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, 'Code.gs'), 'utf8');
const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, 'appsscript.json'), 'utf8'));
const value = text => ({ stringValues: [text] });
const messageId = '1a20000000000001';

function script(globals = {}) {
  const context = vm.createContext(globals);
  vm.runInContext(source, context);
  return context;
}

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

test('only identity and the single Worker route are authorized', () => {
  assert.deepEqual(manifest.oauthScopes, [
    'openid', 'https://www.googleapis.com/auth/userinfo.email', 'https://www.googleapis.com/auth/script.external_request'
  ]);
  assert.deepEqual(manifest.urlFetchWhitelist, ['https://attendance.starsoccer.ca/workspace/api/studio-ledger']);
  assert.doesNotMatch(source, /GmailApp|MailApp|\/drafts|api\.airtable\.com/);
});

test('the default lookup never transmits extracted field text', () => {
  const context = script();
  assert.deepEqual(plain(context.buildLedgerRequest({ messageId: value(messageId), notes: value('Fixture note') })),
    { messageId, operation: 'lookup' });
  assert.throws(() => context.buildLedgerRequest({ messageId: value('https://mail.google.com/') }), /exact Gmail message ID/);
  assert.throws(() => context.buildLedgerRequest({ messageId: value(messageId), operation: value('send') }), /supported/);
});

test('preview and explicit save relay only the available inquiry slots', () => {
  const context = script();
  const inputs = { messageId: value(messageId), parentName: value('  Test Parent '), playerName: value(' '),
    requestedTraining: value('Friday\nweekly training'), notes: value('Try the weekly slot.'), amountCAD: value('50') };
  const details = { parentName: 'Test Parent', requestedTraining: 'Friday weekly training', notes: 'Try the weekly slot.' };
  for (const operation of ['preview', 'enrich']) {
    assert.deepEqual(plain(context.buildLedgerRequest({ ...inputs, operation: value(operation) })),
      { messageId, operation, details });
  }
  assert.throws(() => context.buildLedgerRequest({ ...inputs, operation: value('preview'), notes: value('a'.repeat(401)) }), /too long/);
});

test('the HTTP call is authenticated and a projection drops unrelated fields', () => {
  const context = script({
    ScriptApp: { getIdentityToken: () => 'mock-google-id-token' },
    UrlFetchApp: { fetch: (url, options) => {
      assert.equal(url, manifest.urlFetchWhitelist[0]);
      assert.equal(options.headers.Authorization, 'Bearer mock-google-id-token');
      assert.equal(options.followRedirects, false);
      assert.deepEqual(JSON.parse(options.payload), { messageId, operation: 'lookup' });
      return { getResponseCode: () => 200, getContentText: () => JSON.stringify({
        status: 'matched', ownerEmail: 'fixture@example.test',
        bookings: [{ reference: 'B-01', status: 'Accepted', type: 'Weekly', chargeCAD: 30, paidCAD: 0, balanceCAD: null,
          session: { date: '2026-11-30', name: 'Weekly Training', venue: 'Kitsilano Turf', attendance: ['fixture'] } }],
        payments: [{ amountCAD: 20, method: 'Interac', allocations: [{ bookingReference: 'B-01', amountCAD: 20 }] }],
        fields: ['Next action', 'notes', 'token']
      }) };
    } }
  });
  const result = plain(context.requestLedgerBridge({ messageId, operation: 'lookup' }));
  assert.equal(result.bookingCount, 1);
  assert.equal(result.paymentCount, 1);
  assert.equal(result.bookings[0].paidCAD, 0);
  assert.equal(result.bookings[0].balanceCAD, null);
  assert.equal(result.payments[0].allocations[0].bookingReference, 'B-01');
  assert.deepEqual(result.fields, ['notes']);
  assert.doesNotMatch(JSON.stringify(result), /example\.test|attendance|mock-google|token/);
});

test('parent note gate passes only the bounded passage to Gemini and the note action can run as a preview', () => {
  const context=script(), inputs={messageId:value(messageId),notes:value('Can we bring cleats?')};
  assert.deepEqual(plain(context.buildLedgerRequest({...inputs,operation:value('prepare-note')})),
    {messageId,operation:'prepare-note'});
  for(const operation of ['preview-note','save-note'])
    assert.deepEqual(plain(context.buildLedgerRequest({...inputs,operation:value(operation)})),
      {messageId,operation,details:{notes:'Can we bring cleats?'}});
  assert.deepEqual(plain(context.projectLedgerResult({status:'extract',passage:'Can we bring cleats?',payments:[{}],rawBody:'excluded'})),
    {status:'extract',passage:'Can we bring cleats?'});
  assert.throws(()=>context.projectLedgerResult({status:'extract',passage:'x'.repeat(901)}));
});

test('pending lookup remains distinct from a verified zero amount', () => {
  const context = script();
  assert.deepEqual(plain(context.projectLedgerResult({ status: 'pending' })),
    { status: 'pending', intakeRecorded: false, bookingCount: 0, paymentCount: 0, bookings: [], payments: [], fields: [] });
  assert.equal(context.projectLedgerResult({ status: 'pending', intakeRecorded: true }).intakeRecorded, true);
  assert.throws(() => context.projectLedgerResult({ status: 'matched', bookings: Array(31).fill({}) }), /invalid result/);
});

test('the Studio draft action exposes only completion time and status without new Google permissions', () => {
  const step=manifest.addOns.studio.flows.workflowElements.find(x=>x.id==='starSoccerDraftCheck');
  assert.equal(step.workflowAction.onExecuteFunction,'runDraftStep');
  const context=script({ScriptApp:{getIdentityToken:()=>'fixture'},UrlFetchApp:{fetch:(url,options)=>{
    assert.deepEqual(JSON.parse(options.payload),{operation:'draft-queue'});
    return {getResponseCode:()=>200,getContentText:()=>JSON.stringify({status:'queued',requestedAt:'2026-12-06T12:00:00.000Z',completedAt:null,recipient:'private@example.test'})};
  }}});
  assert.deepEqual(plain(context.requestLedgerBridge({operation:'draft-queue'})),{status:'queued',requestedAt:'2026-12-06T12:00:00.000Z',completedAt:null});
});

test('the inquiry step defaults to checking and allows only the original ID and unsent body',()=>{
  const step=manifest.addOns.studio.flows.workflowElements.find(x=>x.id==='starSoccerInquiryReply');
  assert.equal(step.workflowAction.onExecuteFunction,'runInquiryReplyStep');
  const context=script();
  const inputs={messageId:value(messageId),replyBody:value(' Hi there!\nRomeo '),to:value('different@example.test')};
  assert.deepEqual(plain(context.buildInquiryReplyRequest(inputs)),{operation:'reply-check',messageId});
  assert.deepEqual(plain(context.buildInquiryReplyRequest({...inputs,mode:value('reply-draft')})),
    {operation:'reply-draft',messageId,replyBody:'Hi there!\nRomeo'});
  assert.throws(()=>context.buildInquiryReplyRequest({...inputs,mode:value('send')}));
  assert.throws(()=>context.buildInquiryReplyRequest({...inputs,mode:value('reply-draft'),replyBody:value('')}));
});

test('authorization failures and throttles do not return the response body', () => {
  const payload = { messageId, operation: 'preview' };
  assert.throws(() => script({ ScriptApp: { getIdentityToken: () => null } }).requestLedgerBridge(payload), /Authorize/);
  for (const status of [401, 403, 429, 500]) {
    const context = script({
      ScriptApp: { getIdentityToken: () => 'mock-token' },
      UrlFetchApp: { fetch: () => ({ getResponseCode: () => status, getContentText: () => assert.fail('Never read error body') }) }
    });
    assert.throws(() => context.requestLedgerBridge(payload), error => error.retryable === (status >= 429));
  }
});

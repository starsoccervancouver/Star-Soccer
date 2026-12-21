import {test} from 'node:test';
import assert from 'node:assert/strict';
import {paidMessage,startMailbox} from './pine-mail.mjs';

const input={id:'receipt-1', to:'jamie@pine.test',player:'Alex Vale',
  title:'Meadow skills',venue:'Meadow Field',dates:['2027-01-08','2027-01-09'],
  startTime:'16:30',endTime:'18:00',timeZone:'America/Edmonton',amountCents:9050};

test('Pine receipt has a stable ID, no relay and no invalid amount or date',()=>{
  const {key,mime}=paidMessage(input);
  assert.equal(paidMessage({...input}).key,key);
  assert.ok(mime.includes('Message-ID: <'+key+'@pine.test>'));
  assert.match(mime,/multipart\/alternative/);
  for (const bad of [{to:'jamie@example.com'},{to:'j@pine.test.evil'},{to:'j@pine.test\r\nBcc: third@pine.test'},
    {amountCents:0},{amountCents:9050.2},{dates:['2027-02-29']},{timeZone:'Fake/Region'}])
    assert.throws(()=>paidMessage({...input,...bad}));
});

test('Pine SMTP captures one actual multipart email after concurrent retries',async t=>{
  const mailbox=await startMailbox();
  t.after(()=>mailbox.close());
  await assert.rejects(mailbox.send({...input,to:'user@example.org'}));
  assert.equal(mailbox.messages.length,0);
  await Promise.all([mailbox.send(input),mailbox.send(input)]);
  const [msg]=mailbox.messages;
  assert.equal(mailbox.messages.length,1);
  assert.equal(msg.id,input.id);
  assert.equal(msg.to,input.to);
  assert.match(msg.subject,/Registration confirmed/);
  for(const body of [msg.html,msg.text]){
    for (const s of ['Alex Vale','Meadow skills','Meadow Field','Jan 8','Jan 9','4:30 pm to 6:00 pm',
      'America/Edmonton','Paid in full','C$90.50','C$0.00','No money moved']) assert.ok(body.includes(s),s);
  }
  await assert.rejects(mailbox.send({...input,amountCents:15000}));
  assert.equal(mailbox.messages.length,1);
  await mailbox.send({...input,id:'receipt-2',title:'Pass & move <test>'});
  assert.match(mailbox.messages[1].html,/Pass &amp; move &lt;test&gt;/);
  await mailbox.close();
  await assert.rejects(mailbox.send(input));
});

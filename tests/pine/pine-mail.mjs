// Pine-only email sandbox. The application cannot select a relay or deliver
// outside the local process. Only the SMTP receiver appends to the inbox.
import {createServer, createConnection} from 'node:net';
import {createInterface} from 'node:readline';
import {createHash} from 'node:crypto';
import {once} from 'node:events';

const local = '127.0.0.1';
const recipient = /^[a-z0-9][a-z0-9._+-]{0,63}@pine\.test$/i;
const from = 'camps@pine.test';
const subject = 'Pine Academy | Registration confirmed';
const crlf = '\r\n';
const esc = s => s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const invalid = () => {throw Error('Invalid Pine Academy confirmation');};
const line = s => typeof s === 'string' && s.trim() && s.length <= 190 && !/[\p{C}\u2028\u2029]/u.test(s);
const clock = s => {
  if (typeof s !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(s)) invalid();
  const h = Number(s.slice(0,2));
  return (h % 12 || 12) + s.slice(2) + (h < 12 ? ' am' : ' pm');
};
const label = new Intl.DateTimeFormat('en-CA',{weekday:'short',month:'short',day:'numeric',year:'numeric',timeZone:'UTC'});
const encode = s => Buffer.from(s).toString('base64').match(/.{1,76}/g).join(crlf);
const decode = s => Buffer.from(s, 'base64').toString('utf8');
const messageKey = id => createHash('sha256').update('pine-paid-v1/' + id).digest('hex');

export function paidMessage({id,to,player,title,dates,venue,startTime,endTime,timeZone,amountCents}) {
  if (![id,player,title,venue,timeZone,to].every(line) || !recipient.test(to) ||
      !Number.isSafeInteger(amountCents) || amountCents < 1 || amountCents > 100000000 ||
      !Array.isArray(dates) || !dates.length || dates.length > 60 || startTime >= endTime) invalid();
  try { new Intl.DateTimeFormat('en-CA',{timeZone}); } catch { invalid(); }
  const days = dates.map((d,i)=>{
    if (typeof d !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(d) || (i && d <= dates[i-1])) invalid();
    const day = new Date(d+'T12:00:00Z');
    if (!Number.isFinite(+day) || day.toISOString().slice(0,10) !== d) invalid();
    return label.format(day);
  });
  const total = 'C$' + (amountCents/100).toFixed(2);
  const hours = clock(startTime)+' to '+clock(endTime)+' ('+timeZone+')';
  const greeting = player + ' is registered for ' + title + '.';
  const note = 'Test receipt only. No money moved.';
  const text = ['Pine Academy', '', 'Registration confirmed', greeting, '', venue, ...days,
    hours, '', 'Paid in full · '+total, 'Balance due · C$0.00', '', note].join(crlf);
  const html = `<!doctype html><html lang="en"><body style="background:#f0f5f7;margin:0;padding:12px;font:15px/1.45 Arial,sans-serif;color:#102939">
<div style="max-width:500px;margin:auto;background:white;border-radius:14px;overflow:hidden">
<div style="padding:14px 18px;color:#94e6ff;background:#0e2939;font-weight:bold;font-size:17px">Pine Academy</div>
<div style="padding:18px">
<h1 style="font-size:22px;line-height:1.15;margin:0 0 8px">Registration confirmed</h1>
<p style="margin:0 0 16px">${esc(greeting)}</p>
<div style="padding:14px 0;border-top:1px solid #d2dee3"><strong>${esc(venue)}</strong><br>${days.join('<br>')}<br>${esc(hours)}</div>
<div style="background:#e0f6eb;color:#105a3f;padding:12px;border-radius:8px"><strong>Paid in full · ${total}</strong><br>Balance due · C$0.00</div>
<p style="font-size:13px;color:#536d78;margin:14px 0 0">${note}</p>
</div></div></body></html>`;
  const key = messageKey(id), boundary = 'pine-' + key.slice(0,32);
  const mime = ['From: Pine Academy <'+from+'>','To: '+to,'Subject: '+subject,
    'Date: '+new Date().toUTCString(), 'Message-ID: <'+key+'@pine.test>', 'MIME-Version: 1.0',
    'Content-Type: multipart/alternative; boundary="'+boundary+'"', '',
    '--'+boundary,'Content-Type: text/plain; charset=UTF-8','Content-Transfer-Encoding: base64','',encode(text),
    '--'+boundary,'Content-Type: text/html; charset=UTF-8','Content-Transfer-Encoding: base64','',encode(html),
    '--'+boundary+'--'].join(crlf);
  return {id, to, key, mime};
}

// Deliberately limited to the single multipart format generated above.
function parse(raw, address, known) {
  const parts = raw.split(crlf+crlf);
  const key = /^Message-ID: <([0-9a-f]{64})@pine\.test>\r?$/m.exec(parts[0])?.[1];
  const id = known.get(key);
  if (!id || !recipient.test(address) || !parts[0].split(crlf).includes('To: '+address) ||
      !parts[0].split(crlf).includes('Subject: '+subject) || parts.length !== 4) invalid();
  const boundary = crlf+'--pine-'+key.slice(0,32);
  if (!parts[2].includes(boundary) || !parts[3].endsWith(boundary+'--')) invalid();
  return {id,to:address,subject,html:decode(parts[3].split(boundary)[0]),text:decode(parts[2].split(boundary)[0])};
}

async function receive(socket, messages, known) {
  const reply = s=>socket.write(s+crlf);
  let sender=false, address='', lines=null, size=0;
  reply('220 pine.test ESMTP');
  for await (const s of createInterface({input:socket,crlfDelay:Infinity})) {
    size+=s.length;
    if (size>128*1024) {reply('552 Too large');return;}
    if (lines) {
      if (s!=='.') {lines.push(s);continue;}
      const msg=parse(lines.join(crlf),address,known);
      const previous=messages.find(item=>item.id===msg.id);
      if (previous && JSON.stringify(previous)!==JSON.stringify(msg)) {reply('554 Conflicting receipt');return;}
      if (!previous) messages.push(Object.freeze(msg));
      lines=null;sender=false;address='';reply('250 Captured');
    } else if (s==='EHLO pine.test') reply('250 pine.test');
    else if (s==='MAIL FROM:<'+from+'>') {sender=true;reply('250 OK');}
    else if (sender && s.startsWith('RCPT TO:<') && s.endsWith('>') && recipient.test(s.slice(9,-1))) {
      address=s.slice(9,-1);reply('250 OK');
    } else if (address && s==='DATA') {lines=[];reply('354 End with period');}
    else if (s==='QUIT') {reply('221 Bye');return;}
    else {reply('550 Not permitted');return;}
  }
}

export async function startMailbox() {
  const messages=[], known=new Map(), sockets=new Set();
  const server=createServer(socket=>{
    sockets.add(socket);
    socket.once('close',()=>sockets.delete(socket));
    socket.setTimeout(5000,()=>socket.destroy());
    receive(socket,messages,known).catch(()=>socket.destroy()).finally(()=>socket.end());
  });
  server.listen({host:local,port:0,exclusive:true});
  await once(server,'listening');
  const port=server.address().port;
  async function send(input) {
    if (!server.listening) throw Error('Pine mailbox unavailable');
    const {to,id,key,mime}=paidMessage(input);
    known.set(key,id);
    const client=createConnection({host:local,port});
    const stream=createInterface({input:client,crlfDelay:Infinity});
    const replies=stream[Symbol.asyncIterator]();
    client.setTimeout(5000,()=>client.destroy());
    const exchange=async (line,code)=>{
      if (line) client.write(line+crlf);
      const {value}=await replies.next();
      if (!value?.startsWith(code+' ')) throw Error('Pine SMTP delivery failed');
    };
    try {
      await exchange('',220);
      await exchange('EHLO pine.test',250);
      await exchange('MAIL FROM:<'+from+'>',250);
      await exchange('RCPT TO:<'+to+'>',250);
      await exchange('DATA',354);
      await exchange(mime+crlf+'.',250);
      await exchange('QUIT',221);
      return messages.find(m=>m.id===id);
    } finally {stream.close();client.destroy();}
  }
  async function close() {
    for (const socket of sockets) socket.destroy();
    if (server.listening) await new Promise(resolve=>server.close(resolve));
  }
  return {send,messages,close};
}

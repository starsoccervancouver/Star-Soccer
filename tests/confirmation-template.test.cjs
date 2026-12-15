const {test} = require('node:test');
const assert = require('node:assert/strict');
const {brand} = require('./starter-fixture.cjs');
const template = import('../private-attendance/confirmation-template.mjs');

function accepted(slug, priceCents=9050) {
  const club = brand(slug);
  return {
    club, guardian:'Jamie Vale', player:'Alex Vale', priceCents,
    terms:{
      title:'Meadow skills & games', venue:'South Field', dates:['2030-07-09','2030-07-11'],
      startTime:'09:30', endTime:'11:00', timeZone:club.timeZone, priceCents,
      description:'Skip me', capacity:24, minAge:8, maxAge:11
    }
  };
}

test('the plain text draft uses only the accepted package and this academy’s branding', async () => {
  const {confirmationTemplate} = await template;
  for (const slug of ['pine','lake']) {
    const source = accepted(slug);
    const {name, siteUrl, timeZone} = source.club;
    const result = confirmationTemplate({...source, birthDate:'2020-01-01', email:'jamie@family.test',
      bookingId:'private-booking', notes:'Private observation', paymentStatus:'Paid'});
    assert.deepEqual(result,{
      subject:name+' · Meadow skills & games registration confirmed',
      text:[
        'Hi Jamie Vale,','',
        'Alex Vale’s place at Meadow skills & games is confirmed.','',
        'South Field','9:30 am – 11:00 am ('+timeZone+')',
        '• Tuesday, July 9, 2030','• Thursday, July 11, 2030','',
        'Full camp price · C$90.50','No payment recorded.','',
        'See you on the field,',name,siteUrl
      ].join('\n'),
      paymentStatus:'No payment recorded'
    });
    assert.deepEqual(confirmationTemplate(source), result);
  }
});

test('venue dates, local times and payment wording survive year boundaries, free and low-price bookings', async () => {
  const {confirmationTemplate} = await template;
  const source = accepted('lake',0);
  Object.assign(source.terms,{dates:['2030-12-31','2031-01-01'],startTime:'00:05',endTime:'12:00',timeZone:'America/Los_Angeles'});
  const free = confirmationTemplate(source);
  assert.equal(free.paymentStatus,'No payment required');
  assert(free.text.includes('12:05 am – 12:00 pm (America/Los_Angeles)'));
  assert(free.text.includes('• Tuesday, December 31, 2030\n• Wednesday, January 1, 2031'));
  assert(free.text.includes('C$0.00\nNo payment required.'));
  assert(!free.text.includes('Europe/London'));
  const single = accepted('pine',5);
  Object.assign(single.terms,{dates:['2032-02-29'],startTime:'13:00',endTime:'16:45'});
  const small = confirmationTemplate({...single, guardian:'Zoë d’Arc',player:'Éloïse d’Arc'});
  assert(small.text.includes('Hi Zoë d’Arc,'));
  assert(small.text.includes('Éloïse d’Arc’s place'));
  assert(small.text.includes('1:00 pm – 4:45 pm (America/Edmonton)\n• Sunday, February 29, 2032'));
  assert(small.text.includes('C$0.05\nNo payment recorded.'));
});

test('invalid or conflicting draft data cannot inject headers, alter the price or substitute fabricated dates', async () => {
  const {confirmationTemplate} = await template;
  const source = accepted('pine');
  const injected = 'Meadow\r\nBcc: other@fiction.test';
  for (const patch of [
    {guardian:'\r\nPrivate'}, {player:'\u2028Fake'}, {guardian:'<iframe>'}, {priceCents:0},
    {club:{...source.club,name:injected}}, {club:{...source.club,siteUrl:'javascript:alert(1)'}},
    {club:{...source.club,name:'Club\u202e'}}, {club:{...source.club,extraSecret:'ignored'}}
  ]) {
    assert.throws(() => confirmationTemplate({...source,...patch}), /INVALID_/);
  }
  for (const patch of [
    {title:injected}, {title:'<script>'}, {venue:'Field\u2029Bcc: other@fiction.test'},
    {timeZone:'Invalid/Zone'}, {timeZone:'UTC\nCC'}, {startTime:'24:00'}, {endTime:'09:30'},
    {dates:[]}, {dates:['2030-02-29']}, {dates:['2030-07-10','2030-07-10']},
    {dates:['2030-07-10','2030-07-09']}, {priceCents:9950}
  ]) {
    assert.throws(() => confirmationTemplate({...source,terms:{...source.terms,...patch}}), /INVALID_CONFIRMATION_DETAILS/);
  }
  for (const value of [-1,9.5,NaN,'100',100000001]) {
    assert.throws(() => confirmationTemplate(accepted('pine',value)), /INVALID_CONFIRMATION_DETAILS/);
  }
});

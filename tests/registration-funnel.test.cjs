const test=require('node:test'),assert=require('node:assert/strict');
const F=require('../registration-funnel.js');
test('conversion hooks expose categories without names, contacts, references or URLs',()=>{
  assert.deepEqual(F.event('submission_accepted',{program:'weekly',kind:'dropin',email:'private@example.invalid',name:'Private child',reference:'SS-PRIVATE',url:'/?age=9'}),{event:'submission_accepted',program:'weekly',kind:'dropin'});
  assert.equal(F.event('booking_confirmed',{program:'weekly'}),null);
  assert.equal(F.event('program_view',{program:'child@example.invalid'}),null);
  assert.deepEqual(F.event('registration_start',{program:'camp',kind:'unknown'}),{event:'registration_start',program:'camp'});
});

test('only accepted weekly and camp registrations go to GA4 using category fields',()=>{
  const {readFileSync}=require('node:fs');
  const {runInNewContext}=require('node:vm');
  const calls=[];
  const window={gtag:(...args)=>calls.push(args),dispatchEvent:()=>{}};
  runInNewContext(readFileSync(require.resolve('../registration-funnel.js'),'utf8'),{
    window,document:{readyState:'loading',addEventListener:()=>{}},
    CustomEvent:class {},
  });
  window.StarFunnel.track('program_view',{program:'weekly'});
  window.StarFunnel.track('registration_start',{program:'weekly',kind:'dropin'});
  window.StarFunnel.track('submission_accepted',{program:'contact',kind:'inquiry'});
  window.StarFunnel.track('submission_accepted',{program:'camp',kind:'unknown'});
  assert.equal(calls.length,0);
  window.StarFunnel.track('submission_accepted',{program:'weekly',kind:'pass4',email:'private@example.invalid',reference:'SS-PRIVATE'});
  window.StarFunnel.track('submission_accepted',{program:'camp',kind:'week'});
  assert.deepEqual(JSON.parse(JSON.stringify(calls)),[
    ['event','registration_submission_accepted',{send_to:'G-RP4ZF0M5LN',program:'weekly',booking_type:'pass4'}],
    ['event','registration_submission_accepted',{send_to:'G-RP4ZF0M5LN',program:'camp',booking_type:'week'}],
  ]);
  window.gtag=()=>{throw new Error('Analytics unavailable');};
  assert.doesNotThrow(()=>window.StarFunnel.track('submission_accepted',{program:'camp',kind:'dropin'}));
});

test('winter camp clicks and first form interaction send only the selected week',()=>{
  const fs=require('node:fs'),vm=require('node:vm');
  const code=fs.readFileSync(require.resolve('../registration-funnel.js'),'utf8');
  const calls=[];
  function open(file,form) {
    const handlers={};
    vm.runInNewContext(code,{
      window:{gtag:(...args)=>calls.push(args),dispatchEvent(){}},
      location:{pathname:'/'+file,origin:'https://starsoccer.ca'},
      document:{readyState:'complete',addEventListener:(key,fn)=>handlers[key]=fn,querySelector:()=>form},
      CustomEvent:class {},URL
    });
    return handlers;
  }
  const {click}=open('camps.html',null);
  for(const url of ['https://example.com/boxing-camp-registration.html','https://starsoccer.ca/contact.html','https://starsoccer.ca/christmas-camp-registration.html?kind=dropin','https://starsoccer.ca/boxing-camp-registration.html']) {
    click({target:{closest:()=>({href:url})}});
  }
  const handlers={};
  open('boxing-camp-registration.html',{addEventListener:(key,fn)=>handlers[key]=fn});
  handlers.input();handlers.change();handlers.submit();
  assert.deepEqual(JSON.parse(JSON.stringify(calls)),[
    ['event','winter_camp_signup_click',{send_to:'G-RP4ZF0M5LN',camp_week:'christmas'}],
    ['event','winter_camp_signup_click',{send_to:'G-RP4ZF0M5LN',camp_week:'boxing'}],
    ['event','winter_camp_form_start',{send_to:'G-RP4ZF0M5LN',camp_week:'boxing'}]
  ]);
});

test('winter camp Pixel records page views and accepted submissions without form data', async () => {
  const { readFileSync } = require('node:fs');
  const { runInNewContext } = require('node:vm');
  const code = readFileSync(require.resolve('../registration-funnel.js'), 'utf8');

  for (const file of ['camps.html', 'christmas-camp-registration.html', 'boxing-camp-registration.html', 'programs.html']) {
    const scripts = [];
    const window = { dispatchEvent() {} };
    runInNewContext(code, {
      window,
      location: { pathname: '/' + file },
      document: {
        readyState: 'complete',
        addEventListener() {},
        querySelector: () => null,
        createElement: () => ({}),
        head: { append: script => scripts.push(script.src) },
      },
      CustomEvent: class {},
    });

    await window.StarFunnel.track('registration_start', { program: 'camp', kind: 'week' });
    await window.StarFunnel.track('submission_accepted', { program: 'weekly', kind: 'week' });
    if (file === 'programs.html') {
      assert.deepEqual(scripts, []);
      assert.equal(window.fbq, undefined);
      continue;
    }

    const id = '2265915340941446';
    assert.deepEqual(scripts, ['https://connect.facebook.net/en_US/fbevents.js']);
    assert.deepEqual(JSON.parse(JSON.stringify(window.fbq.queue)), [
      ['set', 'autoConfig', false, id],
      ['init', id],
      ['trackSingle', id, 'PageView'],
    ]);
    if (file !== 'camps.html') {
      await window.StarFunnel.track('submission_accepted', {
        program: 'camp',
        kind: 'week',
        email: 'private@example.invalid',
        name: 'Private child',
        reference: 'SS-PRIVATE',
      });
      assert.deepEqual(JSON.parse(JSON.stringify(window.fbq.queue.at(-1))), [
        'trackSingle', id, 'CompleteRegistration',
      ]);
    }
  }
});

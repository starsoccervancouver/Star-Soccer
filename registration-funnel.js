/* Anonymous integration hooks and Google Analytics for accepted registrations and coaching inquiries.
 * Form-service acceptance must never be reported as a confirmed booking. */
(function(root){
  'use strict';
  function event(name,detail={}){
    if(!['program_view','registration_start','submission_accepted'].includes(name)||!['weekly','camp','private','contact'].includes(detail.program))return null;
    const value={event:name,program:detail.program};
    if(['dropin','pass4','week','inquiry'].includes(detail.kind))value.kind=detail.kind;
    return Object.freeze(value);
  }
  if(typeof module!=='undefined'&&module.exports){module.exports={event};return;}
  const queue=[];
  const metaPixelId = '2265915340941446';
  let campPixel;
  let isWinterRegistration = false;
  function startCampPixel() {
    if (root.fbq) {
      campPixel = root.fbq;
    } else {
      campPixel = function (...args) {
        if (campPixel.callMethod) campPixel.callMethod(...args);
        else campPixel.queue.push(args);
      };
      campPixel.queue = [];
      campPixel.push = campPixel;
      campPixel.loaded = true;
      campPixel.version = '2.0';
      root.fbq = campPixel;
      root._fbq ||= campPixel;
      const script = document.createElement('script');
      script.async = true;
      script.src = 'https://connect.facebook.net/en_US/fbevents.js';
      document.head.append(script);
    }
    campPixel('set', 'autoConfig', false, metaPixelId);
    campPixel('init', metaPixelId);
    campPixel('trackSingle', metaPixelId, 'PageView');
  }
  async function track(name,detail){
    const value=event(name,detail);
    if(!value)return;
    queue.push(value);
    if(queue.length>100)queue.shift();
    root.dispatchEvent(new CustomEvent('starsoccer:funnel',{detail:value}));
    if(value.event!=='submission_accepted')return;

    if (campPixel && isWinterRegistration && value.program === 'camp' && ['week', 'dropin'].includes(value.kind)) {
      try { campPixel('trackSingle', metaPixelId, 'CompleteRegistration'); } catch {}
    }

    // Measurement errors must not affect the form's accepted state.
    try {
      if(value.program==='private' && value.kind==='inquiry'){
        const parameters={send_to:'G-RP4ZF0M5LN'};
        const ref=detail.reference;
        if(typeof ref==='string' && /^SS-INQUIRY-(?:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|[a-z0-9]{8,16}-[a-z0-9]{5,16})$/i.test(ref)) {
          try {
            const input=new TextEncoder().encode('private-inquiry-v1:'+ref.toUpperCase());
            const digest=await root.crypto.subtle.digest('SHA-256',input);
            parameters.inquiry_match_key='iq_'+Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
          } catch { /* Ordinary inquiry counts still work without a join key. */ }
        }
        root.gtag?.('event','private_inquiry_accepted',parameters);
        return;
      }
      if(!['weekly','camp'].includes(value.program)||!['dropin','pass4','week'].includes(value.kind))return;
      root.gtag?.('event','registration_submission_accepted',{
        send_to:'G-RP4ZF0M5LN',program:value.program,booking_type:value.kind
      });
    } catch {}
  }
  root.StarFunnel=Object.freeze({track,events:()=>queue.slice()});
  const winterWeeks = new Map([
    ['christmas-camp-registration.html', 'christmas'],
    ['boxing-camp-registration.html', 'boxing']
  ]);
  function winterEvent(name, week) {
    try { root.gtag?.('event', name, {send_to:'G-RP4ZF0M5LN',camp_week:week}); } catch {}
  }
  function trackCampLink(event) {
    const link = event.target.closest?.('a[href]');
    if (!link) return;
    const target = new URL(link.href);
    if (target.origin !== location.origin) return;
    const week = winterWeeks.get(target.pathname.slice(1));
    if (week) winterEvent('winter_camp_signup_click', week);
  }
  function setup(){
    const file=location.pathname.split('/').pop();
    const program=({'programs.html':'weekly','registration.html':'weekly','camps.html':'camp','christmas-camp-registration.html':'camp','boxing-camp-registration.html':'camp','school-day-off-camp-registration.html':'camp','program-private-small-group.html':'private','private-coaching-inquiry.html':'private','small-group-training-inquiry.html':'private','goalkeeping-inquiry.html':'private','contact.html':'contact'})[file];
    if(!program)return;
    isWinterRegistration = winterWeeks.has(file);
    if (file === 'camps.html' || isWinterRegistration) {
      try { startCampPixel(); } catch { campPixel = undefined; }
    }
    track('program_view',{program});
    if(file==='camps.html') document.addEventListener('click',trackCampLink);
    const form=document.querySelector('#training-registration,#camp-registration,#private-inquiry,form[data-inquiry]');if(!form)return;
    let started=false;const start=()=>{if(!started){started=true;track('registration_start',{program});
      const week=winterWeeks.get(file);
      if(week) winterEvent('winter_camp_form_start',week);}};
    form.addEventListener('input',start);form.addEventListener('change',start);form.addEventListener('submit',start);
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',setup,{once:true});else setup();
})(typeof window!=='undefined'?window:globalThis);

/* School Day Off Camps, February 11–12, 2027. Public registration; no payment collected. */
(function(root){
  'use strict';
  const T=typeof module!=='undefined'&&module.exports?require('./training.js'):root.StarTraining;
  const dates=Object.freeze(['2027-02-11','2027-02-12']);
  const slots=Object.freeze({am:Object.freeze({label:'Morning',time:'9 AM–noon'}),pm:Object.freeze({label:'Afternoon',time:'12:30–3:30 PM'})});
  const choice=(id,label,days,slot,price,kind)=>Object.freeze({id,label,dates:Object.freeze(days),slot,price,kind});
  const options=Object.freeze([
    choice('package-am','Two mornings',dates,'am',100,'package'),
    choice('package-pm','Two afternoons',dates,'pm',100,'package'),
    choice('package-full','Two full days',dates,'both',170,'package'),
    ...dates.flatMap((day,i)=>['am','pm'].map(slot=>choice('dropin-'+(i+11)+'-'+slot,'Feb '+(i+11)+' · '+slots[slot].label,[day],slot,60,'dropin')))
  ]);
  function quote(id,age,now=new Date()){
    const option=options.find(o=>o.id===id);
    if(!option)throw Error('Choose a camp option.');
    if(!/^\d{1,2}$/.test(String(age))||Number(age)<5||Number(age)>14)throw Error('Enter a whole-number age from 5 to 14.');
    const selected=option.slot==='both'?['am','pm']:[option.slot];
    // Vancouver remains on UTC−07 in February 2027; a fixed offset also
    // handles browser installations with older time zone databases.
    if(!Number.isFinite(now.getTime())||option.dates.some(day=>now.getTime()>=Date.parse(day+'T'+(selected[0]==='am'?'09:00':'12:30')+':00-07:00')))throw Error('This option has already started. Choose an upcoming session.');
    const sessions=option.dates.flatMap(day=>selected.map(slot=>({key:'school-day-off-'+slot+':'+day,date:day,slot,time:slots[slot].time})));
    return {...option,sessions,time:option.slot==='both'?'9 AM–3:30 PM (supervised lunch noon–12:30)':slots[option.slot].time,location:'Kitsilano Turf'};
  }
  function fields(q,reference,familyReference,count){
    return {'Registration version':'SS-SCHOOL-DAY-OFF-V1','Camp ID':'school-day-off-2027-02','Camp':'School Day Off Camps',
      'Training':'School Day Off Camps · '+q.time,'Booking type':q.label,'Camp booking kind':q.kind,'Camp slot':q.slot,
      'Covered dates':q.dates.join(', '),'Camp session keys':q.sessions.map(s=>s.key).join('; '),'Location':q.location,
      'Price CAD':String(q.price),'Time zone':'America/Vancouver','Client reference':reference,'Family reference':familyReference,
      'Family players':String(count),'Payment status':'No payment collected; coaching team to confirm availability and payment instructions',
      '_subject':'Star Soccer camp registration | School Day Off Camps | '+reference,'_url':'https://starsoccer.ca/school-day-off-camp-registration.html'};
  }
  const api=Object.freeze({options,quote,fields});root.StarSchoolDayOffCamp=api;
  if(typeof module!=='undefined'&&module.exports){module.exports=api;return;}
  const form=document.getElementById('camp-registration'),select=form?.elements.namedItem('Booking option');
  const F=root.StarFamilyRegistration,service=root.StarFormService,recovery=root.StarFormRecovery;
  if(!form||!select||!T||!F||!service||!recovery)return;
  const submit=form.querySelector('[type="submit"]'),status=document.getElementById('camp-status'),receipt=document.getElementById('camp-receipt'),closed=document.getElementById('day-camp-closed');
  const total=document.querySelector('[data-camp-total]'),summary=document.querySelector('[data-school-camp-summary]'),datesText=document.querySelector('[data-school-camp-dates]');
  let family,busy=false,finished=false,retryAt=0;
  function show(message,error=false){status.hidden=false;status.textContent=message;status.classList.toggle('is-error',error);status.setAttribute('role',error?'alert':'status');}
  function update(){
    if(busy||finished||family?.players().some(p=>['accepted','unconfirmed'].includes(p.state)))return;
    for(const opt of select.options){
      if(!opt.value)continue;
      try{quote(opt.value,5);opt.disabled=false;}catch{opt.disabled=true;}
    }
    const available=[...select.options].filter(o=>o.value&&!o.disabled);
    if(!available.length){form.hidden=true;closed.hidden=false;return;}
    if(select.selectedOptions[0]?.disabled)select.value=available[0].value;
    try{
      const q=quote(select.value,5),count=family?.count()||1;
      total.textContent=T.money(q.price*count)+' CAD';summary.textContent=q.label+' · '+q.time+' · '+count+(count===1?' player':' players');
      datesText.textContent=q.dates.map(T.prettyDate).join(' · ');
      submit.disabled=Date.now()<retryAt;submit.textContent='Register for camp';
    }catch{total.textContent='Choose an option';summary.textContent='Select a package or drop-in.';datesText.textContent='';submit.disabled=true;}
  }
  family=F.mount(form,{minAge:5,maxAge:14,onChange:update});
  select.addEventListener('change',update);root.addEventListener('pageshow',update);root.setInterval(update,30000);update();
  const params=new URLSearchParams(root.location.search);
  if(options.some(o=>o.id===params.get('option')&&[...select.options].some(el=>el.value===o.id&&!el.disabled)))select.value=params.get('option');
  update();
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if(busy||finished||Date.now()<retryAt||family.players().some(p=>['accepted','unconfirmed'].includes(p.state)))return;
    if(!family.validate())return;
    const players=family.players();
    let q;try{q=quote(select.value,players[0].age);players.forEach(p=>quote(select.value,p.age));}catch(error){show(error.message,true);update();return;}
    if(form.elements.namedItem('_honey').value){show('Unable to submit. Please contact our team.',true);return;}
    const familyReference=F.reference('SS-FAMILY-'),base=new FormData(form);
    const requests=players.map(player=>{
      const data=new FormData();base.forEach((value,key)=>data.append(key,value));
      const ref=family.reference(player.key,'SS-CAMP-');
      Object.entries(fields(q,ref,familyReference,players.length)).forEach(([key,value])=>data.set(key,value));
      data.set('Player name',player.name);data.set('Player age',player.age);data.set('Notes',player.notes);data.set('Previously attended Star Soccer',player.history);
      data.set('Referral source',T.referralSource(form.elements.namedItem('Referral source').value));
      root.StarCampaignSource?.append(data);return {player,data};
    });
    const recover=document.getElementById('camp-recovery');
    async function send(){
      if(busy)return;
      if(Date.now()<retryAt){show('Please wait '+Math.ceil((retryAt-Date.now())/1000)+' seconds before retrying.',true);return;}
      // Check the actual dates again on retries, even with an unchanged snapshot.
      try{players.forEach(p=>quote(q.id,p.age));}catch(error){show(error.message,true);return;}
      busy=true;family.lock();submit.disabled=true;form.setAttribute('aria-busy','true');recover.hidden=true;
      try{
        for(const {player,data} of requests){
          if(family.players().find(p=>p.key===player.key).state==='accepted')continue;
          show('Submitting registration…');family.setState(player.key,'pending');
          const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),20000);
          try{
            const {response,body}=await service.submit(form,data,{signal:controller.signal});
            if(!T.accepted(response,body)){
              if(F.rejected(response,body)){family.setState(player.key,'rejected');retryAt=F.retryAfter(response);}
              else family.setState(player.key,'unconfirmed');
              throw Error('Submission not confirmed');
            }
            family.setState(player.key,'accepted');root.StarFunnel?.track('submission_accepted',{program:'camp',kind:q.kind==='package'?'week':'dropin'});
          }catch(error){if(family.players().find(p=>p.key===player.key).state==='pending')family.setState(player.key,'unconfirmed');throw error;}
          finally{clearTimeout(timer);}
        }
        finished=true;form.hidden=true;receipt.hidden=false;receipt.replaceChildren();
        const h=document.createElement('h2'),p=document.createElement('p'),details=document.createElement('p');
        h.textContent='Camp registration submitted';
        p.textContent='We’ll check availability and email your confirmation with payment instructions. Form submission alone does not reserve a place.';
        details.textContent=q.label+' · '+q.dates.map(T.prettyDate).join(' and ')+' · '+q.time+' · Kitsilano Turf · '+T.money(q.price*players.length)+' CAD total · Reference: '+familyReference;
        receipt.append(h,p,details);receipt.focus();
      }catch{
        const states=family.players(),canRetry=family.canRetry(),editable=family.unlock();
        show(states.map((p,i)=>'Player '+(i+1)+': '+({accepted:'submitted',rejected:'not accepted',unconfirmed:'delivery uncertain',pending:'not sent'})[p.state]).join('. ')+'. '+(canRetry?'Retry only remaining players.':editable?'Your entries are retained. Try again after any indicated wait.':'Contact us to check receipt before submitting again.'),true);
        recover.hidden=false;recover.replaceChildren();
        recovery.show(recover,{email:T.catalog.email,subject:'Check School Day Off Camps registration | '+familyReference,requests:requests.map(p=>p.data),states,reference:familyReference});
        if(canRetry){const button=document.createElement('button');button.type='button';button.className='button registration-retry';button.textContent='Retry remaining players';button.addEventListener('click',send);recover.prepend(button);}
        submit.disabled=!editable||Date.now()<retryAt;
      }finally{busy=false;form.removeAttribute('aria-busy');}
    }
    await send();
  });
})(typeof window!=='undefined'?window:globalThis);

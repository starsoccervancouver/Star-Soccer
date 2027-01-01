/* Intake checks every dated camp slot before emailing a confirmation. */
(()=>{
  'use strict';
  const T=window.StarTraining,C=window.StarWinterCamps,form=document.querySelector('#camp-registration');if(!T||!C||!form)return;
  // Week 2 ended at 3:30 PM Vancouver time, January 1, 2027 (UTC−07).
  // The archived page is closed even without JavaScript; historical fixtures
  // still exercise the original intake before its end, with no live submissions.
  const closed=document.querySelector('#camp-closed'),panel=document.querySelector('#camp-booking'),quotePanel=document.querySelector('#camp-quote');
  if(closed){
    if(Date.now()>=Date.parse('2027-01-01T22:30:00Z')){
      panel.remove();quotePanel.remove();return;
    }
    closed.remove();panel.hidden=false;quotePanel.hidden=false;
  }
  const week=form.dataset.campWeek,slot=form.elements.namedItem('Daily session'),age=form.elements.namedItem('Player age');
  const submit=form.querySelector('[type="submit"]'),feedback=document.querySelector('#camp-status'),receipt=document.querySelector('#camp-receipt'),summary=document.querySelector('#camp-quote'),datesList=document.querySelector('#camp-dates');
  const params=new URLSearchParams(location.search);let busy=false,reference='',family=null,retryAllowedAt=0;
  function waitingToRetry(){const seconds=Math.ceil((retryAllowedAt-Date.now())/1000);if(seconds<=0)return false;status('The form service asked us to wait. Try again in '+seconds+' seconds.',true);return true;}
  const days=form.querySelector('[data-camp-day-picker]'),dayGrid=form.querySelector('[data-camp-day-grid]');
  const kindInputs=[...form.querySelectorAll('[name="Booking option"]')];
  const saving=document.createElement('div');saving.className='camp-package-saving';saving.hidden=true;saving.setAttribute('role','status');
  const savingText=document.createElement('p'),switchPackage=document.createElement('button');switchPackage.type='button';switchPackage.className='button button-ghost';switchPackage.textContent='Switch to full week';saving.append(savingText,switchPackage);days.after(saving);
  switchPackage.addEventListener('click',()=>{kindInputs.find(el=>el.value==='week').checked=true;reference='';update();kindInputs.find(el=>el.value==='week').focus();});
  function restore(input,key){const value=params.get(key);if([...input.options].some(o=>o.value===value))input.value=value;}
  restore(slot,'slot');
  if(params.get('kind')==='dropin')kindInputs.find(el=>el.value==='dropin').checked=true;
  function kind(){return kindInputs.find(el=>el.checked).value;}
  C.dates(week).forEach(date=>{
    const label=document.createElement('label');label.className='camp-day';
    const input=document.createElement('input');input.type='checkbox';input.name='Camp days';input.value=date;
    const text=document.createElement('span');
    const weekday=document.createElement('b');weekday.textContent=new Intl.DateTimeFormat('en-CA',{timeZone:'UTC',weekday:'short'}).format(T.isoDate(date));
    const day=document.createElement('span');day.textContent=String(T.isoDate(date).getUTCDate());
    text.append(weekday,day);
    const price=document.createElement('small');
    label.append(input,text,price);dayGrid.append(label);
  });
  function value(){return {week,kind:kind(),slot:slot.value,age:age.value,dates:[...dayGrid.querySelectorAll('input:checked')].map(el=>el.value)};}
  function status(message,error=false){feedback.hidden=false;feedback.textContent=message;feedback.classList.toggle('is-error',error);feedback.setAttribute('role',error?'alert':'status');}
  function update(){
    saving.hidden=true;
    const dropin=kind()==='dropin';days.hidden=!dropin;
    document.body.classList.toggle('camp-dropin-mode',dropin);
    const fullDay=slot.value==='both',sessionTime=C.selectedSlots(slot.value).map(session=>session.time).join(' & ');
    const slotPrice=C.catalog.dropInPrice,dayPrice=slotPrice*(fullDay?2:1);
    const dayRate=T.money(dayPrice)+(fullDay?' per day for both sessions':' per 3-hour session');
    days.querySelector('p').textContent=dayRate+'.';
    form.querySelector('[data-quick-camp-time]').textContent=sessionTime+(fullDay?' · Supervised lunch included':'');
    summary.querySelector('[data-camp-time]').textContent=sessionTime;
    summary.querySelector('[data-camp-lunch]').textContent=fullDay?'Supervised lunch included, noon–12:30. Bring a packed lunch.':'Lunch supervision is included when a player books both daily sessions.';
    dayGrid.querySelectorAll('input').forEach(el=>{
      el.setAttribute('aria-label',T.prettyDate(el.value)+' · '+T.money(dayPrice)+' for '+(fullDay?'both sessions':'one session'));
      el.closest('label').querySelector('small').textContent=T.money(dayPrice);
      try{C.quoteRegistration({week,kind:'dropin',slot:slot.value,date:el.value,age:C.catalog.minAge});el.disabled=false;}catch{el.disabled=true;el.checked=false;}
    });
    const playerCount=family?.count()||1;
    form.querySelector('[data-camp-price-unit]').textContent=playerCount>1?'total for '+playerCount+' players':dropin?'per player':'per player / week';
    datesList.replaceChildren();
    try{
      const q=C.quoteRegistration({...value(),age:C.catalog.minAge});summary.querySelector('[data-camp-price]').textContent=T.money(q.price*playerCount)+' CAD';form.querySelector('[data-camp-total]').textContent=T.money(q.price*playerCount)+' CAD';
      const alternative=C.packageAlternative({...value(),age:C.catalog.minAge});
      if(alternative){saving.hidden=false;savingText.textContent='Save '+T.money(alternative.savings)+' per player with the full-week package: '+T.money(alternative.price)+' CAD for all five days'+(C.getWeek(week).freeDate?', including Christmas Day at no extra charge.':'.');}
      const comparisonPrice=q.separatePrice??q.standardPrice,packageSaving=comparisonPrice===null?0:comparisonPrice-q.price;
      form.querySelector('[data-camp-comparison]').textContent=q.separatePrice===null?'':'Booked separately';
      form.querySelector('[data-camp-standard]').setAttribute('aria-label',q.separatePrice===null?'Standard package price':'Morning and afternoon weekly packages booked separately');
      form.querySelector('[data-camp-standard]').textContent=comparisonPrice===null?'':T.money(comparisonPrice*playerCount);
      form.querySelector('[data-camp-saving]').textContent=comparisonPrice===null?'':T.money(packageSaving*playerCount);
      form.querySelector('[data-camp-discount]').hidden=dropin;
      const info=document.querySelector('[data-camp-info]');
      if(info){
        info.hidden=false;
        info.querySelector('[data-camp-info-price]').textContent=T.money(q.price*playerCount)+' CAD';
        info.querySelector('[data-camp-info-package]').textContent=q.label+(playerCount>1?' · '+playerCount+' players':'');
        info.querySelector('[data-camp-info-savings]').textContent=dropin?q.sessions.length+' sessions × '+T.money(slotPrice):(q.separatePrice===null?'Standard ':'Morning + afternoon separately: ')+T.money(comparisonPrice*playerCount)+' · Save '+T.money(packageSaving*playerCount);
      }
      q.dates.forEach(d=>{const li=document.createElement('li');li.textContent=T.prettyDate(d)+' · '+q.time;datesList.append(li);});
      summary.querySelector('[data-camp-payment]').textContent=T.paymentInstructions(playerCount);
      submit.disabled=false;
      feedback.hidden=true;
    }catch(error){
      form.querySelector('[data-camp-discount]').hidden=true;
      const info=document.querySelector('[data-camp-info]');
      if(info){
        info.hidden=!dropin;
        if(dropin){
          info.querySelector('[data-camp-info-price]').textContent='Choose days';
          info.querySelector('[data-camp-info-package]').textContent='Your total covers only the days you choose.';
          info.querySelector('[data-camp-info-savings]').textContent=dayRate;
        }
      }
      summary.querySelector('[data-camp-price]').textContent='Choose a valid option';form.querySelector('[data-camp-total]').textContent='Choose a valid date and option';
      summary.querySelector('[data-camp-payment]').textContent='The coaching team confirms places before payment.';
      submit.disabled=true;
      if(dropin){
        form.querySelector('[data-camp-total]').textContent='Choose days';
        summary.querySelector('[data-camp-price]').textContent='Choose days';
        const li=document.createElement('li');li.textContent='Choose one or more days to see your dates and total.';datesList.append(li);
      }
    }
  }
  slot.addEventListener('change',update);
  kindInputs.forEach(input=>input.addEventListener('change',()=>{reference='';update();}));
  dayGrid.addEventListener('change',()=>{reference='';update();});
  slot.addEventListener('change',()=>{reference='';});
  family=window.StarFamilyRegistration.mount(form,{minAge:C.catalog.minAge,maxAge:C.catalog.maxAge,onChange:update});
  form.addEventListener('input',e=>{if(e.target.setCustomValidity)e.target.setCustomValidity('');});update();
  function receiptText(q){return ['Star Soccer winter camp registration request','Family reference: '+reference,...family.players().map((p,i)=>'Player '+(i+1)+' reference: '+p.reference),'Camp: '+q.weekName,'Option: '+q.label,'Dates: '+q.dates.map(T.prettyDate).join('; '),'Time: '+q.time,'Location: Kitsilano Turf','Ages: 5–14','Players: '+family.count(),'Total for all players: '+T.money(q.price*family.count())+' CAD',q.lunch?'Supervised lunch: noon–12:30 included. Bring a packed lunch.':'', 'A place is confirmed by the coaching team; form-service acceptance is not a reservation.',T.paymentInstructions(family.count())].filter(Boolean).join('\n');}
  function showReceipt(q){
    receipt.hidden=false;receipt.replaceChildren();
    const h=document.createElement('h2');h.textContent='Camp registration submitted';
    const lead=document.createElement('p');lead.textContent='Your request was submitted. We’ll check space and email your confirmation with payment instructions. Your place is confirmed by the coaching team. If a session is full, we’ll email you about the waitlist.';
    const details=document.createElement('pre');details.className='camp-receipt-details';details.textContent=receiptText(q);
    const actions=document.createElement('div');actions.className='flow-actions';
    const print=document.createElement('button');print.type='button';print.className='button';print.textContent='Print / save details';print.addEventListener('click',()=>window.print());
    const download=document.createElement('button');download.type='button';download.className='button button-ghost';download.textContent='Download camp & payment details';download.addEventListener('click',()=>{const url=URL.createObjectURL(new Blob([receiptText(q)],{type:'text/plain;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download='star-soccer-'+reference+'.txt';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);});
    const email=document.createElement('a');email.className='flow-text-link';email.href='mailto:'+T.catalog.email;email.textContent='Contact the coaching team';
    actions.append(print,download);receipt.append(h,lead,details,actions,email);receipt.tabIndex=-1;receipt.focus();
  }
  form.addEventListener('submit',async event=>{
    event.preventDefault();if(busy||family.players().some(p=>p.state==='accepted')||waitingToRetry())return;
    form.querySelectorAll('input[type="text"][required]').forEach(el=>el.setCustomValidity(el.value.trim()?'':'Please enter a value.'));
    update();if(!family.validate())return;
    let q;try{q=C.quoteRegistration(value());}catch(error){status(error.message,true);return;}
    if(form.elements.namedItem('_honey').value){status('Unable to send. Please email the coaching team.',true);return;}
    const players=family.players();
    try{players.forEach(player=>C.quoteRegistration({...value(),age:player.age}));}catch(error){status(error.message,true);return;}
    if(!reference)reference=window.StarFamilyRegistration.reference('SS-FAMILY-');
    const data=new FormData(form);const fields={'_subject':'Star Soccer winter camp request | '+q.weekName,'_template':'table','_captcha':'false','_replyto':data.get('email'),'Training':'Winter camps · '+q.weekName+' · '+q.time,'Booking type':q.label,'Covered dates':q.dates.join(', '),'Camp session keys':q.sessions.map(s=>s.key).join('; '),'Location':q.location,'Price CAD':String(q.price),'Lunch supervision':q.lunch?'Included noon–12:30':'Not required for one daily session','Client reference':reference,'Catalog version':C.catalog.version};
    fields._subject='Star Soccer camp registration | '+q.weekName+' | '+reference;
    fields._url='https://starsoccer.ca/'+location.pathname.split('/').pop();
    // Older intake workers must review the revised Dec. 25 quotes instead of applying the old giveaway.
    const revisedDropIn=q.dates.includes(C.getWeek(week).freeDate);
    fields['Registration version']=q.kind==='week'?'SS-CAMP-V2':revisedDropIn?'SS-CAMP-DROPIN-V2':'SS-CAMP-DROPIN-V1';
    fields['Camp week ID']=q.week;fields['Camp slot']=q.slot;fields['Camp booking kind']=q.kind;
    Object.entries(fields).forEach(([k,v])=>data.set(k,v));data.set('Camp week',q.weekName);data.set('Referral source',T.referralSource(form.elements.namedItem('Referral source').value));
    window.StarCampaignSource?.append(data);
    const payloads=players.map(player=>{
      const snapshot=new FormData();data.forEach((value,key)=>snapshot.append(key,value));
      const playerRef=family.reference(player.key,'SS-CAMP-');
      snapshot.set('Player name',player.name);snapshot.set('Player age',player.age);snapshot.set('Notes',player.notes);snapshot.set('Previously attended Star Soccer',player.history);
      snapshot.set('Client reference',playerRef);snapshot.set('Family reference',reference);snapshot.set('Family players',String(players.length));
      snapshot.set('Payment status','Instructions in confirmation email; no payment collected');
      snapshot.set('_subject','Star Soccer camp registration | '+q.weekName+' | '+playerRef);
      return {player,data:snapshot};
    });
    async function sendRegistration(){
    if(busy||waitingToRetry())return;
    busy=true;submit.disabled=true;document.querySelector('.registration-retry')?.setAttribute('disabled','');form.setAttribute('aria-busy','true');family.lock();
    try{
      for(const [index,{player,data}] of payloads.entries()){
        if(family.players().find(p=>p.key===player.key).state==='accepted')continue;
        status('Sending player '+(index+1)+' of '+players.length+'…');
        family.setState(player.key,'pending');
        const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),20000);
        try{
          const {response,body}=await window.StarFormService.submit(form,data,{signal:controller.signal});
          if(!T.accepted(response,body)){
            if(window.StarFamilyRegistration.rejected(response,body)){family.setState(player.key,'rejected');retryAllowedAt=window.StarFamilyRegistration.retryAfter(response);}
            else family.setState(player.key,'unconfirmed');
            throw new Error('This player’s request was not confirmed.');
          }
          family.setState(player.key,'accepted');window.StarFunnel?.track('submission_accepted',{program:'camp',kind:q.kind});
        }catch(error){if(family.players().find(p=>p.key===player.key).state==='pending')family.setState(player.key,'unconfirmed');throw error;}
        finally{clearTimeout(timer);}
      }
      form.hidden=true;summary.hidden=true;feedback.hidden=true;showReceipt(q);document.querySelector('.registration-recovery')?.setAttribute('hidden','');
    }catch(error){
      const remainingRetry=family.canRetry(),editable=family.unlock();busy=!editable&&!remainingRetry;submit.disabled=!editable;
      const outcome=family.players().map((p,i)=>'Player '+(i+1)+': '+({accepted:'submitted',rejected:'not accepted',unconfirmed:'delivery uncertain',pending:'not sent'})[p.state]+(p.reference?' ('+p.reference+')':'')).join('. ');
      status(outcome+'. '+(remainingRetry?'Retry only the remaining players using the original details below.':editable?'Your entries are still here; you can retry.':'Sending has stopped to avoid duplicates. Email the team to check these references before registering again.'),true);
      let recovery=form.querySelector('.registration-recovery');if(!recovery){recovery=document.createElement('div');recovery.className='registration-recovery';feedback.after(recovery);}recovery.hidden=false;recovery.replaceChildren();
      if(remainingRetry){const retry=document.createElement('button');retry.type='button';retry.className='button registration-retry';retry.textContent='Retry remaining players';retry.addEventListener('click',sendRegistration);recovery.append(retry);}
      const link=document.createElement('a');link.className='flow-text-link';link.textContent='Check this family registration';link.href='mailto:'+T.catalog.email+'?subject='+encodeURIComponent('Check camp registration | '+reference)+'&body='+encodeURIComponent(outcome);
      if(window.StarFormRecovery)window.StarFormRecovery.show(recovery,{email:T.catalog.email,subject:'Check camp registration | '+reference,requests:payloads.map(p=>p.data),states:family.players(),reference});else recovery.append(link);
    }finally{form.removeAttribute('aria-busy');}
    }
    await sendRegistration();
  });
})();

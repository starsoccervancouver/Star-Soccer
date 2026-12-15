// Independent owner workspace. Draft content and preview HTML live in memory.
(() => {
  'use strict';
  const make = (tag,cls='',text='')=>{
    const el = document.createElement(tag);
    el.className = cls;
    el.textContent = text;
    return el;
  };
  const button = (text,fn,cls='secondary')=>{
    const el = make('button',cls,text);
    el.type = 'button';
    el.onclick = fn;
    return el;
  };
  const stamp = date => new Date(date+'T12:00:00Z');
  const day = new Intl.DateTimeFormat('en-CA',{timeZone:'UTC',month:'short',day:'numeric',weekday:'short'});
  const short = date=>day.format(stamp(date));
  const rangeLabel = dates=>{
    const first = dates[0], last = dates.at(-1);
    if (first===last) return short(first)+', '+first.slice(0,4);
    const range = new Intl.DateTimeFormat('en-CA',{timeZone:'UTC',month:'short',day:'numeric',year:'numeric'});
    return range.formatRange?.(stamp(first),stamp(last)) || [first,last].join(' – ');
  };
  const currency = cents=>'C$'+(cents/100).toFixed(2);
  const changed = p=>p.publishedVersion && p.publishedVersion!==p.version;
  const state = p=>changed(p)?'Unpublished edits':p.publishedVersion?'Published':p.everPublished?'Unpublished':'Draft';
  const ref = p=>({id:p.id,expectedVersion:p.version});
  const errorText = e=>({
    INVALID_PROGRAMME:'Check the camp details and local times. A clock change can make a time invalid.',
    INVALID_SESSION:'Check that each session has a valid start and end in the selected time zone.',
    PROGRAMME_CHANGED:'Someone changed this camp. Close and reopen it to see the latest version.',
    PROGRAMME_NOT_FOUND:'This camp is unavailable. Close and refresh your list.',
    PROGRAMME_REQUEST_REUSED:'These details changed. Reopen the latest camp before saving.',
    PROGRAMME_EXISTS:'A matching camp exists. Review it in Camps before creating another.',
    PROGRAMME_BOOKED:'Players have confirmed places. Keep the same schedule and venue, enough places and an age range that includes everyone.',
    REGISTRATION_CONFLICT:'The details conflict with another registration. Refresh and check with the guardian.',
    REGISTRATION_UNAVAILABLE:'This place is no longer available. Refresh to check the capacity and published dates.',
    REGISTRATION_NOT_FOUND:'This request has changed. Refresh to see the current list.',
    CONFIRMATION_NOT_FOUND:'The confirmation draft isn’t available. Refresh registrations to check its status.',
    CONFIRMATION_PENDING:'The draft isn’t ready. Refresh registrations and tap Retry draft.',
    INVALID_PAYMENT:'Check the amount and payment method.',
    INVALID_VOID_REASON:'Enter a reason of up to 200 characters on one line.',
    PAYMENT_CHANGED:'This booking has changed. Check the latest balance before recording another payment.',
    PAYMENT_EXCEEDS_BALANCE:'The amount exceeds the current balance. Check the payment history.',
    PAYMENT_REQUEST_REUSED:'This payment request has already been used. Check the payment history.',
    PAYMENT_NOT_FOUND:'This booking or payment is unavailable. Refresh registrations.',
    PAYMENT_UNAVAILABLE:'We couldn’t verify this balance. Check the booking before recording a payment.',
    SESSION_CONFLICT:'A session at this venue and time already uses that name. Review your training schedule.'
  })[e.code] || (e.status<500?e.message:'Couldn’t confirm the change. Try the same action again to check it.');
  let panel,dialog,list,notice,ctx,read=0,busy=false,dirty=false,attempt;
  function clear() {
    read++;
    dialog?.close();
    dialog?.replaceChildren();
    dialog?.remove();
    panel?.remove();
    panel = dialog = list = notice = ctx = attempt = null;
    busy = dirty = false;
  }
  function close() {
    if (busy || (dirty&&!confirm('Discard unsaved camp changes?'))) return;
    dirty = false;
    attempt = null;
    dialog.close();
    dialog.replaceChildren();
  }
  function view(heading,body,actions) {
    const head = make('div','camp-heading');
    const title = make('h2','',heading);
    title.id = 'camp-view-title';
    const back = button('Close',close,'secondary camp-close');
    head.append(title,back);
    body.classList.add('camp-content');
    const feedback = make('p','camp-feedback');
    feedback.setAttribute('role','status');
    const bar = make('div','camp-bar');
    bar.append(...actions);
    dialog.replaceChildren(head,body,feedback,bar);
    if (!dialog.open) dialog.showModal();
    body.scrollTop = 0;
    back.focus({preventScroll:true});
  }
  async function action(fn) {
    if (busy) return;
    const current = dialog;
    const feedback = dialog.querySelector('.camp-feedback');
    const controls = [...dialog.querySelectorAll('button,input,select,textarea')].filter(el=>!el.disabled);
    busy = true;
    controls.forEach(el=>el.disabled=true);
    feedback.textContent = 'Checking…';
    try { await fn(); }
    catch(e) {
      if (current===dialog) {
        feedback.textContent = errorText(e);
        if (['PROGRAMME_CHANGED','PROGRAMME_NOT_FOUND','PROGRAMME_EXISTS'].includes(e.code)) refresh();
      }
    } finally {
      if (current===dialog) {
        busy = false;
        controls.forEach(el=>el.disabled=false);
        if (feedback.textContent==='Checking…') feedback.textContent='';
      }
    }
  }
  async function commit(mode,body) {
    const key = JSON.stringify([mode,body]);
    if (attempt?.key!==key) attempt = {key,requestId:crypto.randomUUID()};
    const {programme,replay} = await ctx.api('programmes/'+mode,{...body,requestId:attempt.requestId});
    // A delayed retry can acknowledge an older version. Never use it to
    // overwrite a more recent edit or show a link that was since withdrawn.
    if (replay) {
      const fresh = (await ctx.api('programmes')).programmes.find(item=>item.id===programme.id);
      if (!fresh||fresh.version!==programme.version) throw Object.assign(Error(),{code:'PROGRAMME_CHANGED'});
    }
    attempt = null;
    dirty = false;
    return programme;
  }
  async function showPreview(p) {
    const {html,programme} = await ctx.api('programmes/preview',ref(p));
    const container = make('div','camp-preview');
    const frame = make('iframe');
    frame.title = 'Registration page preview';
    frame.setAttribute('sandbox','allow-same-origin');
    frame.onload = ()=>{
      // The academy link belongs to the public page. Stay inside the editor.
      for (const link of frame.contentDocument?.links||[]) link.onclick = e=>{
        e.preventDefault();
        if (link.getAttribute('href')==='#register') frame.contentDocument.getElementById('register')?.scrollIntoView();
      };
      const form=frame.contentDocument?.querySelector('form');
      if (form) {
        form.querySelector('button').disabled=true;
        form.querySelector('button').textContent='Preview only';
      }
    };
    frame.srcdoc = html;
    container.append(frame);
    const actions = [button('Edit camp',()=>edit(programme))];
    if (p.publishedVersion!==p.version) {
      const note = make('p','camp-hint',p.everPublished
        ?'Publishing updates the same link and training schedule. Assign coaches to new dates.'
        :ctx.data.campRegistrationEnabled?'Publishing opens registration and creates a roster for each date.':
        'Publishing creates a shareable page and training dates. Registration is paused.');
      container.append(note);
      actions.push(button(p.everPublished?'Publish changes':'Publish camp',()=>action(async()=>{
        const result = await commit('publish',ref(p));
        share(result,true);
        notice.textContent = '';
        const before = read;
        await ctx.refresh();
        if (read===before) refresh();
      }),'button confirm'));
    } else actions.push(button('Registration link',()=>share(p),'button confirm'));
    view('Parent preview',container,actions);
  }
  function share(p,justPublished=false) {
    const body = make('div','camp-share');
    const title = make('h3','',changed(p)?'Current published page':p.terms.title);
    const hint = make('p','camp-hint',changed(p)?
      'The link still shows the last published version. Preview and publish your edits to update it.':
      'Use this link for your website’s Register button. '+(ctx.data.campRegistrationEnabled?
        'Confirmed players appear on every camp roster.':'Parents can view the camp. Registration is paused.'));
    const label = make('label','','Registration link');
    const input = make('input');
    input.type = 'url';
    input.value = p.url;
    input.readOnly = true;
    input.onclick = ()=>input.select();
    label.append(input);
    const link = make('a','','Open published page ↗');
    link.href = p.url;
    link.target = '_blank';
    link.rel = 'noreferrer noopener';
    body.append(title,hint,label,link);
    const copy = button('Copy link',async()=>{
      const status = dialog.querySelector('.camp-feedback');
      try {
        await navigator.clipboard.writeText(p.url);
        status.textContent = 'Registration link copied.';
      } catch {
        input.focus(); input.select();
        status.textContent = 'Link selected. Use your device’s Copy command.';
      }
    },'button confirm');
    view(justPublished?'Camp published':'Registration link',body,[button('Unpublish',()=>withdraw(p)),copy]);
  }
  function withdraw(p) {
    const body = make('div','camp-share');
    body.append(make('h3','',p.terms.title),make('p','camp-hint',
      'Anyone opening the link will see that the page is unavailable. Your schedule, coach assignments and draft will stay in Coach Desk.'));
    view('Unpublish this camp?',body,[
      button('Cancel',()=>share(p)),button('Unpublish page',()=>action(async()=>{
        await commit('withdraw',ref(p));
        dialog.close();
        notice.textContent = 'Page unpublished. Training dates are unchanged.';
        await refresh();
      }),'button camp-danger')
    ]);
  }
  function edit(initial=null) {
    const form = make('form','camp-form');
    form.id = 'camp-editor';
    // Only static labels are parsed. Saved values are assigned below using DOM properties.
    form.innerHTML = `
      <fieldset><legend>Camp details</legend>
        <label class="span">Camp name<input name="title" placeholder="Summer skills" maxlength="100" required></label>
        <label class="span">Description<textarea name="description" rows="3" placeholder="What will players learn?" maxlength="2000" required></textarea></label>
        <label class="span">Venue<input name="venue" maxlength="160" placeholder="Facility and field" required></label>
      </fieldset>
      <fieldset><legend>Schedule</legend>
        <label>First day<input type="date" name="first" required></label>
        <label>Last day<input type="date" name="last" required></label>
        <div class="span camp-days" hidden><p class="camp-hint"></p><div role="group" aria-label="Included dates"></div></div>
        <label>Starts<input type="time" name="startTime" required></label>
        <label>Ends<input type="time" name="endTime" required></label>
        <label class="span">Venue time zone<select name="timeZone" required></select></label>
      </fieldset>
      <fieldset><legend>Places and price</legend>
        <label>Minimum age<input type="number" inputmode="numeric" name="minAge" min="0" max="120" required></label>
        <label>Maximum age<input type="number" inputmode="numeric" name="maxAge" min="0" max="120" required></label>
        <label>Capacity<input type="number" inputmode="numeric" name="capacity" min="1" max="10000" required></label>
        <label>Price (CAD)<input type="text" inputmode="decimal" name="price" placeholder="0.00" maxlength="10" required></label>
        <p class="span camp-hint">One package price per player for all selected dates.</p>
      </fieldset>`;
    const f = form.elements;
    let current = initial;
    const t = initial?.terms;
    const zone = t?.timeZone || window.CoachClub.timeZone;
    const zones = Intl.supportedValuesOf?.('timeZone') || [];
    for (const tz of new Set([zone,window.CoachClub.timeZone,'UTC',...zones])) {
      f.timeZone.add(new Option(tz.replaceAll('_',' '),tz));
    }
    if (t) {
      for (const key of ['title','description','venue','startTime','endTime','minAge','maxAge','capacity']) f[key].value=t[key];
      f.first.value=t.dates[0];
      f.last.value=t.dates.at(-1);
      f.price.value=(t.priceCents/100).toFixed(2);
    }
    const days = form.querySelector('.camp-days'), picker = days.querySelector('div');
    const selected = new Set(t?.dates||[]), skipped = new Set();
    function count() {
      days.querySelector('p').textContent = selected.size+' selected · Tap a date to include or skip it.';
      f.last.setCustomValidity(!selected.size||selected.size>60?'Select between 1 and 60 days.':'');
    }
    function dates(reset) {
      const first = f.first.value, last = f.last.value;
      f.last.min = first;
      picker.replaceChildren();
      days.hidden = true;
      f.last.setCustomValidity('');
      if (reset) selected.clear();
      if (!first || !last || last<first) return;
      const n = (stamp(last)-stamp(first))/86400000+1;
      if (n>366) { f.last.setCustomValidity('Select a range within one year.'); return; }
      for (let i=0;i<n;i++) {
        const date = new Date(stamp(first).valueOf()+86400000*i).toISOString().slice(0,10);
        if (reset && !skipped.has(date)) selected.add(date);
        if (!reset && !selected.has(date)) skipped.add(date);
        const chip = button(short(date),()=>{
          dirty = true;
          if (selected.has(date)) { selected.delete(date); skipped.add(date); }
          else { selected.add(date); skipped.delete(date); }
          chip.setAttribute('aria-pressed',String(selected.has(date)));
          count();
        });
        chip.setAttribute('aria-pressed',String(selected.has(date)));
        picker.append(chip);
      }
      days.hidden=n<2 && selected.size===1;
      count();
    }
    dates(false);
    f.first.onchange=()=>{
      if (!f.last.value || f.last.value<f.first.value) f.last.value=f.first.value;
      dates(true);
    };
    f.last.onchange=()=>dates(true);
    form.oninput=()=>{
      dirty=true;
      for (const name of ['endTime','maxAge','price','last']) f[name].setCustomValidity('');
    };
    function validate() {
      count();
      if (picker.childElementCount===0) f.last.setCustomValidity('Select valid dates within one year.');
      f.endTime.setCustomValidity(f.endTime.value<=f.startTime.value?'End time must follow start time.':'');
      f.maxAge.setCustomValidity(Number(f.minAge.value)>Number(f.maxAge.value)?'Check the age range.':'');
      const amount = f.price.value.trim().replace(',','.');
      const valid = /^\d{1,7}(?:\.\d{1,2})?$/.test(amount)&&Number(amount)<=1000000;
      f.price.setCustomValidity(valid?'':'Enter a price from 0 to 1,000,000 with up to two decimal places.');
      if (!form.reportValidity()) return;
      const [dollars,cents=''] = amount.split('.');
      const terms = {dates:[...selected].sort(),priceCents:Number(dollars)*100+Number(cents.padEnd(2,'0'))};
      for (const name of ['title','description','venue','timeZone','startTime','endTime']) terms[name]=f[name].value.trim();
      for (const name of ['capacity','minAge','maxAge']) terms[name]=Number(f[name].value);
      return terms;
    }
    function submit(preview) {
      const terms = validate();
      if (!terms) return;
      action(async()=>{
        if (dirty||!current) {
          current = await commit('save',{...(current?ref(current):{expectedVersion:0}),terms});
          refresh();
        }
        if (preview) return showPreview(current);
        notice.textContent = current.terms.title+' saved.'+(changed(current)?' The published page is unchanged.':'');
        dialog.close();
      });
    }
    form.onsubmit = e=>{e.preventDefault();submit(true);};
    view(initial?'Edit camp':'New camp',form,[
      button('Save draft',()=>submit(false)),button('Preview camp',()=>submit(true),'button confirm')
    ]);
  }
  function openRegistrations(p) {
    const current=dialog;
    view('Registrations',make('div'),[button('Refresh',()=>openRegistrations(p))]);
    action(async()=>{
      const result=await ctx.api('programmes/registrations',{id:p.id});
      if (current!==dialog) return;
      showRegistrations(p,result);
      // Keep the newly displayed controls responsive while rosters update.
      void ctx.refresh();
    });
  }
  const pendingDraft=r=>r.status==='confirmed' && r.confirmation==='pending';
  function draftAction(p,r,result) {
    const ref={programmeId:p.id,bookingId:r.bookingId};
    if (pendingDraft(r)) {
      const issue=make('div','camp-draft-issue');
      issue.append(make('strong','','Confirmation pending'),
        make('p','camp-hint',r.confirmationIssue||'The place is confirmed. Check the draft again.'));
      if (ctx.profile.role==='owner') issue.append(
        button('Retry draft',()=>action(async()=>{
          const current=dialog;
          const updated=await ctx.api('programmes/retry-draft',ref);
          if (current!==dialog || !current.open) return;
          const ready=updated.registrations.some(item=>item.bookingId===r.bookingId && item.confirmation==='draft');
          showRegistrations(p,updated,ready?'Draft ready. Nothing was sent.':'',r.bookingId);
          refresh();
        })));
      return issue;
    }
    const open=button('View draft',()=>action(async()=>{
      const current=dialog;
      const {draft}=await ctx.api('programmes/draft',ref);
      if (current!==dialog || !current.open) return;
      const body=make('article','camp-letter');
      if (/^#[0-9a-f]{6}$/i.test(draft.club.accent)) body.style.setProperty('--letter-accent',draft.club.accent);
      const brand=make('div','camp-letter-brand');
      brand.append(make('strong','',draft.club.name),make('span','','Unsent'));
      const to=make('p','camp-letter-to');
      to.append(make('span','','To'),make('bdi','',draft.to));
      body.append(brand);
      if (r.balance?.version>0) body.append(make('p','camp-letter-note',
        'Original confirmation · Payment status reflects when this draft was created. See booking payments for the current balance.'));
      body.append(to,make('h3','',draft.subject),make('p','camp-letter-text',draft.text));
      view('Confirmation draft',body,[
        button('Back to registrations',()=>showRegistrations(p,result,'',r.bookingId))
      ]);
    }));
    const line=make('div','camp-draft-line');
    line.append(make('span','camp-hint','Unsent confirmation'),open);
    return line;
  }
  const methodLabel=method=>method==='cash'?'Cash':'E-transfer';
  const balanceLabel=({paidCents,dueCents})=>dueCents?currency(dueCents)+' due':paidCents?'Paid in full':'No charge';
  function paymentAction(p,r,result) {
    const line=make('div','camp-payment-line');
    line.append(make('strong',r.balance.dueCents?'pending':'camp-settled',balanceLabel(r.balance)));
    if (!r.priceCents) return line;
    const ref={programmeId:p.id,bookingId:r.bookingId};
    const current=dialog;
    const active=()=>current===dialog && current.open && (ctx?.profile.role==='owner' ||
      (ctx?.profile.role==='admin' && ctx.profile.familyAccess===true));
    const back=()=>showRegistrations(p,result,'',r.bookingId,true);
    const details=()=>ctx.api('programmes/payments',ref);
    const open=button(r.balance.dueCents?'Record payment':'Payment history',()=>action(async()=>{
      const data=await details();
      if (active()) show(data);
    }),r.balance.dueCents?'button':'secondary');
    line.append(open);
    return line;

    function identity() {
      const header=make('div','camp-payment-person');
      const when=make('details');
      when.append(make('summary','',p.terms.title+' · '+rangeLabel(r.dates)),
        make('p','camp-hint',r.dates.map(d=>short(d)+', '+d.slice(0,4)).join(' · ')));
      header.append(make('h3','',r.player),make('p','camp-hint','Age '+r.age+' · '+r.guardian),when);
      return header;
    }
    function save(data,operation,fields) {
      if (busy || !active()) return;
      const command={...ref,...fields,expectedVersion:data.version,requestId:crypto.randomUUID()};
      const voiding=operation==='void-payment';
      if (voiding && ctx.profile.role!=='owner') return;
      const write=()=>action(async()=>{
        let updated;
        try {
          updated=await ctx.api('programmes/'+operation,command);
        } catch(e) {
          if (!active()) return;
          if (['PAYMENT_CHANGED','PAYMENT_EXCEEDS_BALANCE','PAYMENT_REQUEST_REUSED'].includes(e.code)) {
            const latest=await details();
            if (active()) show(latest,errorText(e));
            return;
          }
          if (e.status && e.status<500 && e.status!==408) throw e;
          // Hold the exact command while the result is uncertain. Retrying
          // checks this write even if its original response never arrived.
          const body=make('div','camp-payments');
          const item=voiding?data.payments.find(entry=>entry.id===fields.paymentId):fields;
          body.append(identity(),make('strong','',(voiding?'Void · ':'')+methodLabel(item.method)+' · '+currency(item.amountCents)),
            make('p','camp-hint','The save wasn’t confirmed. Retry to check this same change safely.'));
          view('Check payment',body,[button('Retry save',write,'button confirm')]);
          return;
        }
        if (active()) show(updated,updated.replay?'Save verified. Check the latest balance.':
          voiding?'Payment voided. No refund was issued.':currency(fields.amountCents)+' recorded by '+methodLabel(fields.method)+'.');
      });
      write();
    }
    function confirmVoid(data,item) {
      const body=make('div','camp-payments');
      const label=make('label','','Reason for void');
      const reason=make('input');
      Object.assign(reason,{name:'reason',type:'text',required:true,maxLength:200,autocomplete:'off',placeholder:'e.g. Duplicate entry'});
      reason.oninput=()=>reason.setCustomValidity('');
      label.append(reason);
      body.append(identity(),make('strong','',currency(item.amountCents)+' · '+methodLabel(item.method)),
        make('p','camp-hint','This restores the amount due to '+currency(data.dueCents+item.amountCents)+'. The original entry stays in the history. No refund or message will be sent.'),label);
      view('Void payment?',body,[button('Cancel',()=>show(data)),button('Confirm void',()=>{
        const value=reason.value.trim();
        reason.setCustomValidity(!value || /[<>\p{C}\u2028\u2029]/u.test(value)?'Enter a short reason without special formatting.':'');
        if (reason.reportValidity()) save(data,'void-payment',{paymentId:item.id,reason:value});
      },'button camp-danger')]);
    }
    function show(data,message='') {
      if (data.programmeId!==ref.programmeId || data.bookingId!==ref.bookingId || data.priceCents!==r.priceCents)
        throw Object.assign(Error(),{code:'PAYMENT_UNAVAILABLE'});
      const {version,paidCents,dueCents}=data;
      r.balance={version,paidCents,dueCents};
      const body=make('div','camp-payments');
      const total=make('div','camp-balance');
      total.append(make('strong',dueCents?'':'camp-settled',balanceLabel(data)),
        make('p','camp-hint',currency(paidCents)+' paid · '+currency(data.priceCents)+' package'));
      body.append(identity(),total);
      const actions=[button('Back to registrations',back)];
      if (dueCents>0) {
        const label=make('label','','Amount received (CAD)');
        const amount=make('input');
        Object.assign(amount,{name:'amount',type:'text',inputMode:'decimal',autocomplete:'off',maxLength:10,value:(dueCents/100).toFixed(2)});
        amount.oninput=()=>amount.setCustomValidity('');
        amount.onfocus=()=>amount.select();
        label.append(amount);
        let method;
        const saveButton=button('Save payment',()=>{
          const value=amount.value.trim().replace(',','.');
          const [dollars,cents='']=value.split('.');
          const amountCents=Number(dollars)*100+Number(cents.padEnd(2,'0'));
          const valid=/^\d{1,7}(?:\.\d{1,2})?$/.test(value)&&amountCents>0&&amountCents<=dueCents;
          amount.setCustomValidity(valid?'':'Enter an amount from C$0.01 to '+currency(dueCents)+'.');
          if (method && amount.reportValidity()) save(data,'record-payment',{amountCents,method});
        },'button confirm');
        saveButton.disabled=true;
        const methods=make('div','camp-methods');
        methods.setAttribute('role','group');
        methods.setAttribute('aria-label','Payment method');
        for (const value of ['cash','e-transfer']) {
          const select=button(methodLabel(value),()=>{
            method=value;
            for (const choice of methods.children) choice.setAttribute('aria-pressed',String(choice===select));
            saveButton.disabled=false;
          });
          select.setAttribute('aria-pressed','false');
          methods.append(select);
        }
        body.append(label,methods);
        actions.push(saveButton);
      }
      if (data.payments.length) {
        const date=new Intl.DateTimeFormat('en-CA',{timeZone:window.CoachClub.timeZone,year:'numeric',
          month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'});
        const history=make('div','camp-payment-history');
        history.append(make('h3','','Payment history'));
        for (const item of data.payments) {
          const receipt=make('div','camp-receipt');
          const info=make('div');
          info.append(make('strong','',methodLabel(item.method)+' · '+currency(item.amountCents)),
            make('p','camp-hint',date.format(new Date(item.recordedAt))));
          receipt.append(info);
          if (item.voidedAt) {
            info.append(make('p','camp-voided','Voided '+date.format(new Date(item.voidedAt))+' · '+item.reason));
          } else if (ctx.profile.role==='owner') receipt.append(button('Void payment',()=>confirmVoid(data,item)));
          history.append(receipt);
        }
        body.append(history);
      }
      view('Booking payments',body,actions);
      dialog.querySelector('.camp-feedback').textContent=message;
    }
  }
  function showRegistrations(p,result,message='',focusBooking,focusPayment=false) {
    const body=make('div','camp-registrations');
    body.append(make('h3','',p.terms.title),make('p','camp-hint',
      result.confirmed+' of '+result.capacity+' places filled'+(result.review?' · '+result.review+' to review':'')));
    if (!result.registrations.length) body.append(make('p','camp-empty','No registrations yet.'));
    const entries=[...result.registrations].sort((a,b)=>Number(pendingDraft(b))-Number(pendingDraft(a)));
    let returnTo;
    for (const r of entries) {
      const card=make('article','camp-entry');
      const review=r.status==='review';
      const head=make('div','camp-heading');
      head.append(make('strong','',r.player),make('span',review?'pending':'confirmed',review?'To review':'Confirmed'));
      const details=make('details');
      details.append(make('summary','',r.dates.length+(r.dates.length===1?' camp date':' camp dates')+
        (Number.isSafeInteger(r.priceCents)?' · '+currency(r.priceCents):'')),
        make('p','camp-hint',r.dates.map(date=>short(date)+', '+date.slice(0,4)).join(' · ')));
      card.append(head,make('p','camp-hint','Age '+r.age+' · '+r.guardian),make('p','camp-hint',r.email),details);
      if (review && ctx.profile.role!=='owner') {
        card.append(make('p','camp-reason',r.reason));
      } else if (review) {
        const controls=make('div','camp-actions');
        function decide(decision) {
          const approve=decision==='accept';
          const check=make('div','camp-share');
          check.append(make('h3','',r.player),make('p','camp-hint',r.guardian+' · '+r.email),
            make('p','',approve?'Only confirm if you verified this is a separate player. This books all camp dates at '+currency(r.priceCents)+'.':
              'This removes the request from review. Existing bookings and rosters stay the same. No email will be sent.'));
          view(approve?'Confirm place?':'Decline request?',check,[
            button('Back',()=>showRegistrations(p,result)),
            button(approve?'Confirm place':'Decline request',()=>action(async()=>{
              const current=dialog;
              const updated=await ctx.api('programmes/resolve',{programmeId:p.id,id:r.id,decision});
              if (current!==dialog) return;
              showRegistrations(p,updated,approve?r.player+' added to every camp roster.':'Request declined.');
              void ctx.refresh();
            }),approve?'button confirm':'button camp-danger')
          ]);
        }
        controls.append(button('Decline',()=>decide('decline')));
        if (!r.blocked && ctx.data.campRegistrationEnabled) controls.append(button('Verify player',()=>decide('accept'),'button'));
        card.append(make('p','camp-reason',r.reason),controls);
      } else if (r.status==='confirmed' && r.bookingId) {
        if (r.balance) {
          const payments=paymentAction(p,r,result);
          if (focusPayment && r.bookingId===focusBooking) returnTo=payments.querySelector('button');
          card.append(payments);
        }
        if (['pending','draft'].includes(r.confirmation)) {
          const controls=draftAction(p,r,result);
          if (!focusPayment && r.bookingId===focusBooking) returnTo=controls.querySelector('button');
          card.append(controls);
        }
      }
      body.append(card);
    }
    view('Registrations',body,[button('Refresh',()=>openRegistrations(p))]);
    dialog.querySelector('.camp-feedback').textContent=message;
    returnTo?.focus();
  }
  function row(p,counts,draftIssues) {
    const item = make('article','camp-item');
    const t = p.terms;
    const head = make('div','camp-heading');
    head.append(make('h3','',t.title),make('span','camp-state'+(p.publishedVersion===p.version?' published':''),state(p)));
    const detail = make('p','camp-hint',rangeLabel(t.dates)+(t.dates.length>1?' · '+t.dates.length+' days':''));
    const summary = make('p','camp-meta');
    if (Number.isSafeInteger(t.priceCents)) summary.append(make('strong','',currency(t.priceCents)));
    summary.append(make('span','',t.capacity+(t.capacity===1?' place':' places')));
    const controls = make('div','camp-actions');
    if (ctx.profile.role==='owner') controls.append(button('Edit',()=>edit(p)),button('Preview',()=>{
      view('Parent preview',make('div'),[]);
      action(()=>showPreview(p));
    }));
    if (p.url && ctx.profile.role==='owner') controls.append(button('Registration link',()=>share(p),'button'));
    item.append(head,detail,summary);
    if (ctx.profile.role!=='owner') {
      const info=make('details');
      info.append(make('summary','','Camp details'),
        make('p','camp-hint',t.venue+' · Ages '+t.minAge+'–'+t.maxAge),
        make('p','camp-hint',t.startTime+'–'+t.endTime+' · '+t.timeZone),
        make('p','camp-hint',t.dates.map(d=>short(d)+', '+d.slice(0,4)).join(' · ')),
        make('p','camp-hint',t.description));
      item.append(info);
    }
    if (p.everPublished) {
      const {confirmed=0,review=0}=counts||{};
      const registrations=button('',()=>openRegistrations(p),'secondary camp-open-list');
      registrations.append(make('span','','Registrations'),make('span',review?'pending':'',
        confirmed+' confirmed'+(review?' · '+review+' to review':'')+'  ›'));
      if (draftIssues>0) registrations.append(make('span','pending camp-draft-count',
        draftIssues+(draftIssues===1?' draft pending':' drafts pending')));
      item.append(registrations);
    }
    if (controls.childElementCount) item.append(controls);
    return item;
  }
  async function refresh() {
    const seq = ++read;
    try {
      const result = await ctx.api('programmes');
      if (seq!==read) return;
      list.replaceChildren(...result.programmes.map(p=>row(p,result.registrationCounts?.[p.id],result.draftIssues?.[p.id])));
      if (!result.programmes.length) list.append(make('p','camp-hint',ctx.profile.role==='owner'?
        'Set the dates and package price, then preview the registration page.':'No camps yet.'));
    } catch {
      if (seq!==read) return;
      list.replaceChildren(make('p','camp-hint','Couldn’t load camps.'),button('Retry',refresh));
    }
  }
  function render(next) {
    if (!next.data.independentAcademy||!['owner','admin'].includes(next.profile.role)) { clear(); return; }
    if (ctx && ['email','role','familyAccess'].some(key=>ctx.profile[key]!==next.profile[key])) clear();
    ctx=next;
    if (!panel) {
      panel=make('section','card camp-panel');
      panel.setAttribute('aria-label','Camps');
      const header=make('div','camp-heading');
      header.append(make('h2','','Camps'));
      if (next.profile.role==='owner') header.append(button('New camp',()=>{notice.textContent='';edit();},'button'));
      list=make('div','camp-list');
      notice=make('p','camp-hint');
      notice.setAttribute('role','status');
      panel.append(header,notice,list);
      dialog=make('dialog','camp-dialog');
      dialog.setAttribute('aria-labelledby','camp-view-title');
      dialog.oncancel=e=>{e.preventDefault();close();};
      document.getElementById('panel-home').prepend(panel);
      document.body.append(dialog);
    }
    refresh();
  }
  window.CoachProgrammes = Object.freeze({render,clear});
})();

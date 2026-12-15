// Independent clubs only. A signed-in owner proves possession of their
// passkey for each operation. No code, setup link or backup is persisted here.
(() => {
  'use strict';
  let auth,owner,card,modal;
  const el=(tag,text='',cls='')=>{
    const node=document.createElement(tag);
    if (cls) node.className=cls;
    if (text) node.textContent=text;
    return node;
  };
  function button(text,action,cls='secondary') {
    const node=el('button',text,cls);
    node.type='button';
    node.onclick=action;
    return node;
  }
  function dismiss() {
    const current=modal;
    modal=null;
    if (!current) return;
    for (const field of current.dialog.querySelectorAll('input,textarea')) field.value='';
    if (current.url) URL.revokeObjectURL(current.url);
    current.dialog.close();
    current.dialog.remove();
  }
  function clear() {
    dismiss();
    owner=null;
    card?.remove();
    card=null;
  }
  function open(title) {
    dismiss();
    const dialog=el('dialog','','camp-dialog recovery-dialog');
    const head=el('div','','camp-heading'), heading=el('h2',title);
    heading.id='recovery-title';
    dialog.setAttribute('aria-labelledby',heading.id);
    head.append(heading);
    const body=el('div','','camp-content'), bar=el('div','','camp-bar');
    const status=el('p','','camp-feedback');
    status.setAttribute('role','status');
    const view=modal={dialog,heading,body,bar,status,busy:false};
    dialog.oncancel=e=>{e.preventDefault();if(!view.busy) dismiss();};
    dialog.append(head,body,status,bar);
    document.body.append(dialog);
    return view;
  }
  function show(view,label,task) {
    const confirm=button(label,()=>run(view,task),'button confirm');
    view.bar.append(button('Cancel',dismiss),confirm);
    view.dialog.showModal();
  }
  function errorText(e,step) {
    if (e.status===429) return 'Too many attempts. Wait a few minutes and try again.';
    if (['NotAllowedError','AbortError'].includes(e.name)) return 'Passkey verification was cancelled. Try again when ready.';
    if (['NotSupportedError','InvalidStateError'].includes(e.name)) return 'Try a device with passkeys enabled in Safari, Chrome or Edge.';
    if (e.code==='RECOVERY_INVALID') return 'That code is invalid or was already used. Check your latest recovery code.';
    if (['INVALID_REPLACEMENT','ACCOUNT_NOT_ACTIVE'].includes(e.code)) return 'Check that this account is active and has a registered passkey. Refresh Team & access.';
    if (['OWNER_ONLY','SIGN_IN_EXPIRED'].includes(e.code)) return 'Sign in again with the owner account.';
    if (e.code==='PASSKEY_VERIFICATION_FAILED') return 'The passkey could not be verified. Please try again.';
    // A lost response may follow a committed change. Never retry it automatically.
    if (step==='replace') return 'Change unconfirmed. Refresh Team & access and check whether the account needs a setup link.';
    if (step==='issue') return 'No code received. Your previous code may have expired. Create a new one before signing out.';
    if (step==='recover') return 'Setup unconfirmed. Try signing in with the new passkey before using the code again.';
    if (step==='backup') return 'Encrypted backup unavailable. No file was saved.';
    return 'Could not verify access. Check your connection and try again.';
  }
  async function run(view,task) {
    if (modal!==view || view.busy) return;
    if (!window.PublicKeyCredential || !window.SimpleWebAuthnBrowser) {
      view.status.textContent='Passkeys require a supported browser. Try Safari, Chrome or Edge.';
      return;
    }
    view.busy=true;
    view.step='';
    const buttons=view.dialog.querySelectorAll('button');
    for (const control of buttons) control.disabled=true;
    view.status.textContent='Checking access…';
    try {
      await task();
    } catch(e) {
      if (modal===view) view.status.textContent=errorText(e,view.step);
    } finally {
      view.busy=false;
      for (const control of buttons) control.disabled=false;
    }
  }
  function result(view,title,message) {
    view.heading.textContent=title;
    view.body.replaceChildren(el('p',message));
    view.status.textContent='';
    view.bar.replaceChildren(button('Done',dismiss,'button confirm'));
  }
  function showSecret(view,isCode,value) {
    const field=el('textarea','','recovery-secret');
    Object.assign(field,{readOnly:true,autocomplete:'off',spellcheck:false,rows:4,dir:'ltr'});
    field.setAttribute('aria-label',isCode?'New recovery code':'Private setup link');
    field.value=value;
    view.body.append(field);
    view.bar.prepend(button(isCode?'Copy code':'Copy link',async()=>{
      try {
        await navigator.clipboard.writeText(field.value);
        view.status.textContent=isCode?'Code copied. Save it offline.':'Link copied. Share it privately.';
      } catch {
        if (modal!==view) return;
        field.focus();
        field.select();
        view.status.textContent='Select and copy the text above.';
      }
    }));
    view.bar.querySelector('button').focus();
  }
  function showBackup(view,{archive,createdAt}) {
    const bytes=typeof Uint8Array.fromBase64==='function'?Uint8Array.fromBase64(archive):
      Uint8Array.from(atob(archive),c=>c.charCodeAt(0));
    if (bytes.length<=7 || String.fromCharCode(...bytes.subarray(0,7))!=='CDESK01') throw Error();
    const stamp=new Date(createdAt).toISOString().slice(0,19).replace(/[T:]/g,'-');
    view.url=URL.createObjectURL(new Blob([bytes],{type:'application/octet-stream'}));
    result(view,'Encrypted backup ready','Save the file somewhere private. Keep the backup key in a separate location.');
    const save=el('a','Save encrypted file','button recovery-download');
    save.download='coach-desk-'+location.hostname+'-'+stamp+'-UTC.cdesk';
    save.href=view.url;
    view.body.append(save);
    save.focus();
  }
  function authorize(action,user,refresh) {
    if (owner?.profile.role!=='owner' || (action==='backup' && !owner.data.backupEnabled)) return;
    const {api}=owner;
    const view=open(({issue:'Owner recovery code',replace:'Replace phone?',backup:'Download backup'})[action]);
    const target=user?{email:user.email}:{};
    if (action==='replace') {
      view.body.append(el('strong',user.name),el('p',user.displayEmail||user.email,'small'),
        el('p','Check their identity first. This signs them out on every device and removes their old passkeys immediately.'),
        el('p','You’ll get a private setup link to share. No email is sent.','recovery-warning'));
    } else if (action==='issue') {
      view.body.append(el('p','Use this one-time code to regain access if you lose your phone. Store it offline, away from your phone.'),
        el('p','Creating a new code invalidates your previous code immediately.','recovery-warning'));
    } else {
      view.body.append(el('p','Verify your passkey to prepare an encrypted copy of this academy’s records.'),
        el('p','Restoring requires the separately held backup key. Save the file and key in different places.','recovery-warning'));
    }
    const label=({issue:'Create new code',replace:'Reset sign-in',backup:'Verify passkey'})[action];
    show(view,label,async()=>{
      const {challengeId,options}=await api('recovery/authorize',{action,...target});
      if (view!==modal) return;
      view.status.textContent='Verify with your owner passkey.';
      const response=await window.SimpleWebAuthnBrowser.startAuthentication({optionsJSON:options});
      if (view!==modal) return;
      view.step=action;
      view.status.textContent=action==='backup'?'Preparing encrypted backup…':'Saving…';
      const answer=await api('recovery/'+action,{challengeId,response,...target});
      if (view!==modal) return;
      if (action==='backup') return showBackup(view,answer);
      if (action==='issue') {
        const code=answer.code.replace(/[\s-]/g,'').toUpperCase();
        if (!/^[0-9A-F]{64}$/.test(code)) throw Error();
        owner.data.recoveryReady=true;
        updateCodeStatus();
        result(view,'Save your recovery code','Write this down or store it securely offline. You can only see it now. Anyone with this code can replace your passkey.');
        showSecret(view,true,code.match(/.{8}/g).join(' '));
      } else {
        const link=new URL(answer.url);
        if (link.origin!==location.origin || !link.hash.startsWith('#enroll=')) throw Error();
        const expires=new Date(answer.expiresAt).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'});
        result(view,'New phone setup','Share this one-time link privately with '+user.name+'. It expires '+expires+'.');
        showSecret(view,false,link.href);
        refresh?.();
      }
    });
  }
  function recover() {
    if (!auth || owner) return;
    const view=open('Lost your phone?');
    const label=el('label','Owner recovery code');
    const code=el('input');
    Object.assign(code,{type:'password',autocomplete:'one-time-code',autocapitalize:'none',
      spellcheck:false,maxLength:100,required:true,placeholder:'Enter your saved code'});
    label.append(code);
    view.body.append(el('p','Staff members can ask the academy owner for a new private setup link.'),
      label,el('p','For owners only. Saving a new passkey signs out old devices, removes old passkeys and uses this code.','recovery-warning'));
    code.oninput=()=>code.setCustomValidity('');
    code.onkeydown=e=>{
      if (e.key==='Enter') {e.preventDefault();view.bar.querySelector('.confirm').click();}
    };
    show(view,'Set up new passkey',async()=>{
      const value=code.value.replace(/[\s-]/g,'').toUpperCase();
      if (!/^[0-9A-F]{64}$/.test(value)) {
        view.status.textContent='';
        code.setCustomValidity('Enter all 64 characters of your recovery code.');
        code.reportValidity();
        return;
      }
      code.value='';
      const {api}=auth;
      const {challengeId,options}=await api('auth/recover-options',{code:value});
      if (modal!==view) return;
      view.status.textContent='Save a passkey on your new device.';
      const response=await window.SimpleWebAuthnBrowser.startRegistration({optionsJSON:options});
      if (modal!==view) return;
      view.step='recover';
      view.status.textContent='Saving your new passkey…';
      await api('auth/recover-finish',{challengeId,response});
      if (modal===view) {
        dismiss();
        location.reload();
      }
    });
  }
  function connect({api}) {
    auth={api};
    const form=document.getElementById('signin-form');
    if (!form || form.querySelector('.recovery-start')) return;
    form.append(button('Lost your phone?',recover,'secondary recovery-start'));
  }
  function updateCodeStatus() {
    const description=card?.querySelector('.recovery-description');
    if(description)description.textContent=owner.data.recoveryReady?
      'You have an active code. Keep it somewhere you can reach without your phone.':
      'No active code. Create one now and keep it somewhere safe off your phone.';
  }
  const backupDate=new Intl.DateTimeFormat('en-CA',{timeZone:window.CoachClub.timeZone,month:'short',
    day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'});
  function updateOffsite() {
    const status=card.querySelector('.recovery-offsite');
    const {state='disabled',verifiedAt,attemptedAt}=owner.data.offsiteBackup||{};
    const labels={waiting:'Waiting',verified:'Verified',late:'Overdue',failed:'Failed',configuration:'Setup needed'};
    if (state==='disabled') {
      status.dataset.state=state;
      status.replaceChildren(el('p','Automatic offsite backups are off.','small'));
      return;
    }
    const valid=value=>typeof value==='string' && Number.isFinite(Date.parse(value));
    const mode=Object.hasOwn(labels,state) && (state!=='verified' || valid(verifiedAt))?state:'configuration';
    status.dataset.state=mode;
    const heading=el('div','','recovery-schedule');
    heading.append(el('strong','Hourly offsite backup'),el('span',labels[mode],'recovery-state'));
    status.replaceChildren(heading);
    function stamp(label,value) {
      const line=el('p','','small recovery-stamp');
      const time=el('time',backupDate.format(new Date(value)));
      time.dateTime=value;
      line.append(el('span',label),time);
      status.append(line);
    }
    if (valid(verifiedAt)) stamp('Last verified',verifiedAt);
    if (mode==='failed' && valid(attemptedAt)) stamp('Last attempt',attemptedAt);
    const action=mode==='waiting'?'Waiting for the first scheduled copy.':
      mode==='late'||mode==='failed'?'Download a copy now and ask your operator to check the schedule.':
      mode==='configuration'&&owner.data.backupEnabled?'Ask your operator to check offsite storage.':'';
    if (action) status.append(el('p',action,'small'));
  }
  function render(next) {
    if (!next.data.independentAcademy || next.profile.role!=='owner') {clear();return;}
    if (owner && owner.profile.email!==next.profile.email) clear();
    if (card && owner?.data.backupEnabled===next.data.backupEnabled) {owner=next;updateCodeStatus();updateOffsite();return;}
    owner=next;
    card?.remove();
    card=el('section','','card recovery-card');
    card.setAttribute('aria-label','Owner security');
    const recovery=el('div');
    recovery.append(el('h2','Account recovery'),el('p','','small recovery-description'));
    card.append(recovery,button('Create recovery code',()=>authorize('issue')));
    updateCodeStatus();
    const backup=el('div','','recovery-backups');
    const status=el('div','','recovery-offsite');
    status.setAttribute('role','status');
    backup.append(el('h2','Encrypted backups'),status);
    card.append(backup);
    updateOffsite();
    if (next.data.backupEnabled) card.append(button('Download backup',()=>authorize('backup')));
    else {
      backup.classList.add('recovery-inactive');
      backup.append(el('p','Ask your Coach Desk operator to set up a backup key and keep it separate from your files.','small'));
    }
    document.querySelector('#panel-settings .profile-card')?.after(card);
  }
  function attach({actions,user,credentials,refresh}) {
    if (owner?.profile.role!=='owner' || !user.active || user.role==='owner' ||
        !credentials?.some(c=>c.email===user.email && c.passkeys>0)) return;
    actions.append(button('Replace phone',()=>authorize('replace',user,refresh)));
  }
  window.addEventListener('pagehide',dismiss);
  window.CoachRecovery=Object.freeze({connect,render,attach,clear});
})();

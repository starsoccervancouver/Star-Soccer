// Owner controls for a single date. Changes never go through parent intake.
(()=>{
  'use strict';
  const el=(tag,text='',cls='')=>{
    const node=document.createElement(tag);
    node.textContent=text;
    node.className=cls;
    return node;
  };
  const button=(text,handler,cls='secondary')=>{
    const node=el('button',text,cls);
    node.type='button';
    node.onclick=handler;
    return node;
  };
  const errors={
    ROSTER_FULL:'All places on this date are taken.',
    ROSTER_DUPLICATE:'This player is already listed. Check the roster and removed players.',
    ROSTER_CHANGED:'The roster changed. Refresh to check the current list.',
    ROSTER_NOT_FOUND:'This player or session is no longer available.',
    INVALID_ROSTER_EDIT:'Check the player’s name and age.',
    OWNER_ONLY:'Only the owner can edit a roster.'
  };
  let active;
  function clear(){
    active?.close();
    active?.replaceChildren();
    active?.remove();
    active=null;
  }
  function edit(row,context){
    clear();
    const dialog=active=el('dialog','','camp-dialog roster-editor');
    dialog.setAttribute('aria-label','Manage roster');
    let busy=false, state;
    const live=()=>active===dialog && dialog.open;
    const close=()=>{if (!busy) clear();};
    dialog.oncancel=e=>{e.preventDefault();close();};
    const head=el('div','','camp-heading');
    head.append(el('h2','Manage roster'),button('Close',close));
    const main=el('div','','camp-content');
    const status=el('p','','camp-feedback');
    status.setAttribute('role','status');
    const bar=el('div','','camp-bar');
    dialog.append(head,main,status,bar);
    document.body.append(dialog);
    dialog.showModal();
    function show(message=''){
      const title=el('div','','roster-title');
      const date=new Intl.DateTimeFormat('en-CA',{dateStyle:'full',timeZone:row.timeZone}).format(new Date(row.startAt));
      title.append(el('h3',row.label),el('p',date+' · '+row.time,'camp-hint'));
      main.replaceChildren(title);
      main.scrollTop=0;
      status.textContent=message;
      bar.replaceChildren();
    }
    function lock(value){
      busy=value;
      for(const control of dialog.querySelectorAll('button,input')) {
        if(value && !control.disabled){control.disabled=true;control.dataset.waiting='1';}
        if(!value && control.dataset.waiting){control.disabled=false;delete control.dataset.waiting;}
      }
    }
    async function load(message=''){
      if(busy||!live())return;
      lock(true);
      status.textContent='Checking roster…';
      try{
        state=await context.api('roster-options',{sessionId:row.id});
        if (live()) list(message);
      }catch{
        if (live()){
          show('Couldn’t load the roster.');
          bar.append(button('Refresh',()=>load()));
        }
      }finally{lock(false);}
    }
    async function change(action,payload){
      const input={sessionId:row.id,requestId:crypto.randomUUID(),...payload};
      async function write(){
        if (busy||!live())return;
        lock(true);
        status.textContent='Saving…';
        try{
          await context.api('roster-'+action,input);
        }catch(error){
          if (!live()) return;
          lock(false);
          const message=errors[error.code];
          if (message || error.status<500 && error.status!==429) {
            await load(message||'Couldn’t change this roster. Check your access.');
          }else{
            show('Save not confirmed. Retry to check the same change.');
            bar.append(button('Retry save',write,'button confirm'));
          }
          return;
        }
        if (!live())return;
        lock(false);
        void context.refresh();
        await load(({add:'Player added to this date.',remove:'Removed from this date.',restore:'Player restored.'})[action]);
      }
      return write();
    }
    const ref=p=>({attendanceId:p.attendanceId,playerId:p.playerId,expectedVersion:p.version});
    function remove(person){
      show();
      main.append(el('h3','Remove '+person.name+' from this date?'),
        el('p','Attendance history is kept. This does not cancel a booking, change a balance or notify a family. You can restore the player if space is available.','camp-hint'));
      bar.append(button('Cancel',()=>list()),button('Remove from date',()=>change('remove',ref(person)),'button camp-danger'));
    }
    function list(message=''){
      show(message);
      const present=state.people.filter(p=>!p.removed), removed=state.people.filter(p=>p.removed);
      const full=present.length>=state.capacity;
      main.append(el('p',present.length+' of '+state.capacity+' places filled','camp-hint'));
      const card=(person)=>{
        const block=el('div','','roster-entry'),info=el('div');
        info.append(el('strong',person.name),el('p','Age '+person.age+' · '+(person.booked?'Camp booking':'This date only'),'camp-hint'));
        const act=person.removed?button('Restore',()=>change('restore',ref(person))):button('Remove',()=>remove(person));
        act.disabled=!!person.removed && full;
        block.append(info,act);
        return block;
      };
      for(const person of present)main.append(card(person));
      if (removed.length) {
        const list=el('details','','roster-removed');
        list.append(el('summary','Removed players · '+removed.length),...removed.map(card));
        main.append(list);
      }
      const add=button('Add player',addPlayer,'button confirm');
      add.disabled=full;
      bar.append(button('Refresh',()=>load()),add);
    }
    function addPlayer(){
      show();
      main.append(el('p','For this date only. No new booking, payment or confirmation.','camp-hint'));
      if (state.choices.length){
        const label=el('label','Find a registered player'),search=el('input'),choices=el('div','','roster-options');
        search.type='search';search.autocomplete='off';
        label.append(search);
        function update(){
          const matches=state.choices.filter(p=>p.name.toLocaleLowerCase().includes(search.value.trim().toLocaleLowerCase()));
          choices.replaceChildren(...matches.slice(0,8).map(p=>{
            const entry=el('div','','roster-entry');
            entry.append(el('span',p.name+' · Age '+p.age),button('Add',()=>change('add',{playerId:p.playerId})));
            return entry;
          }));
          if(matches.length>8)choices.append(el('p','Search to narrow '+matches.length+' players.','camp-hint'));
          if(!matches.length)choices.append(el('p','No matches.','camp-hint'));
        }
        search.oninput=update;
        update();
        main.append(label,choices);
      }
      const form=el('form','','roster-guest');
      const name=el('input'),age=el('input');
      Object.assign(name,{name:'name',type:'text',required:true,maxLength:120,autocomplete:'off'});
      Object.assign(age,{name:'age',type:'number',required:true,min:0,max:120,step:1,inputMode:'numeric'});
      const who=el('label','Guest’s full name'),years=el('label','Age');
      who.append(name);years.append(age);
      form.append(who,years,el('button','Add guest','button'));
      form.onsubmit=e=>{e.preventDefault();change('add',{name:name.value.trim(),age:Number(age.value)});};
      main.append(form);
      bar.append(button('Back to roster',()=>list()));
    }
    load();
  }
  function attach({row,roster,owner,context}){
    if(owner)roster.append(button('Manage roster',()=>edit(row,context),'secondary roster-manage'));
  }
  window.CoachRosterEditor=Object.freeze({attach,clear});
})();

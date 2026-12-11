const test=require('node:test');
const assert=require('node:assert/strict');
const {mkdtempSync,rmSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');

test('Coach Desk saves and rereads native contacts without Airtable or changing imported evidence',async()=>{
 const modules=['sqlite-store','native-ledger','coach-store','coach-http','native-family-contact','native-family-reader'];
 const [{openStore},{importSnapshot},{createCoachStore,OWNER_EMAIL},{createCoachHandler},{nativeFamilyContacts},{createNativeFamilyReader}]=await Promise.all(modules.map(p=>import('../private-attendance/'+p+'.mjs')));
 const root=mkdtempSync(join(tmpdir(),'coach-native-family-')),file=join(root,'ledger.sqlite'),day='2026-12-09';
 const familyId='recF0000000000001',playerId='recP0000000000001',origin='https://attendance.starsoccer.ca';
 const field=(name,type='singleLineText',linkedTableId)=>({id:name,name,type,...(linkedTableId?{config:{linkedTableId}}:{})});
 const table=(name,fields,id,cells)=>({id:name,name,primaryFieldId:fields[0].id,fields,expected:1,records:[{id,createdTime:day,cellValuesByFieldId:cells}]});
 const initial={name:'Fixture Parent',email:'old@example.invalid',phone:'604 555 0100'};
 let db=openStore(file);
 try{
  importSnapshot(db,{base:'fixture',checked:day,tables:[
   table('Families',[field('Family'),field('Guardian name'),field('Email'),field('Phone'),field('Players','multipleRecordLinks','Players')],
    familyId,{Family:'Fixture family','Guardian name':initial.name,Email:initial.email,Phone:initial.phone,Players:[playerId]}),
   table('Players',[field('Player'),field('Player status'),field('Family','multipleRecordLinks','Families')],
    playerId,{Player:'Fixture Child','Player status':'Active',Family:[familyId]})
  ]});
  const evidence=()=>db.get("SELECT evidence FROM ol_record WHERE kind='Families'").evidence,original=evidence();
  function handler(setup=false){
   const coaches=createCoachStore({store:db}),owner=coaches.actor(OWNER_EMAIL),contacts=nativeFamilyContacts(db),familyLedger=createNativeFamilyReader(db,()=>day);
   const coachAddress='helper@example.invalid';
   if(setup)coaches.saveUser(owner,{email:coachAddress,role:'coach',name:'Helper'});
   const sessions={owner,coach:coaches.actor(coachAddress)};
   return createCoachHandler({coaches,origin,cookieKey:'fixture'.repeat(12),assets:{},familyLedger,
    familyContact:(email,input)=>{const result=contacts.update(coaches.actor(email),input);if(result.changed)familyLedger.invalidateDirectory();return result;},
    overview:()=>assert.fail('Unexpected Airtable read'),
    auth:{session:key=>sessions[key]?{actor:sessions[key],csrf:key+'-csrf'}:null}});
  }
  let app=handler(true);
  const call=(path,body,token='owner',csrf=token+'-csrf')=>app(new Request(origin+'/workspace/api/'+path,{method:'POST',body:JSON.stringify(body),
   headers:{Origin:origin,'Content-Type':'application/json',Cookie:'__Host-ss_staff='+token,'X-CSRF-Token':csrf}}));
  const input={familyId,playerId,expected:initial,contact:{...initial,email:'next@example.invalid',phone:''}};
  assert.equal((await call('family-contact',input,'coach')).status,403);
  assert.equal((await call('family-contact',input,'owner','bad')).status,403);
  assert.equal((await call('family-contact',input)).status,200);
  assert.equal((await call('family-contact',input)).status,200);
  assert.equal(db.get("SELECT count(*) AS n FROM ol_event WHERE action='family-contact-updated'").n,1);
  const conflicting={...input,contact:{...input.contact,email:'conflict@example.invalid',name:'Another Parent'}};
  assert.equal((await call('family-contact',conflicting)).status,409);
  const contacts=nativeFamilyContacts(db),actor={role:'owner',email:OWNER_EMAIL};
  assert.throws(()=>contacts.addName(actor,{familyId,guardianName:'Wrong Parent'}),/FAMILY_PARENT_NAME_CHANGED/);
  assert.deepEqual(contacts.addName(actor,{familyId,guardianName:initial.name}),{family:{id:familyId,name:initial.name},changed:false});
  assert.throws(()=>contacts.update(actor,{...input,playerId:'recP0000000000002'}),/INCONSISTENT_FAMILY_LINK/);
  db.close();db=openStore(file);app=handler();
  const response=await call('family',{familyId,view:'profile'});
  assert.equal(response.status,200);
  const {family}=await response.json();
  assert.equal(family.email,input.contact.email);
  assert.equal(family.phone,'');
  assert.equal(family.guardian,initial.name);
  assert.equal(evidence(),original);
 }finally{db.close();rmSync(root,{recursive:true,force:true});}
});

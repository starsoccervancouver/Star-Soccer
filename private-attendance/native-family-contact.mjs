import {randomUUID} from 'node:crypto';
import {deny} from './coach-store.mjs';
import {normalizeGuardianName,validateFamilyContact} from './family-parent-name.mjs';

const fields={name:'Guardian name',email:'Email',phone:'Phone'};
const recordId=/^rec[A-Za-z0-9]{14}$/;
const canManage=actor=>actor?.role==='owner'||actor?.role==='admin'&&actor.familyAccess===true;

function familyRecord(db,id){
 if(typeof id!=='string'||!recordId.test(id))deny('INVALID_REQUEST',400);
 const family=db.get("SELECT id,evidence FROM ol_record WHERE kind='Families' AND source_id=?",id);
 if(!family)deny('FAMILY_NOT_FOUND',404);
 return family;
}

// Keep the imported evidence intact. The audit journal is also the source of
// current contact values, so clearing a field cannot restore the import value.
function familyContactFields(db,family,definition){
 const ids=new Map(definition.fields.map(f=>[f.name,f.id]));
 if(Object.values(fields).some(name=>!ids.has(name)))throw Error('Incomplete family contact schema');
 const raw=JSON.parse(family.evidence);
 const contact=Object.fromEntries(Object.entries(fields).map(([key,name])=>[key,raw[ids.get(name)]??'']));
 for(const event of db.all("SELECT payload FROM ol_event WHERE record=? AND action IN ('family-contact-updated','directory-record-updated') ORDER BY rowid",family.id)){
  const {after,fields:patch}=JSON.parse(event.payload);
  if(after)Object.assign(contact,after);
  else for(const [key,name] of Object.entries(fields))if(Object.hasOwn(patch,name))contact[key]=patch[name]??'';
 }
 return contact;
}

export function nativeFamilyContacts(db){
 const definition=JSON.parse(db.get('SELECT schema_json FROM ol_import')?.schema_json||'[]').find(t=>t.name==='Families');
 if(!definition)throw Error('Missing families table');
 const read=family=>familyContactFields(db,family,definition);
 function save(actor,family,before,after){
  db.run('INSERT INTO ol_event VALUES(?,?,?,?,?,?)','family-contact:'+randomUUID(),actor.email,
   'family-contact-updated',new Date().toISOString(),family.id,JSON.stringify({before,after}));
 }
 return {
  read(actor,id){
   if(!canManage(actor))deny('ACCESS_DENIED',403);
   return read(familyRecord(db,id));
  },
  update(actor,input){
   if(!canManage(actor))deny('ACCESS_DENIED',403);
   const {familyId,playerId,expected,changes}=validateFamilyContact(input);
   return db.transaction(()=>{
    const family=familyRecord(db,familyId);
    if(playerId){
     const player=db.get("SELECT id,status FROM ol_record WHERE kind='Players' AND source_id=?",playerId);
     const linked=player&&db.all("SELECT target FROM ol_link WHERE origin=? AND field='Family'",player.id);
     if(!player||player.status==='Inactive'||linked.length!==1||linked[0].target!==family.id||
        !db.get("SELECT 1 FROM ol_link WHERE origin=? AND field='Players' AND target=?",family.id,player.id))deny('INCONSISTENT_FAMILY_LINK',409);
    }
    const before=read(family),after={...before};
    for(const [key,value] of Object.entries(changes)){
     if(before[key]===value)continue;
     if(before[key]!==expected[key])deny('FAMILY_CONTACT_CHANGED',409);
     after[key]=value;
    }
    const changed=Object.keys(fields).some(key=>before[key]!==after[key]);
    if(changed)save(actor,family,before,after);
    return {changed};
   });
  },
  addName(actor,{familyId,guardianName}){
   if(!canManage(actor))deny('ACCESS_DENIED',403);
   const name=normalizeGuardianName(guardianName);
   return db.transaction(()=>{
    const family=familyRecord(db,familyId),before=read(family);
    const existing=before.name.trim().normalize('NFC');
    if(existing&&existing!==name)deny('FAMILY_PARENT_NAME_CHANGED',409);
    if(!existing)save(actor,family,before,{...before,name});
    return {family:{id:familyId,name},changed:!existing};
   });
  }
 };
}

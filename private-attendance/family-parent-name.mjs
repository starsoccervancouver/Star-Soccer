import {deny} from './coach-store.mjs';

export function normalizeGuardianName(guardianName){
 if(typeof guardianName!=='string'||/[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(guardianName))deny('INVALID_PARENT_NAME',400);
 const name=guardianName.trim().normalize('NFC');
 if(!/\p{L}/u.test(name)||name.length>120)deny('INVALID_PARENT_NAME',400);
 return name;
}

export function validateParentNameInput(input){
 const byPlayer=Object.hasOwn(input,'playerId'),byFamily=Object.hasOwn(input,'familyId');
 const recordId=id=>typeof id==='string'&&/^rec[A-Za-z0-9]{14}$/.test(id);
 if(byPlayer===byFamily||!recordId(byPlayer?input.playerId:input.familyId))deny('INVALID_REQUEST',400);
 const existing=Object.hasOwn(input,'existingFamilyId'),separate=Object.hasOwn(input,'separateFamily');
 if(existing&&(!byPlayer||!recordId(input.existingFamilyId))||separate&&(!byPlayer||existing||input.separateFamily!==true))deny('INVALID_REQUEST',400);
 const fields={};
 for(const key of ['email','phone']){
  if(!Object.hasOwn(input,key))continue;
  if(!byPlayer)deny('INVALID_REQUEST',400);
  fields[key]=normalizeContactField(key,input[key]);
 }
 return {...input,...fields,guardianName:normalizeGuardianName(input.guardianName)};
}

// The private ledger coordinator serializes this read and write with other Coach Desk changes.
export async function addFamilyParentName(db,{familyId,guardianName:name}){
 const field='Guardian name';
 const rows=await db.list('families',[field],"RECORD_ID()='"+familyId+"'");
 if(!rows.length)deny('FAMILY_NOT_FOUND',404);
 if(rows.length!==1||rows[0].id!==familyId||!rows[0].fields)deny('FAMILY_NAME_UNAVAILABLE',503);
 const existing=rows[0].fields[field]?.trim();
 if(existing){
  if(existing.normalize('NFC')!==name)deny('FAMILY_PARENT_NAME_CHANGED',409);
  return {family:{id:familyId,name:existing},changed:false};
 }
 const saved=await db.save('families',{[field]:name},{id:familyId});
 if(saved?.id!==familyId||saved.fields?.[field]!==name)deny('FAMILY_NAME_UNAVAILABLE',503);
 return {family:{id:familyId,name},changed:true};
}

const contactFields={name:'Guardian name',email:'Email',phone:'Phone'};
const isRecordId=id=>typeof id==='string'&&/^rec[A-Za-z0-9]{14}$/.test(id);

export function normalizeContactField(key,input){
 if(typeof input!=='string'||input.length>254)deny('INVALID_REQUEST',400);
 const value=input.trim();
 if(key==='email'&&value&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))deny('INVALID_FAMILY_EMAIL',400);
 if(key==='phone'&&value&&(!/^[+\d().\s-]+(?:\s*(?:x|ext\.?)\s*\d+)?$/i.test(value)||value.replace(/\D/g,'').length<7||value.length>48))deny('INVALID_FAMILY_PHONE',400);
 return value;
}

export function validateFamilyContact(input){
 const {playerId,familyId,expected,contact}=input;
 if(!isRecordId(familyId)||(playerId!==undefined&&!isRecordId(playerId)))deny('INVALID_REQUEST',400);
 for(const snapshot of [expected,contact]){
  if(!snapshot||typeof snapshot!=='object'||Object.keys(snapshot).length!==3||
     Object.keys(contactFields).some(key=>typeof snapshot[key]!=='string'||snapshot[key].length>254))deny('INVALID_REQUEST',400);
 }
 const changes={};
 for(const key of Object.keys(contactFields)){
  if(contact[key]===expected[key])continue;
  changes[key]=key==='name'?normalizeGuardianName(contact[key]):normalizeContactField(key,contact[key]);
 }
 return {playerId,familyId,expected,changes};
}

export async function saveFamilyContact(db,input){
 const {playerId,familyId,expected,changes}=validateFamilyContact(input);
 const filter="RECORD_ID()='"+familyId+"'";
 const [family]=await db.list('families',[...Object.values(contactFields),'Players'],filter);
 if(family?.id!==familyId)deny('FAMILY_NOT_FOUND',404);
 if(playerId){
  const [player]=await db.list('players',['Family','Player status'],"RECORD_ID()='"+playerId+"'");
  const links=player?.fields?.Family;
  if(player?.id!==playerId||player.fields['Player status']==='Inactive'||!Array.isArray(links)||links.length!==1||
     links[0]!==familyId||!family.fields.Players?.includes(playerId))deny('INCONSISTENT_FAMILY_LINK',409);
 }
 const fields={};
 for(const [key,value] of Object.entries(changes)){
  const field=contactFields[key],current=family.fields[field]||'';
  if(current===value)continue;
  if(current!==expected[key])deny('FAMILY_CONTACT_CHANGED',409);
  fields[field]=value||null;
 }
 if(!Object.keys(fields).length)return {changed:false};
 const [saved]=await db.updateExisting('families',[familyId],fields);
 if(saved?.id!==familyId||Object.entries(fields).some(([field,value])=>(saved.fields?.[field]||null)!==value))deny('FAMILY_CONTACT_UNAVAILABLE',503);
 return {changed:true};
}

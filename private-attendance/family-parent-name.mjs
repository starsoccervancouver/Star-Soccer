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
 return {...input,guardianName:normalizeGuardianName(input.guardianName)};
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

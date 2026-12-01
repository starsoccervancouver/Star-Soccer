const {test}=require('node:test');
const assert=require('node:assert/strict');

test('shared family contact updates only edited fields and rejects stale edits or a changed player link', async ()=>{
 const {saveFamilyContact}=await import('../private-attendance/family-parent-name.mjs');
 const familyId='rec00000000000001',playerId='rec00000000000002';
 const fields={'Guardian name':'Original Guardian',Email:'guardian@example.test',Phone:'604-555-0101',Players:[playerId]};
 let links=[familyId],writes=0;
 const db={
  async list(table){
   return table==='families'?[{id:familyId,fields}]:[{id:playerId,fields:{Family:links,'Player status':'Active'}}];
  },
  async updateExisting(table,ids,patch){
   assert.equal(table,'families');assert.deepEqual(ids,[familyId]);writes++;
   Object.assign(fields,patch);
   return [{id:familyId,fields}];
  }
 };
 const expected={name:'Original Guardian',email:'guardian@example.test',phone:'604-555-0101'};
 const contact={...expected,phone:'',email:'parent@example.test'};
 assert.deepEqual(await saveFamilyContact(db,{playerId,familyId,expected,contact}),{changed:true});
 assert.equal(fields.Phone,null);
 assert.equal(fields.Email,contact.email);
 assert.deepEqual(await saveFamilyContact(db,{playerId,familyId,expected,contact}),{changed:false});
 await assert.rejects(saveFamilyContact(db,{playerId,familyId,expected,contact:{...contact,email:'someone@example.test'}}),{code:'FAMILY_CONTACT_CHANGED'});
 links=['rec00000000000003'];
 await assert.rejects(saveFamilyContact(db,{playerId,familyId,expected,contact}),{code:'INCONSISTENT_FAMILY_LINK'});
 assert.equal(writes,1);
});

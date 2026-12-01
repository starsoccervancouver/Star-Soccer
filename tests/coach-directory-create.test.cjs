const {test} = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');

test('Coach Desk creates standalone records once and checks guardian names before creating a family', async () => {
 const {createDirectoryRecord} = await import('../private-attendance/directory-create.mjs');
 const tables = {players:[],families:[]};
 const writes = [];
 const db = {
  async list(table, fields, filter){
   return tables[table].filter(row => !filter || filter === "RECORD_ID()='" + row.id + "'" || filter === "{Source player ID}='" + row.fields['Source player ID'] + "'");
  },
  async save(table, fields, {key}){
   assert.equal(key,table === 'players' ? 'Source player ID' : 'Notes');
   const row = {id:'rec' + String(writes.length + 1).padStart(14,'0'),fields};
   tables[table].push(row);writes.push(table);
   return row;
  }
 };
 const player = {id:randomUUID(),kind:'player',name:' Fictional Player '};
 const made = await createDirectoryRecord(db,player);
 assert.equal(made.record.name,'Fictional Player');
 assert.equal(made.record.familyId,null);
 assert.equal(tables.players[0].fields['Player status'],'Active');
 assert.deepEqual(await createDirectoryRecord(db,player),{...made,changed:false});
 await assert.rejects(createDirectoryRecord(db,{...player,name:'Different player'}),{code:'DIRECTORY_CREATE_CONFLICT'});

 const family = {id:randomUUID(),kind:'family',name:'Fictional Parent'};
 const contact={...family,email:' guardian@example.test ',phone:' 604-555-0125 '};
 const created = await createDirectoryRecord(db,contact);
 assert.equal(created.record.name,'Fictional Parent');
 assert.equal(tables.families[0].fields.Email,'guardian@example.test');
 assert.equal(tables.families[0].fields.Phone,'604-555-0125');
 assert.deepEqual(await createDirectoryRecord(db,contact),{...created,changed:false});
 await assert.rejects(createDirectoryRecord(db,{...contact,phone:'604-555-0126'}),{code:'DIRECTORY_CREATE_CONFLICT'});
 await assert.rejects(createDirectoryRecord(db,{...contact,id:randomUUID(),email:'invalid'}),{code:'INVALID_FAMILY_EMAIL'});
 await assert.rejects(createDirectoryRecord(db,{...player,email:contact.email}),{code:'INVALID_REQUEST'});
 const other = {...family,id:randomUUID(),name:'fictional  parent'};
 await assert.rejects(createDirectoryRecord(db,other),{code:'DIRECTORY_FAMILY_EXISTS'});
 const separate = await createDirectoryRecord(db,{...other,separateFamily:true});
 assert.notEqual(separate.record.id,created.record.id);
 const linked = {id:randomUUID(),kind:'player',name:'Linked Player',familyId:created.record.id};
 const linkedResult = await createDirectoryRecord(db,linked);
 assert.equal(linkedResult.record.familyId,created.record.id);
 assert.deepEqual(tables.players.at(-1).fields.Family,[created.record.id]);
 assert.deepEqual(await createDirectoryRecord(db,linked),{...linkedResult,changed:false});
 await assert.rejects(createDirectoryRecord(db,{...linked,familyId:separate.record.id}),{code:'DIRECTORY_CREATE_CONFLICT'});
 await assert.rejects(createDirectoryRecord(db,{...linked,id:randomUUID(),familyId:'rec00000000000099'}),{code:'FAMILY_NOT_FOUND'});
 const sameName = {...linked,id:randomUUID(),name:'linked   player'};
 await assert.rejects(createDirectoryRecord(db,sameName),{code:'DIRECTORY_PLAYER_EXISTS'});
 const namesake = await createDirectoryRecord(db,{...sameName,distinctPlayer:true});
 assert.notEqual(namesake.record.id,linkedResult.record.id);
 assert.deepEqual(writes,['players','families','families','players','players']);
});

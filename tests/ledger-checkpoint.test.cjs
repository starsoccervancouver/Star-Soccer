const test=require('node:test'),assert=require('node:assert/strict');
test('a private checkpoint restores and verifies every ledger row without replacing workspace state',async()=>{
 const {openStore}=await import('../private-attendance/sqlite-store.mjs');
 const {importSnapshot}=await import('../private-attendance/native-ledger.mjs');
 const {exportCheckpoint,restoreCheckpoint,checkCheckpoint}=await import('../private-attendance/ledger-checkpoint.mjs');
 const source=openStore(),target=openStore(),checked='2026-12-06T12:00:00Z';
 try{
  importSnapshot(source,{base:'appnaG94HQpEaRios',checked,tables:[{id:'players',name:'Players',primaryFieldId:'name',fields:[{id:'name',name:'Player',type:'singleLineText'}],expected:1,records:[{id:'sample',createdTime:checked,cellValuesByFieldId:{name:'Fixture player'}}]}]});
  const copy=exportCheckpoint(source),expected=checkCheckpoint(source,copy.id);
  target.run('CREATE TABLE private_marker(value TEXT)');target.run('INSERT INTO private_marker VALUES(?)','unchanged');
  assert.deepEqual(restoreCheckpoint(target,copy),expected);
  assert.deepEqual(restoreCheckpoint(target,copy),expected);
  const altered=structuredClone(copy);altered.data[2][0][4]='different';
  assert.throws(()=>restoreCheckpoint(target,altered),/Invalid checkpoint/);
  assert.equal(target.get('SELECT value FROM private_marker').value,'unchanged');
  target.run('UPDATE ol_record SET label=?','different');assert.throws(()=>checkCheckpoint(target,copy.id),/verification failed/);
 }finally{source.close();target.close();}
});

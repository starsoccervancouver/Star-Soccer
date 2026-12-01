const {test} = require('node:test');
const assert = require('node:assert/strict');

const id = n => 'rec' + String(n).padStart(14,'0');
const playerId = id(1), siblingId = id(2), existingId = id(3), newId = id(4);
const parent = 'Ana Díaz';
function ledger({existing = false, failAfter, initialLinks = []} = {}) {
  const players = new Map([[playerId,{Player:'Lee','Player status':'Active',Family:initialLinks}]]);
  const families = new Map();
  if (existing) {
    families.set(existingId,{Family:'Díaz household','Guardian name':parent,Players:[siblingId]});
    players.set(siblingId,{Player:'Alex',Family:[existingId]});
  }
  const writes = [];
  return {
    players, families, writes,
    async list(table,fields,filter) {
      const map = table === 'players' ? players : families;
      const result = [...map].filter(([key]) => !filter || filter.includes("'" + key + "'"));
      return result.map(([id,data]) => ({id,fields:structuredClone(data)}));
    },
    async save(table,fields,options) {
      const map = table === 'players' ? players : families;
      let key = options.id;
      if (!key) {
        assert.equal(options.key,'Notes');
        key = [...map].find(([,data]) => data.Notes === fields.Notes)?.[0] || newId;
      }
      const value = {...map.get(key),...fields};
      map.set(key,value);
      if (table === 'families' && fields.Players) {
        for (const pid of fields.Players) players.get(pid).Family = [key];
      } else if (table === 'players' && fields.Family) {
        families.get(fields.Family[0]).Players.push(key);
      }
      writes.push({table,fields:structuredClone(fields),key});
      if (failAfter === writes.length) throw Error('response lost');
      return {id:key,fields:structuredClone(value)};
    }
  };
}

test('creating a family saves the contact and player link atomically and recovers a lost response', async () => {
  const {addParentForUnlinkedPlayer:save} = await import('../private-attendance/unlinked-player-parent.mjs');
  for (const failAfter of [undefined,1]) {
    const db = ledger({failAfter});
    const input = {playerId,guardianName:parent,email:' parent@example.test ',phone:'604-555-0125'};
    if (failAfter) await assert.rejects(save(db,input),/response lost/);
    const result = await save(db,input);
    assert.equal(result.id,newId);
    assert.equal(result.name,parent);
    assert.deepEqual(db.families.get(newId),{Family:'Ana Díaz family','Guardian name':parent,Players:[playerId],Email:'parent@example.test',Phone:'604-555-0125',Notes:'Family created in Coach Desk for player record ' + playerId + '.'});
    assert.deepEqual(db.players.get(playerId).Family,[newId]);
    assert.equal(db.writes.length,1);
    assert.equal((await save(db,input)).changed,false);
    assert.equal(db.writes.length,1);
  }
});

test('matching names require a deliberate choice and return the linked players to distinguish households', async () => {
  const {addParentForUnlinkedPlayer:save} = await import('../private-attendance/unlinked-player-parent.mjs');
  const db = ledger({existing:true});
  const input = {playerId,guardianName:'ANA DÍAZ'};
  await assert.rejects(save(db,input),e => {
    assert.equal(e.code,'PARENT_FAMILY_CHOICE_REQUIRED');
    assert.deepEqual(e.candidates,[{id:existingId,name:parent,players:['Alex']}]);
    return true;
  });
  assert.equal(db.writes.length,0);
  await assert.rejects(save(db,{...input,existingFamilyId:id(77)}),{code:'FAMILY_PARENT_NAME_CHANGED'});
  assert.equal((await save(db,{...input,existingFamilyId:existingId})).name,parent);
  assert.deepEqual(db.writes,[{table:'players',fields:{Family:[existingId]},key:playerId}]);
  assert.deepEqual(db.families.get(existingId).Players,[siblingId,playerId]);
  assert.equal((await save(db,{...input,existingFamilyId:existingId})).changed,false);

  const other = ledger({existing:true});
  const separate = {...input,separateFamily:true};
  await assert.rejects(save(db,separate),{code:'FAMILY_PARENT_NAME_CHANGED'});
  assert.equal((await save(other,separate)).id,newId);
  other.families.get(newId).Notes += '\nOwner contact note';
  assert.equal((await save(other,separate)).changed,false);
  assert.deepEqual(other.families.get(existingId).Players,[siblingId]);
  other.families.get(newId).Players = [];
  other.players.get(playerId).Family = [];
  await assert.rejects(save(other,separate),{code:'INCONSISTENT_FAMILY_LINK'});
  assert.equal(other.writes.length,1);
});

test('refuses to relink changed or inconsistent records and ignores inactive or missing players', async () => {
  const {addParentForUnlinkedPlayer:save} = await import('../private-attendance/unlinked-player-parent.mjs');
  const db = ledger({existing:true,initialLinks:[existingId]});
  const input = {playerId,guardianName:'Different parent'};
  await assert.rejects(save(db,input),{code:'INCONSISTENT_FAMILY_LINK'});
  db.families.get(existingId).Players.push(playerId);
  await assert.rejects(save(db,input),{code:'FAMILY_PARENT_NAME_CHANGED'});
  db.players.get(playerId)['Player status'] = 'Inactive';
  await assert.rejects(save(db,input),{code:'PLAYER_NOT_FOUND'});
  await assert.rejects(save(db,{...input,playerId:id(91)}),{code:'PLAYER_NOT_FOUND'});
  assert.equal(db.writes.length,0);
});

test('choosing a matching family fills missing contacts and preserves existing ones', async () => {
  const {addParentForUnlinkedPlayer:save} = await import('../private-attendance/unlinked-player-parent.mjs');
  const db = ledger({existing:true});
  db.families.get(existingId).Email='Parent@example.test';
  const input={playerId,guardianName:parent,existingFamilyId:existingId,phone:'604-555-0125'};
  await assert.rejects(save(db,{...input,email:'other@example.test'}),{code:'PARENT_CONTACT_CONFLICT'});
  await assert.rejects(save(db,{...input,phone:'123'}),{code:'INVALID_FAMILY_PHONE'});
  assert.equal(db.writes.length,0);
  const contact={...input,email:'parent@example.test'};
  const linked=await save(db,contact);
  assert.equal(linked.id,existingId);
  assert.deepEqual(db.writes,[
    {table:'families',fields:{Phone:input.phone},key:existingId},
    {table:'players',fields:{Family:[existingId]},key:playerId}
  ]);
  assert.equal(db.families.get(existingId).Email,'Parent@example.test');
  assert.equal((await save(db,contact)).changed,false);
});

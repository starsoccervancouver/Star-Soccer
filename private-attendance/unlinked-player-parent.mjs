import {CoachError,deny} from './coach-store.mjs';
import {validateParentNameInput} from './family-parent-name.mjs';

const recordId = /^rec[A-Za-z0-9]{14}$/;
const familyFields = ['Guardian name','Players','Notes'];
const playerFields = ['Player','Player status','Family'];
const idFilter = id => "RECORD_ID()='" + id + "'";
const nameKey = value => (value ?? '').trim().normalize('NFC').replace(/\s+/gu,' ').toLocaleLowerCase('en-CA');

async function currentPlayer(db, id) {
  const [row] = await db.list('players', playerFields, idFilter(id));
  if (row?.id !== id || !row.fields.Player?.trim() || row.fields['Player status'] === 'Inactive') deny('PLAYER_NOT_FOUND',404);
  return row.fields;
}

export function validatePlayerFamilyLink(input) {
  if (!input || ![input.playerId,input.familyId].every(id => typeof id === 'string' && recordId.test(id))) deny('INVALID_REQUEST',400);
  return {playerId:input.playerId, familyId:input.familyId};
}

export async function linkPlayerToExistingFamily(db, input) {
  const {playerId, familyId} = validatePlayerFamilyLink(input);
  const families = await db.list('families',['Players']);
  if (!families.some(family => family.id === familyId)) deny('FAMILY_NOT_FOUND',404);
  const claiming = families.filter(family => family.fields.Players?.includes(playerId));
  // Read the player last, immediately before the serialized write.
  const player = await currentPlayer(db, playerId);
  const links = player.Family ?? [];
  if (!Array.isArray(links)) deny('INCONSISTENT_FAMILY_LINK',409);
  if (links.length || claiming.length) {
    if (links.length === 1 && links[0] === familyId && claiming.length === 1 && claiming[0].id === familyId) {
      return {playerId, familyId, changed:false};
    }
    deny('INCONSISTENT_FAMILY_LINK',409);
  }
  // Updating only the player's link leaves siblings and the contact record intact.
  const saved = await db.save('players',{Family:[familyId]},{id:playerId});
  if (saved?.id !== playerId || saved.fields?.Family?.length !== 1 || saved.fields.Family[0] !== familyId) deny('FAMILY_LINK_UNAVAILABLE',503);
  const [confirmed] = await db.list('families',['Players'],idFilter(familyId));
  if (confirmed?.id !== familyId || !confirmed.fields.Players?.includes(playerId)) deny('FAMILY_LINK_UNAVAILABLE',503);
  return {playerId, familyId, changed:true};
}

async function describeMatches(db, matches) {
  const ids = [...new Set(matches.flatMap(row => row.fields.Players || []).filter(id => recordId.test(id)))];
  const byId = new Map();
  for (let i = 0; i < ids.length; i += 100) {
    const batch = ids.slice(i,i + 100);
    const predicates = batch.map(idFilter);
    const rows = await db.list('players',playerFields,predicates.length === 1 ? predicates[0] : 'OR(' + predicates.join(',') + ')');
    for (const row of rows) byId.set(row.id,row.fields);
  }
  return matches.map(({id,fields}) => ({
    id, name:fields['Guardian name'].trim(),
    players:(fields.Players || []).map(pid => byId.get(pid))
      .filter(p => p?.Family?.length === 1 && p.Family[0] === id && p['Player status'] !== 'Inactive' && p.Player?.trim())
      .map(p => p.Player.trim())
  }));
}

// The coordinator serializes parent changes. A new family, its ordinary display label
// and its reciprocal player link are saved in one request, including a stable source note.
export async function addParentForUnlinkedPlayer(db, input) {
  const {playerId, guardianName, existingFamilyId, separateFamily} = validateParentNameInput(input);
  if (!playerId) deny('INVALID_REQUEST',400);
  const sourceNote = 'Family created in Coach Desk for player record ' + playerId + '.';
  const createdForPlayer = row => (row.fields.Notes || '').split(/\r?\n/).includes(sourceNote);
  const player = await currentPlayer(db,playerId);
  const families = await db.list('families',familyFields);
  const claiming = families.filter(row => row.fields.Players?.includes(playerId));
  const links = player.Family || [];
  const exactName = nameKey(guardianName);
  let family;

  if (links.length || claiming.length) {
    if (links.length !== 1 || claiming.length !== 1 || claiming[0].id !== links[0]) deny('INCONSISTENT_FAMILY_LINK',409);
    family = claiming[0];
    if (nameKey(family.fields['Guardian name']) !== exactName || existingFamilyId && family.id !== existingFamilyId) {
      deny('FAMILY_PARENT_NAME_CHANGED',409);
    }
    // A stale "separate family" choice cannot silently accept a same-named household
    // another editor linked while the chooser was open.
    if (separateFamily && !createdForPlayer(family)) {
      deny('FAMILY_PARENT_NAME_CHANGED',409);
    }
  } else {
    const matches = families.filter(row => nameKey(row.fields['Guardian name']) === exactName);
    if (existingFamilyId) {
      family = matches.find(row => row.id === existingFamilyId);
      if (!family) deny('FAMILY_PARENT_NAME_CHANGED',409);
    } else if (matches.length && !separateFamily) {
      const error = new CoachError('PARENT_FAMILY_CHOICE_REQUIRED',409);
      error.candidates = await describeMatches(db,matches);
      throw error;
    }
    // Catch a manual link made while the family directory was being read.
    if ((await currentPlayer(db,playerId)).Family?.length) deny('FAMILY_PARENT_NAME_CHANGED',409);
    if (family) {
      const saved = await db.save('players',{Family:[family.id]},{id:playerId});
      if (saved?.id !== playerId || saved.fields?.Family?.length !== 1 || saved.fields.Family[0] !== family.id) deny('FAMILY_NAME_UNAVAILABLE',503);
    } else {
      if (families.some(createdForPlayer)) deny('INCONSISTENT_FAMILY_LINK',409);
      family = await db.save('families',{Family:guardianName + ' family','Guardian name':guardianName,Players:[playerId],Notes:sourceNote},{key:'Notes'});
      if (!recordId.test(family?.id) || family.fields?.['Guardian name'] !== guardianName ||
          !createdForPlayer(family) || !family.fields.Players?.includes(playerId)) deny('FAMILY_NAME_UNAVAILABLE',503);
    }
  }

  return {id:family.id,name:family.fields['Guardian name'].trim(),changed:!links.length};
}

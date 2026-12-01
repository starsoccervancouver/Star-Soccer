import {CoachError,deny} from './coach-store.mjs';
import {validateParentNameInput} from './family-parent-name.mjs';

const recordId = /^rec[A-Za-z0-9]{14}$/;
const familyFields = ['Guardian name','Players','Notes','Email','Phone'];
const playerFields = ['Player','Player status','Family'];
const idFilter = id => "RECORD_ID()='" + id + "'";
const nameKey = value => (value ?? '').trim().normalize('NFC').replace(/\s+/gu,' ').toLocaleLowerCase('en-CA');

async function currentPlayer(db, id, fields = playerFields) {
  const [row] = await db.list('players', fields, idFilter(id));
  if (row?.id !== id || !row.fields.Player?.trim() || row.fields['Player status'] === 'Inactive') deny('PLAYER_NOT_FOUND',404);
  return row.fields;
}

export function validatePlayerFamilyLink(input) {
  const valid = id => typeof id === 'string' && recordId.test(id);
  if (!input || !valid(input.playerId)) deny('INVALID_REQUEST',400);
  const {playerId,familyId,expectedFamilyId} = input;
  if (Object.hasOwn(input,'transferFinances') && (input.transferFinances !== true || !valid(familyId) || !valid(expectedFamilyId))) deny('INVALID_REQUEST',400);
  if (Object.hasOwn(input,'expectedFamilyId')) {
    if (!valid(expectedFamilyId) || familyId === expectedFamilyId || (familyId !== null && !valid(familyId))) deny('INVALID_REQUEST',400);
    return {playerId,familyId,expectedFamilyId,...(input.transferFinances && {transferFinances:true})};
  }
  if (!valid(familyId)) deny('INVALID_REQUEST',400);
  return {playerId,familyId};
}

const matchesFamily = (links,id) => Array.isArray(links) && (id === null ? links.length === 0 : links.length === 1 && links[0] === id);

export async function readPlayerFamilyLink(db, {playerId,familyId,expectedFamilyId = null}) {
  const affectedIds = [expectedFamilyId,familyId].filter(Boolean);
  const families = await db.list('families',['Players']);
  if (affectedIds.some(id => !families.some(family => family.id === id))) deny('FAMILY_NOT_FOUND',404);
  const claiming = [];
  for (const family of families) {
    const members = family.fields.Players ?? [];
    if (Array.isArray(members)) {
      if (members.includes(playerId)) claiming.push(family.id);
    } else if (affectedIds.includes(family.id) || members === playerId || members.id === playerId) {
      deny('INCONSISTENT_FAMILY_LINK',409);
    }
  }
  // Read the player last, immediately before the serialized write.
  const player = await currentPlayer(db, playerId);
  const linked = claiming[0] ?? null;
  if (!matchesFamily(player.Family ?? [],linked) || !matchesFamily(claiming,linked)) deny('INCONSISTENT_FAMILY_LINK',409);
  return linked;
}

export async function linkPlayerToExistingFamily(db, input, familyReference) {
  const {playerId, familyId, expectedFamilyId = null} = validatePlayerFamilyLink(input);
  const linked = await readPlayerFamilyLink(db,input);
  if (linked === familyId) return {playerId, familyId, changed:false};
  if (linked !== expectedFamilyId) deny('INCONSISTENT_FAMILY_LINK',409);

  // A move is one PATCH on the player's link. Airtable maintains both reciprocal lists.
  const changes = {Family:familyId ? [familyId] : []};
  if (familyReference !== undefined) changes['Family reference'] = familyReference;
  const saved = await db.save('players',changes,{id:playerId});
  if (saved?.id !== playerId || !saved.fields || !matchesFamily(saved.fields.Family ?? [],familyId)) deny('FAMILY_LINK_UNAVAILABLE',503);
  const affectedIds = [expectedFamilyId,familyId].filter(Boolean);
  const predicates = affectedIds.map(idFilter);
  const filter = predicates.length === 1 ? predicates[0] : 'OR(' + predicates.join(',') + ')';
  const fields = familyReference === undefined ? playerFields : [...playerFields,'Family reference'];
  const [confirmed,updated] = await Promise.all([db.list('families',['Players'],filter),currentPlayer(db,playerId,fields)]);
  if ((familyReference !== undefined && updated['Family reference'] !== familyReference) || !matchesFamily(updated.Family ?? [],familyId) || affectedIds.some(id => {
    const family = confirmed.find(row => row.id === id);
    if (!family) return true;
    const members = family.fields.Players ?? [];
    return !Array.isArray(members) || members.includes(playerId) !== (id === familyId);
  })) deny('FAMILY_LINK_UNAVAILABLE',503);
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
  const {playerId, guardianName, existingFamilyId, separateFamily, email, phone} = validateParentNameInput(input);
  if (!playerId) deny('INVALID_REQUEST',400);
  const sourceNote = 'Family created in Coach Desk for player record ' + playerId + '.';
  const createdForPlayer = row => (row.fields.Notes || '').split(/\r?\n/).includes(sourceNote);
  const player = await currentPlayer(db,playerId);
  const families = await db.list('families',familyFields);
  const claiming = families.filter(row => row.fields.Players?.includes(playerId));
  const links = player.Family || [];
  const exactName = nameKey(guardianName);
  const contact = {...(email && {Email:email}), ...(phone && {Phone:phone})};
  const confirmContact = row => Object.entries(contact).every(([field,value]) => row.fields?.[field] === value);
  async function fillContact(family){
    const changes = {};
    for(const [field,value] of Object.entries(contact)){
      const existing=family.fields[field]?.trim();
      if(!existing){
        changes[field]=value;
        continue;
      }
      const key=text=>field==='Email'?text.toLowerCase():text.replace(/\D/g,'');
      if(key(existing)!==key(value))deny('PARENT_CONTACT_CONFLICT',409);
    }
    if(!Object.keys(changes).length)return false;
    const saved=await db.save('families',changes,{id:family.id});
    if(saved?.id!==family.id||Object.entries(changes).some(([field,value])=>saved.fields?.[field]!==value))deny('FAMILY_NAME_UNAVAILABLE',503);
    return true;
  }
  let family, contactChanged=false;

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
    contactChanged=await fillContact(family);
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
      contactChanged=await fillContact(family);
      const saved = await db.save('players',{Family:[family.id]},{id:playerId});
      if (saved?.id !== playerId || saved.fields?.Family?.length !== 1 || saved.fields.Family[0] !== family.id) deny('FAMILY_NAME_UNAVAILABLE',503);
    } else {
      if (families.some(createdForPlayer)) deny('INCONSISTENT_FAMILY_LINK',409);
      family = await db.save('families',{Family:guardianName + ' family','Guardian name':guardianName,Players:[playerId],Notes:sourceNote,...contact},{key:'Notes'});
      if (!recordId.test(family?.id) || family.fields?.['Guardian name'] !== guardianName ||
          !createdForPlayer(family) || !family.fields.Players?.includes(playerId) || !confirmContact(family)) deny('FAMILY_NAME_UNAVAILABLE',503);
    }
  }

  return {id:family.id,name:family.fields['Guardian name'].trim(),changed:!links.length||contactChanged};
}

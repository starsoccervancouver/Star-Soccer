import {deny} from './coach-store.mjs';
import {normalizeGuardianName} from './family-parent-name.mjs';

const recordId = /^rec[A-Za-z0-9]{14}$/;
const nameKey = name => (name || '').trim().normalize('NFC').replace(/\s+/gu,' ').toLocaleLowerCase('en-CA');

export function validateDirectoryCreate(input) {
  const {id, kind, name, separateFamily, familyId, distinctPlayer} = input;
  if (typeof id !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(id) ||
      !['player','family'].includes(kind) ||
      (Object.hasOwn(input,'familyId') && (kind !== 'player' || typeof familyId !== 'string' || !recordId.test(familyId))) ||
      (Object.hasOwn(input,'distinctPlayer') && (kind !== 'player' || !familyId || distinctPlayer !== true)) ||
      (Object.hasOwn(input,'separateFamily') && (kind !== 'family' || separateFamily !== true))) deny('INVALID_REQUEST',400);
  return {id, kind, name:normalizeGuardianName(name), ...(separateFamily && {separateFamily}), ...(familyId && {familyId}), ...(distinctPlayer && {distinctPlayer})};
}

export async function createDirectoryRecord(db, input) {
  const {id, kind, name, separateFamily, familyId, distinctPlayer} = validateDirectoryCreate(input);
  const player = kind === 'player';
  const table = player ? 'players' : 'families';
  const nameField = player ? 'Player' : 'Guardian name';
  const keyField = player ? 'Source player ID' : 'Notes';
  const key = player ? 'coach:' + id : 'Family created in Coach Desk. Reference: ' + id;
  const familyMatches = fields => {
    const links = fields?.Family ?? [];
    return Array.isArray(links) && (familyId ? links.length === 1 && links[0] === familyId : links.length === 0);
  };
  const matches = await db.list(table,[nameField,keyField,...(player ? ['Family'] : [])],player ? "{Source player ID}='" + key + "'" : undefined);
  const prior = matches.filter(row => row.fields[keyField] === key);
  if (prior.length > 1 || prior.length === 1 && (prior[0].fields[nameField] !== name || player && !familyMatches(prior[0].fields))) deny('DIRECTORY_CREATE_CONFLICT',409);
  if (!prior.length && !player && !separateFamily && matches.some(row => nameKey(row.fields[nameField]) === nameKey(name))) {
    deny('DIRECTORY_FAMILY_EXISTS',409);
  }
  if (familyId && !prior.length) {
    const [families, players] = await Promise.all([
      db.list('families',['Family'],"RECORD_ID()='" + familyId + "'"),
      distinctPlayer ? [] : db.list('players',['Player','Player status'])
    ]);
    if (families[0]?.id !== familyId) deny('FAMILY_NOT_FOUND',404);
    if (players.some(row => row.fields['Player status'] !== 'Inactive' && nameKey(row.fields.Player) === nameKey(name))) {
      deny('DIRECTORY_PLAYER_EXISTS',409);
    }
  }
  const fields = player ? {Player:name,'Player status':'Active',...(familyId && {Family:[familyId]})} : {Family:name + ' family','Guardian name':name};
  const saved = prior[0] || await db.save(table,{...fields,[keyField]:key},{key:keyField});
  if (!recordId.test(saved?.id || '') || saved.fields?.[nameField] !== name || saved.fields[keyField] !== key || player && !familyMatches(saved.fields)) deny('DIRECTORY_CREATE_UNAVAILABLE',503);
  return {record:{id:saved.id,name,...(player && {familyId:familyId ?? null})},changed:!prior.length};
}

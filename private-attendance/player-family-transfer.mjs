import {CoachError,deny} from './coach-store.mjs';
import {planPlayerFamilyFinances} from './player-family-finances.mjs';
import {linkPlayerToExistingFamily,readPlayerFamilyLink,validatePlayerFamilyLink} from './unlinked-player-parent.mjs';

const tables = ['bookings','payments','enrollments'];
const counts = plan => ({bookings:plan.bookings.length,payments:plan.payments.length});
const sameIds = (left,right) => left.length===right.length && left.every((id,i)=>right[i]===id);
const pendingMove = row => ({playerId:row.player,expectedFamilyId:row.source,familyId:row.destination});
const review = (issues,move) => {
  const error = new CoachError('FAMILY_TRANSFER_REVIEW',409);
  error.issues = issues;
  if (move) error.pendingMove = move;
  throw error;
};
const interrupted = (code,status,move) => {
  const error = new CoachError(code,status);
  error.pendingMove = move;
  throw error;
};

function checkPlan(current,plan,move) {
  if (current.issues.length) review(current.issues,move);
  if (plan.familyReference!==current.familyReference || plan.evidence!==current.evidence ||
      tables.some(table=>!sameIds(plan[table],current[table]))) {
    review([{kind:'transfer',reference:'Family move',reason:'The ledger changed while this move was in progress. Review the linked bookings and payments before retrying.'}],move);
  }
}

export function touchesPayment(input,playerId,plan) {
  return input.playerId===playerId || plan.payments.includes(input.receiptId) ||
    plan.bookings.includes(input.fromBookingId) || input.items?.some(item=>item.playerId===playerId || plan.bookings.includes(item.bookingId));
}

// Only the single ledger writer calls this service. Its durable plan survives a worker restart
// or an Airtable write whose response was lost. Membership changes after the financial rows.
export function createPlayerFamilyWriter(db,store) {
  store.run('CREATE TABLE IF NOT EXISTS player_family_transfers(player TEXT PRIMARY KEY, source TEXT NOT NULL, destination TEXT NOT NULL, plan TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0)');

  function guardPayment(input) {
    for (const row of store.all('SELECT * FROM player_family_transfers WHERE done=0')) {
      if (touchesPayment(input,row.player,JSON.parse(row.plan))) deny('FAMILY_TRANSFER_IN_PROGRESS',409);
    }
  }

  function guardUnfinishedPayments(playerId,plan) {
    // This table is created lazily when the first Coach Desk receipt is saved.
    if (!store.get("SELECT name FROM sqlite_master WHERE type='table' AND name='booking_payment_commands'")) return;
    for (const row of store.all('SELECT plan FROM booking_payment_commands WHERE done=0')) {
      if (touchesPayment(JSON.parse(row.plan),playerId,plan)) {
        review([{kind:'payment',reference:'Pending payment',reason:'Finish saving the pending payment for this player before moving their records.'}]);
      }
    }
  }

  async function applyRows(plan,move) {
    for (const table of tables) {
      const ids = plan[table];
      const fields = table==='enrollments' ? ['Family'] : ['Family','Family reference'];
      for (let offset=0;offset<ids.length;offset+=75) {
        const batch=ids.slice(offset,offset+75);
        const filters=batch.map(id=>"RECORD_ID()='"+id+"'");
        const current=await db.list(table,fields,filters.length===1?filters[0]:'OR('+filters.join(',')+')');
        const byId=new Map(current.map(row=>[row.id,row.fields]));
        const update=[];
        for (const id of batch) {
          const row=byId.get(id), links=row?.Family ?? [];
          if (!row || !Array.isArray(links) || links.length>1) interrupted('FAMILY_TRANSFER_PENDING',503,move);
          const owner=links[0] ?? null;
          if (owner===move.familyId && (table==='enrollments' || row['Family reference']===plan.familyReference)) continue;
          if (owner !== plan.originalFamilies[table][id]) interrupted('FAMILY_TRANSFER_PENDING',503,move);
          if (table!=='enrollments' && (row['Family reference'] || null)!==plan.originalReferences[table][id]) interrupted('FAMILY_TRANSFER_PENDING',503,move);
          update.push(id);
        }
        const changes={Family:[move.familyId]};
        if (table!=='enrollments') changes['Family reference']=plan.familyReference;
        for (let start=0;start<update.length;start+=10) {
          const ids=update.slice(start,start+10);
          const saved=await db.updateExisting(table,ids,changes);
          if (ids.some(id=>!saved.some(row=>row.id===id && row.fields?.Family?.length===1 && row.fields.Family[0]===move.familyId &&
            (table==='enrollments' || row.fields['Family reference']===plan.familyReference)))) interrupted('FAMILY_TRANSFER_PENDING',503,move);
        }
      }
    }
  }

  async function finish(row,currentFamily,fresh=false) {
    const move=pendingMove(row);
    let plan=JSON.parse(row.plan);
    try {
      if (currentFamily!==row.source && currentFamily!==row.destination) interrupted('FAMILY_TRANSFER_IN_PROGRESS',409,move);
      if (!fresh) {
        const updated=await planPlayerFamilyFinances(db,move,plan);
        // A new receipt or booking can arrive while a transfer awaits retry.
        // Extend the durable plan only if all prior evidence still agrees.
        const additions=tables.some(table=>updated[table].length>plan[table].length);
        if (additions && !updated.issues.length && updated.familyReference===plan.familyReference &&
          tables.every(table=>plan[table].every(id=>updated[table].includes(id))) &&
          Object.entries(plan.evidenceByRecord).every(([key,value])=>updated.evidenceByRecord[key]===value)) {
          plan=updated;
          store.run('UPDATE player_family_transfers SET plan=? WHERE player=?',JSON.stringify(plan),row.player);
        } else checkPlan(updated,plan,move);
      }
      await applyRows(plan,move);
      const confirmed=await planPlayerFamilyFinances(db,move,plan,true);
      checkPlan(confirmed,plan,move);
      if (currentFamily===row.source) await linkPlayerToExistingFamily(db,move,plan.familyReference);
      else {
        const [player]=await db.list('players',['Family reference'],"RECORD_ID()='"+row.player+"'");
        if (player?.id!==row.player || player.fields['Family reference']!==plan.familyReference || await readPlayerFamilyLink(db,move)!==row.destination) interrupted('FAMILY_TRANSFER_PENDING',503,move);
      }
      const transferred=counts(plan);
      store.run('UPDATE player_family_transfers SET done=1,plan=? WHERE player=?',JSON.stringify(transferred),row.player);
      return {playerId:row.player,familyId:row.destination,changed:true,transferred};
    } catch(error) {
      if (error instanceof CoachError && error.pendingMove) throw error;
      interrupted('FAMILY_TRANSFER_PENDING',503,move);
    }
  }

  async function change(raw) {
    const input=validatePlayerFamilyLink(raw);
    const {playerId,expectedFamilyId:source,familyId:destination}=input;
    const previous=store.get('SELECT * FROM player_family_transfers WHERE player=?',playerId);
    const matching=previous && previous.source===source && previous.destination===destination;
    if (previous && !previous.done) {
      const move=pendingMove(previous),linked=await readPlayerFamilyLink(db,move);
      if (!matching && linked!==previous.destination) interrupted('FAMILY_TRANSFER_IN_PROGRESS',409,move);
      const completed=await finish(previous,linked);
      if (matching) return completed;
    }
    if (!source || !destination) {
      const result=await linkPlayerToExistingFamily(db,input);
      if (result.changed && previous) store.run('DELETE FROM player_family_transfers WHERE player=? AND done=1',playerId);
      return result;
    }
    const current=await readPlayerFamilyLink(db,input);
    if (current===destination) {
      const transferred=matching && previous.done ? JSON.parse(previous.plan) : {bookings:0,payments:0};
      return {playerId,familyId:destination,changed:false,transferred};
    }
    if (current!==source) deny('INCONSISTENT_FAMILY_LINK',409);
    const plan=await planPlayerFamilyFinances(db,input);
    if (plan.issues.length) review(plan.issues);
    guardUnfinishedPayments(playerId,plan);
    if (await readPlayerFamilyLink(db,input)!==source) deny('INCONSISTENT_FAMILY_LINK',409);
    const row={player:playerId,source,destination,plan:JSON.stringify(plan)};
    store.run('INSERT OR REPLACE INTO player_family_transfers(player,source,destination,plan,done) VALUES(?,?,?,?,0)',row.player,source,destination,row.plan);
    return finish(row,current,true);
  }
  const active=playerId=>!!store.get('SELECT player FROM player_family_transfers WHERE player=? AND done=0',playerId);
  const heldPlayers=()=>new Set(store.all('SELECT player FROM player_family_transfers WHERE done=0').map(row=>row.player));
  return {change,guardPayment,active,heldPlayers};
}

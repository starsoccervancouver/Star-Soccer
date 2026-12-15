// Roles are always resolved from this installation's current account.
// "admin" with family access is the existing super admin representation.
import {deny} from './coach-store.mjs';

export function academyAccess(coaches,actor,level='read') {
  if (!actor?.email) deny('OWNER_ONLY');
  const fresh=coaches.actor(actor.email);
  if (fresh.sessionVersion!==actor.sessionVersion || fresh.role!==actor.role ||
      !!fresh.familyAccess!==!!actor.familyAccess) deny('OWNER_ONLY');
  if (fresh.role==='owner' && fresh.email===coaches.ownerEmail) return fresh;
  if (fresh.role==='admin' && (level==='read'||(level==='manage' && fresh.familyAccess))) return fresh;
  deny('OWNER_ONLY');
}

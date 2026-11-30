import {createHash, randomUUID} from 'node:crypto';
import {assessmentForm, checkCollection, matchCounts, readyForApproval, reportBasis, validatePacket} from './assessment-packet.mjs';

export const assessmentMessages = {
  ASSESSMENT_SIZE:'This assessment is too large to save. Shorten long notes or retain a source reference.',
  INVALID_ASSESSMENT:'Check the fields and linked moments. Each scored moment needs a source, sample, time, action and priority.',
  ASSESSMENT_PERMISSION:'Confirm permission for the selected source type and record who confirmed it in Intake before adding match observations or footage.',
  ASSESSMENT_WAITING:'Enter the missing information and where to resume in Intake.',
  ASSESSMENT_UNAVAILABLE:'This player or assessment is unavailable to your account.',
  ASSESSMENT_SESSION:'Choose a booked session for this player.',
  ASSESSMENT_CHANGED:'Another edit was saved. Reopen the latest version before editing again.',
  ASSESSMENT_LEAD_ONLY:'The assigned coach approves the player report.',
  ASSESSMENT_APPROVAL_NEEDED:'Have the assigned coach approve the report before advancing this case.',
  ASSESSMENT_REPORT_INCOMPLETE:'Check the player goal, permissions, baseline source and referenced moments. Each priority needs an objective, cue, opportunity and success definition. Include a strength and a player-friendly summary.',
  ASSESSMENT_REVIEW_INCOMPLETE:'Record delivered training, comparable match opportunities, context and the next coaching decision before marking this case reviewed.'
};

export function createCoachAssessments({store, coaches, deny, audit, clock}) {
  store.run(`CREATE TABLE IF NOT EXISTS coach_assessments (
    id TEXT PRIMARY KEY, player_id TEXT NOT NULL, player_name TEXT NOT NULL,
    lead TEXT NOT NULL REFERENCES coach_users(email), created_by TEXT NOT NULL REFERENCES coach_users(email),
    request_id TEXT NOT NULL, create_hash TEXT NOT NULL, last_hash TEXT NOT NULL, packet TEXT NOT NULL,
    approval TEXT, updated_by TEXT NOT NULL, updated_at TEXT NOT NULL, version INTEGER NOT NULL,
    UNIQUE(created_by,request_id));
    CREATE INDEX IF NOT EXISTS coach_assessments_lead ON coach_assessments(lead,updated_at);
    CREATE INDEX IF NOT EXISTS coach_assessment_history ON coach_audit(target) WHERE action='assessment-saved';`);
  const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
  const visible = 'NOT EXISTS (SELECT 1 FROM removed_player_profiles r WHERE r.player_id=a.player_id) AND (a.lead=? OR ?=1)';
  function access(actor) { return [actor.email, Number(coaches.full(actor))]; }
  function rowFor(actor, id) {
    if (!uuid(id)) deny('INVALID_ASSESSMENT', 400);
    const row = store.get('SELECT a.* FROM coach_assessments a WHERE a.id=? AND ' + visible, id, ...access(actor));
    if (!row) deny('ASSESSMENT_UNAVAILABLE', 404);
    return row;
  }
  function read(actor, id) {
    const row = rowFor(actor, id), packet = JSON.parse(row.packet);
    const history = store.all("SELECT actor_email AS coach,occurred_at AS at,detail FROM coach_audit WHERE target=? AND action='assessment-saved' ORDER BY CAST(json_extract(detail,'$.version') AS INTEGER) DESC", id)
      .map(({detail,...event}) => ({...event, ...JSON.parse(detail)}));
    return {id, playerId:row.player_id, playerName:row.player_name, lead:row.lead, version:row.version,
      packet, approval:JSON.parse(row.approval), counts:matchCounts(packet), history};
  }
  return {
    assessmentDesk(actor) {
      const fresh = coaches.actor(actor.email);
      const cases = store.all(`SELECT a.id,a.player_id AS playerId,a.player_name AS playerName,a.lead,u.name AS coach,
        json_extract(a.packet,'$.intake.stage') AS stage,json_extract(a.packet,'$.intake.next') AS next,
        json_extract(a.packet,'$.priorities[0].title') AS priority,a.updated_at AS updatedAt
        FROM coach_assessments a JOIN coach_users u ON u.email=a.lead WHERE ` + visible + ' ORDER BY a.updated_at DESC,a.id', ...access(fresh));
      const leads = coaches.full(fresh) ? coaches.coachingTeam(fresh).filter(u => u.active) : [fresh];
      return {cases, form:assessmentForm, leads:leads.map(({email,name}) => ({email,name})),
        drills:store.all('SELECT id,title FROM coach_drills WHERE archived=0 AND (author_email=? OR ?=1) ORDER BY title,id', ...access(fresh))};
    },
    assessment(actor, id) { return read(coaches.actor(actor.email), id); },
    saveAssessment(actor, input, {roster, registered = []} = {}) {
      const {id = null, requestId, expectedVersion, playerId, lead, approve = false} = input;
      if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0 || typeof approve !== 'boolean' ||
        typeof lead !== 'string' || !/^rec[A-Za-z0-9]{14}$/.test(playerId) || typeof playerId !== 'string' ||
        (id === null ? !uuid(requestId) || expectedVersion !== 0 : !uuid(id) || requestId !== undefined || expectedVersion < 1)) deny('INVALID_ASSESSMENT', 400);
      const packet = validatePacket(input.packet, deny);
      const hash = createHash('sha256').update(JSON.stringify([expectedVersion, playerId, lead, approve, packet])).digest('hex');
      return store.transaction(() => {
        const fresh = coaches.actor(actor.email);
        const priorCreate = id === null && store.get('SELECT id FROM coach_assessments WHERE created_by=? AND request_id=?', fresh.email, requestId);
        const old = (id || priorCreate) ? rowFor(fresh, id || priorCreate.id) : null;
        if (priorCreate) {
          if (old.create_hash !== hash) deny('ASSESSMENT_CHANGED', 409);
          return read(fresh, old.id);
        }
        if (old?.last_hash === hash && old.updated_by === fresh.email && old.version === expectedVersion + 1) return read(fresh, old.id);
        if (old && (old.version !== expectedVersion || old.player_id !== playerId)) deny('ASSESSMENT_CHANGED', 409);
        if (!coaches.full(fresh) && lead !== fresh.email) deny();
        if (!old || lead !== old.lead) coaches.actor(lead);
        const previous = old && JSON.parse(old.packet);
        checkCollection(packet, previous, deny);
        const newSessions = packet.training.map(t => t.sessionId).filter(s => s && !previous?.training.some(t => t.sessionId === s));
        let playerName = old?.player_name;
        if (!old || newSessions.length) {
          const scoped = coaches.scope(fresh, roster).sessions;
          const player = scoped.flatMap(s => s.players || []).find(p => p.playerId === playerId && !p.profileRemoved);
          if (!old) {
            if (store.get('SELECT 1 AS found FROM removed_player_profiles WHERE player_id=?', playerId)) deny('ASSESSMENT_UNAVAILABLE', 404);
            playerName = player?.name || (fresh.familyAccess && registered.find(p => p.id === playerId)?.name);
            if (!playerName) deny('ASSESSMENT_UNAVAILABLE', 404);
          }
          if (newSessions.some(s => !scoped.some(row => row.id === s && row.players?.some(p => p.playerId === playerId && !p.profileRemoved)))) deny('ASSESSMENT_SESSION', 400);
        }
        const linkedDrills = packet.training.map(t => t.drillId).filter(d => d && !previous?.training.some(t => t.drillId === d));
        if (linkedDrills.length) {
          for (const drill of new Set(linkedDrills)) {
            if (!store.get('SELECT id FROM coach_drills WHERE id=? AND archived=0 AND (author_email=? OR ?=1)', drill, ...access(fresh))) deny('INVALID_GOAL_DRILL', 400);
          }
        }
        const at = clock().toISOString(), version = expectedVersion + 1;
        let approval = old && JSON.parse(old.approval);
        if (approval && (old.lead !== lead || reportBasis(previous) !== reportBasis(packet))) {
          approval = null;
          if (['Training active','Reassessment due','Reviewed'].includes(packet.intake.stage)) packet.intake.stage = 'Coach review';
        }
        if (approve) {
          if (fresh.email !== lead) deny('ASSESSMENT_LEAD_ONLY', 403);
          if (!readyForApproval(packet)) deny('ASSESSMENT_REPORT_INCOMPLETE', 400);
          approval = {coach:fresh.name, email:fresh.email, at, version};
        }
        if (['Training active','Reassessment due','Reviewed'].includes(packet.intake.stage) && !approval) deny('ASSESSMENT_APPROVAL_NEEDED', 400);
        if (packet.intake.stage === 'Reviewed' && !(packet.training.some(t => t.delivered) && packet.review.decision && packet.review.reason &&
          packet.review.context && matchCounts(packet).every(p => p.baseline?.total && p.followup?.total))) deny('ASSESSMENT_REVIEW_INCOMPLETE', 400);
        const caseId = old?.id || randomUUID();
        if (old) {
          store.run('UPDATE coach_assessments SET lead=?,last_hash=?,packet=?,approval=?,updated_by=?,updated_at=?,version=? WHERE id=?',
            lead, hash, JSON.stringify(packet), JSON.stringify(approval), fresh.email, at, version, caseId);
        } else {
          store.run('INSERT INTO coach_assessments(id,player_id,player_name,lead,created_by,request_id,create_hash,last_hash,packet,approval,updated_by,updated_at,version) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
            caseId, playerId, playerName, lead, fresh.email, requestId, hash, hash, JSON.stringify(packet), JSON.stringify(approval), fresh.email, at, version);
        }
        audit(fresh, 'assessment-saved', caseId, {version, stage:packet.intake.stage, approved:!!approval});
        return read(fresh, caseId);
      });
    }
  };
}

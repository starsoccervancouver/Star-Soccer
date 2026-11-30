import {createHash, randomUUID} from 'node:crypto';
import {assessmentForm, checkCollection, checkFixtureDates, fixtureCounts, matchCounts, readyForApproval, reportBasis, validatePacket} from './assessment-packet.mjs';
import {assessmentParentSources, reportRecipientAddresses} from './assessment-parent-report.mjs';

export const assessmentMessages = {
  ASSESSMENT_OBSERVATION: 'Choose an available observation from this player and a matching source type.',
  ASSESSMENT_PRACTICE: 'Enter successful actions and total opportunities for this booked session.',
  ASSESSMENT_SIZE:'This assessment is too large to save. Shorten long notes or retain a source reference.',
  INVALID_ASSESSMENT:'Check the fields and linked moments. Each scored moment needs a source, sample, time, action and priority.',
  ASSESSMENT_PERMISSION:'Confirm permission for the selected source type and record who confirmed it in Intake before adding match observations or footage.',
  ASSESSMENT_WAITING:'Enter the missing information and where to resume in Intake.',
  ASSESSMENT_UNAVAILABLE:'This player or assessment is unavailable to your account.',
  ASSESSMENT_SESSION:'Choose a scheduled session that includes this player.',
  ASSESSMENT_FIXTURE_DATE:'These views have different match dates. Correct the dates or keep the fixtures separate.',
  ASSESSMENT_CHANGED:'Another edit was saved. Reopen the latest version before editing again.',
  ASSESSMENT_LEAD_ONLY:'The assigned coach approves the player report.',
  ASSESSMENT_APPROVAL_NEEDED:'Have the assigned coach approve the report before advancing this case.',
  ASSESSMENT_REPORT_INCOMPLETE:'Check the player goal, permissions, baseline source and referenced moments. Each priority needs an objective, cue, opportunity and success definition. Include a strength and a player-friendly summary.',
  ASSESSMENT_REVIEW_INCOMPLETE:'Review both fixtures and finish coding. Record delivered training, context and your decision. With no eligible chances, choose Continue and record the next match check.'
};

export function changedAssessmentBookings(training, previous = []) {
  if (!Array.isArray(training)) return [];
  return training.filter(t => t?.sessionId && !previous.some(
    prior => prior.id === t.id && prior.sessionId === t.sessionId && prior.priorityId === t.priorityId));
}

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
  function linkedObservations(actor, playerId, packet, roster) {
    const ids = new Set(packet.evidence.filter(e => e.logId).map(e => e.logId));
    if (!ids.size || !actor.familyAccess && !roster) return {};
    let observations;
    try { ({observations} = coaches.playerMatchLog(actor, playerId, roster)); }
    catch (error) {
      if (error.status === 403 || error.status === 404) return {};
      throw error;
    }
    return Object.fromEntries(observations.filter(o => ids.has(o.id)).map(o => [o.id, {
      id:o.id, kind:o.kind, matchLabel:o.matchLabel, matchDate:o.matchDate, moment:o.moment, observed:o.observed
    }]));
  }
  function forReview(packet, links) {
    return {...packet, evidence:packet.evidence.map(e => e.logId ?
      {...e, time:links[e.logId]?.moment || '', action:links[e.logId]?.observed || ''} : e)};
  }
  function bookedPlayers(session) {
    if (session.status === 'Cancelled') return [];
    return (session.players || []).filter(p => !p.profileRemoved &&
      (p.actualAttendance === 'Present' || p.response !== 'no' && p.status !== 'Unavailable'));
  }
  // A case coach can hand this player's cue to a different session coach.
  // Only the booking identity and display fields cross that roster boundary.
  function playerBookings(playerId, roster) {
    return roster.sessions.filter(s => bookedPlayers(s).some(p => p.playerId === playerId))
      .map(({id,date,time,label,location}) => ({id,date,time,label,location}));
  }
  const booked = `FROM coach_assessments a WHERE json_type(a.approval)='object'
    AND NOT EXISTS (SELECT 1 FROM removed_player_profiles r WHERE r.player_id=a.player_id)
    AND EXISTS (SELECT 1 FROM json_each(a.packet,'$.training') t WHERE json_extract(t.value,'$.sessionId')=?)`;
  function sessionCues(actor, sessionId, roster) {
    coaches.requireSession(actor, sessionId);
    const session = coaches.scope(actor, roster).sessions.find(s => s.id === sessionId);
    if (!session) return [];
    const players = new Set(bookedPlayers(session).map(p => p.playerId));
    const output = [];
    for (const row of store.all('SELECT a.id,a.player_name,a.player_id,a.version,a.packet '+booked+' ORDER BY a.player_name,a.id', sessionId)) {
      if (!players.has(row.player_id)) continue;
      const packet = JSON.parse(row.packet);
      for (const training of packet.training.filter(t => t.sessionId === sessionId)) {
        const priority = packet.priorities.find(p => p.id === training.priorityId);
        if (!priority) continue;
        const practiceRevision = createHash('sha256').update(JSON.stringify([row.id,sessionId,training.id,priority.id,priority.title,
          priority.cue,priority.objective,priority.opportunity,priority.success,training.practiceSuccess,training.practiceTotal,training.delivered])).digest('hex');
        output.push({practiceRevision,caseId:row.id, trainingId:training.id, version:row.version, player:row.player_name,
          title:priority.title, cue:priority.cue, objective:priority.objective, opportunity:priority.opportunity, success:priority.success,
          practiceSuccess:training.practiceSuccess, practiceTotal:training.practiceTotal, delivered:training.delivered});
      }
    }
    return output;
  }
  function read(actor, id, roster, captureView=false) {
    const row = rowFor(actor, id), packet = JSON.parse(row.packet);
    const history = captureView ? [] : store.all("SELECT actor_email AS coach,occurred_at AS at,detail FROM coach_audit WHERE target=? AND action='assessment-saved' ORDER BY CAST(json_extract(detail,'$.version') AS INTEGER) DESC", id)
      .map(({detail,...event}) => ({...event, ...JSON.parse(detail)}));
    const fixtures = fixtureCounts(packet);
    return {id, playerId:row.player_id, playerName:row.player_name, lead:row.lead, version:row.version,
      packet, approval:JSON.parse(row.approval), counts:matchCounts(packet,fixtures), fixtures,
      linkedObservations:captureView ? {} : linkedObservations(actor,row.player_id,packet,roster), history,
      ...(captureView ? {captureView:true} : {}),
      ...(roster ? {bookedSessions:playerBookings(row.player_id,roster)} : {})};
  }
  const assessments = {
    assessmentDesk(actor) {
      const fresh = coaches.actor(actor.email);
      const cases = store.all(`SELECT a.id,a.player_id AS playerId,a.player_name AS playerName,a.lead,u.name AS coach,
        json_extract(a.packet,'$.intake.stage') AS stage,json_extract(a.packet,'$.intake.next') AS next,
        json_extract(a.packet,'$.priorities[0].title') AS priority,a.updated_at AS updatedAt,
        EXISTS(SELECT 1 FROM json_each(a.packet,'$.sources') src WHERE
          json_extract(src.value,'$.sample') IN ('Baseline','Follow-up') AND
          json_extract(src.value,'$.mode') IN ('Live','Video') AND
          json_extract(a.packet,'$.intake.mode') IN ('Combined',json_extract(src.value,'$.mode')) AND
          coalesce(json_extract(a.packet,'$.permissions.reference'),'')!='' AND
          CASE json_extract(src.value,'$.mode') WHEN 'Live' THEN json_extract(a.packet,'$.permissions.live') ELSE json_extract(a.packet,'$.permissions.video') END='Confirmed') AS canCapture
        FROM coach_assessments a JOIN coach_users u ON u.email=a.lead WHERE ` + visible + ' ORDER BY a.updated_at DESC,a.id', ...access(fresh));
      const leads = coaches.full(fresh) ? coaches.coachingTeam(fresh).filter(u => u.active) : [fresh];
      return {cases, form:assessmentForm, leads:leads.map(({email,name}) => ({email,name})),
        drills:store.all('SELECT id,title FROM coach_drills WHERE archived=0 AND (author_email=? OR ?=1) ORDER BY title,id', ...access(fresh))};
    },
    requireAssessment(actor, id) { rowFor(coaches.actor(actor.email), id); },
    assessment(actor, id, roster, captureView=false) { return read(coaches.actor(actor.email), id, roster, captureView); },
    playerAssessmentReportSources(actor, playerId) {
      const rows=store.all("SELECT a.id,a.packet,a.version FROM coach_assessments a WHERE a.player_id=? AND json_type(a.approval)='object' AND "+visible+" ORDER BY a.updated_at DESC,a.id",playerId,...access(coaches.actor(actor.email)));
      return rows.flatMap(assessmentParentSources);
    },
    canDraftAssessmentTo(actor, report, recipient) {
      const row=rowFor(coaches.actor(actor.email),report.assessmentId);
      return row.player_id===report.playerId && row.version===report.assessmentVersion && !!JSON.parse(row.approval)
        && reportRecipientAddresses(JSON.parse(row.packet).permissions).includes(recipient);
    },
    playerAssessmentMoments(actor, playerId) {
      const rows = store.all('SELECT a.id,a.packet FROM coach_assessments a WHERE a.player_id=? AND '+visible+' ORDER BY a.updated_at DESC',playerId,...access(actor));
      return rows.flatMap(row => {
        const packet = JSON.parse(row.packet);
        return packet.evidence.filter(e => !e.logId && (e.time || e.action)).map(e => {
          const s = packet.sources.find(s => s.id === e.sourceId);
          return {caseId:row.id, evidenceId:e.id, moment:e.time, observed:e.action, fixture:s?.fixture || '', date:s?.date || ''};
        });
      });
    },
    hasSessionAssessment(sessionId) { return !!store.get('SELECT 1 AS found '+booked+' LIMIT 1',sessionId); },
    sessionAssessmentCues:sessionCues,
    saveAssessmentPractice(actor, input, roster) {
      const {caseId,trainingId,sessionId,expectedVersion,practiceSuccess,practiceTotal,delivered} = input;
      if (!uuid(caseId) || typeof trainingId !== 'string' || !/^T[1-9]\d{0,5}$/.test(trainingId) ||
        !Number.isSafeInteger(expectedVersion) || expectedVersion < 1 || !Number.isSafeInteger(practiceSuccess) ||
        !Number.isSafeInteger(practiceTotal) || practiceSuccess < 0 || practiceSuccess > practiceTotal || practiceTotal > 100000 ||
        typeof delivered !== 'string' || delivered.length > 2500) deny('ASSESSMENT_PRACTICE',400);
      return store.transaction(() => {
        const fresh=coaches.actor(actor.email), cues=sessionCues(fresh,sessionId,roster);
        const cue=cues.find(c => c.caseId===caseId && c.trainingId===trainingId);
        if (!cue) deny('ASSESSMENT_SESSION',404);
        if (cue.practiceSuccess===practiceSuccess && cue.practiceTotal===practiceTotal && cue.delivered===delivered.trim()) return {cues};
        if (cue.version!==expectedVersion && input.practiceRevision!==cue.practiceRevision) deny('ASSESSMENT_CHANGED',409);
        const packet=JSON.parse(store.get('SELECT packet FROM coach_assessments WHERE id=?',caseId).packet);
        const training=packet.training.find(t => t.id===trainingId);
        Object.assign(training,{practiceSuccess,practiceTotal,delivered:delivered.trim()});
        const normalized=validatePacket(packet,deny), version=cue.version+1;
        store.run("UPDATE coach_assessments SET packet=?,last_hash='',version=?,updated_by=?,updated_at=? WHERE id=?",
          JSON.stringify(normalized),version,fresh.email,clock().toISOString(),caseId);
        audit(fresh,'assessment-saved',caseId,{version,stage:packet.intake.stage,approved:true,trainingId});
        return {cues:sessionCues(fresh,sessionId,roster)};
      });
    },
    captureMoment(actor, {id,expectedVersion,moment}) {
      const fresh=coaches.actor(actor.email), row=rowFor(fresh,id);
      const fields=['captureId','sourceId','priorityId','time','action','code','outcome','limit'];
      if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1 || !moment || !uuid(moment.captureId) ||
          Object.keys(moment).some(k => !fields.includes(k) || typeof moment[k] !== 'string') ||
          !['Success','Other outcome','Uncoded','Excluded'].includes(moment.code)) deny('INVALID_ASSESSMENT',400);
      const packet=JSON.parse(row.packet);
      const previous=packet.evidence.find(e => e.captureId===moment.captureId);
      if (previous) {
        if (!fields.every(k => (previous[k] || '') === (moment[k] || '').trim())) deny('ASSESSMENT_CHANGED',409);
        return {id,refresh:true};
      }
      if (row.version!==expectedVersion) deny('ASSESSMENT_CHANGED',409);
      const source=packet.sources.find(s => s.id===moment.sourceId);
      const validTime=source?.mode==='Live' ? /^(?:\d{1,3}(?::[0-5]\d)?|\d{1,3}\+\d{1,2})$/ : /^(?:\d{1,3}:[0-5]\d|\d{1,2}:[0-5]\d:[0-5]\d)$/;
      if (!source?.mode || !source.sample || !validTime.test(moment.time || '')) deny('INVALID_ASSESSMENT',400);
      const nextId='E'+(Math.max(0,...packet.evidence.map(e => Number(e.id.slice(1))))+1);
      packet.evidence.push({...moment,id:nextId});
      return assessments.saveAssessment(fresh,{id,expectedVersion,playerId:row.player_id,lead:row.lead,packet},{captureId:moment.captureId});
    },
    saveAssessment(actor, input, {roster, registered = [], captureId} = {}) {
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
          return read(fresh, old.id, roster);
        }
        if (old?.last_hash === hash && old.updated_by === fresh.email && old.version === expectedVersion + 1) return read(fresh, old.id, roster);
        if (old && (old.version !== expectedVersion || old.player_id !== playerId)) deny('ASSESSMENT_CHANGED', 409);
        if (!coaches.full(fresh) && lead !== fresh.email) deny();
        if (!old || lead !== old.lead) coaches.actor(lead);
        const previous = old && validatePacket(JSON.parse(old.packet), deny);
        if (previous) for (const source of packet.sources) {
          const oldSource = previous.sources.find(s => s.id === source.id);
          const legacyKey = source.sample === 'Baseline' ? 'baselineReviewed' : 'followupReviewed';
          if (!source.reviewState && oldSource?.sample !== source.sample && previous.review[legacyKey] === 'Reviewed') source.reviewState = 'Pending';
        }
        const links = captureId ? {} : linkedObservations(fresh,playerId,packet,roster);
        for (const e of packet.evidence.filter(e => e.logId)) {
          const before=previous?.evidence.find(item => item.id===e.id && item.logId===e.logId);
          const source=packet.sources.find(s => s.id===e.sourceId);
          const oldSource=previous?.sources.find(s => s.id===before?.sourceId);
          const observation=links[e.logId];
          if (observation ? source?.mode !== (observation.kind==='video'?'Video':'Live') :
            !before || JSON.stringify(before)!==JSON.stringify(e) || JSON.stringify(source)!==JSON.stringify(oldSource)) deny('ASSESSMENT_OBSERVATION',403);
        }
        checkCollection(packet, previous, deny);
        checkFixtureDates(packet, previous, links, deny);
        const newSessions = changedAssessmentBookings(packet.training,previous?.training);
        let playerName = old?.player_name;
        if (!old) {
          const scoped = coaches.scope(fresh, roster).sessions;
          const player = scoped.flatMap(s => s.players || []).find(p => p.playerId === playerId && !p.profileRemoved);
          if (store.get('SELECT 1 AS found FROM removed_player_profiles WHERE player_id=?', playerId)) deny('ASSESSMENT_UNAVAILABLE', 404);
          playerName = player?.name || (fresh.familyAccess && registered.find(p => p.id === playerId)?.name);
          if (!playerName) deny('ASSESSMENT_UNAVAILABLE', 404);
        }
        if (newSessions.length) {
          const bookedIds = new Set(playerBookings(playerId,roster).map(s => s.id));
          if (newSessions.some(t => !bookedIds.has(t.sessionId))) deny('ASSESSMENT_SESSION',400);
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
          if (!readyForApproval(forReview(packet,links))) deny('ASSESSMENT_REPORT_INCOMPLETE', 400);
          approval = {coach:fresh.name, email:fresh.email, at, version};
        }
        if (['Training active','Reassessment due','Reviewed'].includes(packet.intake.stage) && !approval) deny('ASSESSMENT_APPROVAL_NEEDED', 400);
        if (packet.intake.stage === 'Reviewed') {
          const fixtures = fixtureCounts(packet);
          const results = matchCounts(packet,fixtures);
          const coded = fixtures.every(f => f.reviewed && !f.unassigned && f.priorities.every(p => !p.uncoded));
          const checkedBoth = results.length && results.every(p => p.baseline && p.followup);
          const comparable = results.every(p => p.baseline?.total && p.followup?.total);
          const anotherMatch = packet.review.decision === 'Continue' && packet.review.nextMatch;
          if (!coded || !checkedBoth || !(comparable || anotherMatch) || !packet.training.some(t => t.delivered) ||
              !packet.review.decision || !packet.review.reason || !packet.review.context) deny('ASSESSMENT_REVIEW_INCOMPLETE',400);
        }
        const caseId = old?.id || randomUUID();
        if (old) {
          store.run('UPDATE coach_assessments SET lead=?,last_hash=?,packet=?,approval=?,updated_by=?,updated_at=?,version=? WHERE id=?',
            lead, hash, JSON.stringify(packet), JSON.stringify(approval), fresh.email, at, version, caseId);
        } else {
          store.run('INSERT INTO coach_assessments(id,player_id,player_name,lead,created_by,request_id,create_hash,last_hash,packet,approval,updated_by,updated_at,version) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
            caseId, playerId, playerName, lead, fresh.email, requestId, hash, hash, JSON.stringify(packet), JSON.stringify(approval), fresh.email, at, version);
        }
        const entry={version,stage:packet.intake.stage,approved:!!approval};
        audit(fresh,'assessment-saved',caseId,entry);
        if (captureId) {
          const fixtures=fixtureCounts(packet);
          return {id:caseId,version,approval,entry:{...entry,at,coach:fresh.email},fixtures,
            counts:matchCounts(packet,fixtures),moment:packet.evidence.find(e => e.captureId===captureId)};
        }
        return read(fresh, caseId, roster);
      });
    }
  };
  return assessments;
}

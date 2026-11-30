import {coachMailbox} from './coach-mailboxes.mjs';

// A parent's original email is the unique inquiry. A player can have several
// inquiries, including two of the same type from separate matches.
export function createMatchAnalysisStore({store,coaches,deny,audit,clock}){
  store.run(`CREATE TABLE IF NOT EXISTS coach_match_analysis(
    message_id TEXT PRIMARY KEY, player_id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN('video','observation')),
    subject TEXT NOT NULL, mailboxes TEXT NOT NULL, focus TEXT NOT NULL, details TEXT NOT NULL,
    next_action TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, version INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS coach_match_analysis_player ON coach_match_analysis(player_id,created_at);`);
  const columns=`message_id AS messageId,player_id AS playerId,kind,subject,focus,details,
    next_action AS nextAction,created_at AS createdAt,updated_at AS updatedAt,version`;
  function access(actor){
    const current=coaches.actor(actor.email);
    if(!current.familyAccess&&!coachMailbox(current))deny();
    return current;
  }
  function assignedPlayers(actor,roster){
    const visible=new Map();
    for(const session of coaches.scope(actor,roster).sessions){
      for(const player of session.players||[]){
        if(!player.profileRemoved&&player.name&&/^rec[A-Za-z0-9]{14}$/.test(player.playerId)&&!visible.has(player.playerId))
          visible.set(player.playerId,{id:player.playerId,name:player.name,context:session.label||session.location||''});
      }
    }
    return [...visible.values()];
  }
  function requirePlayer(actor,playerId,roster){
    const current=access(actor);
    if(typeof playerId!=='string'||!/^rec[A-Za-z0-9]{14}$/.test(playerId))deny('INVALID_PLAYER',400);
    if(current.familyAccess){
      if(coaches.playerProfileRemoved(current,playerId))deny('PROFILE_REMOVED',404);
    }else if(!roster||!assignedPlayers(current,roster).some(player=>player.id===playerId))deny('PLAYER_NOT_FOUND',404);
  }
  function field(value='',max){
    if(typeof value!=='string'||value.length>max||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value))deny('INVALID_MATCH_INTAKE',400);
    return value.trim();
  }
  function bySource(actor,source,roster){
    const mailbox=coachMailbox(access(actor));
    if(mailbox&&!source.mailboxes.includes(mailbox))deny('MATCH_INQUIRY_UNAVAILABLE',404);
    const record=store.get('SELECT '+columns+' FROM coach_match_analysis WHERE message_id=?',source.messageId);
    if(record)requirePlayer(actor,record.playerId,roster);
    return record||null;
  }
  return {
    matchAnalysisAccess:access,matchAnalysisPlayers:assignedPlayers,matchAnalysisBySource:bySource,
    playerMatchAnalysis(actor,playerId,roster){
      requirePlayer(actor,playerId,roster);
      const mailbox=coachMailbox(actor);
      return store.all('SELECT '+columns+' FROM coach_match_analysis WHERE player_id=?'
        +(mailbox?' AND EXISTS (SELECT 1 FROM json_each(mailboxes) WHERE value=?)':'')
        +' ORDER BY created_at DESC, message_id',playerId,...(mailbox?[mailbox]:[]));
    },
    moveMatchAnalysis(actor,source,{fromPlayerId,playerId,version}){
      coaches.owner(actor);
      requirePlayer(actor,fromPlayerId);
      requirePlayer(actor,playerId);
      if(fromPlayerId===playerId||!Number.isSafeInteger(version)||version<1)deny('INVALID_MATCH_INTAKE',400);
      return store.transaction(()=>{
        const saved=bySource(actor,source);
        if(saved?.playerId===playerId&&saved.version===version+1){
          const applied=store.get(`SELECT 1 AS found FROM coach_audit
            WHERE action='match-analysis-intake-moved' AND target=? AND json_extract(detail,'$.source')=?
            AND json_extract(detail,'$.fromPlayerId')=? AND json_extract(detail,'$.previousVersion')=? LIMIT 1`,
            playerId,source.messageId,fromPlayerId,version);
          if(applied)return saved;
        }
        if(saved?.playerId!==fromPlayerId||saved.version!==version)deny('MATCH_INTAKE_CHANGED',409);
        store.run('UPDATE coach_match_analysis SET player_id=?,updated_at=?,version=version+1 WHERE message_id=?',
          playerId,clock().toISOString(),source.messageId);
        audit(actor,'match-analysis-intake-moved',playerId,{source:source.messageId,fromPlayerId,playerId,previousVersion:version});
        return bySource(actor,source);
      });
    },
    linkMatchAnalysis(actor,source,input,roster){
      const {playerId,version}=input;
      requirePlayer(actor,playerId,roster);
      if(!Number.isSafeInteger(version)||version<0)deny('INVALID_MATCH_INTAKE',400);
      const focus=field(input.focus,600),details=field(input.details,1600),nextAction=field(input.nextAction,600);
      return store.transaction(()=>{
        const existing=bySource(actor,source,roster);
        // Retrying after an interrupted response returns the same row. A stale
        // or competing write cannot overwrite a different coach's work.
        if(existing){
          if(existing.playerId!==playerId)deny('MATCH_ALREADY_LINKED',409);
          if(existing.focus===focus&&existing.details===details&&existing.nextAction===nextAction)return existing;
          if(existing.version!==version)deny('MATCH_INTAKE_CHANGED',409);
          store.run('UPDATE coach_match_analysis SET focus=?,details=?,next_action=?,updated_at=?,version=version+1 WHERE message_id=?',
            focus,details,nextAction,clock().toISOString(),source.messageId);
          audit(actor,'match-analysis-intake-updated',playerId,{source:source.messageId,kind:source.kind});
        }else{
          if(version!==0)deny('MATCH_INTAKE_CHANGED',409);
          const now=clock().toISOString();
          store.run('INSERT INTO coach_match_analysis (message_id,player_id,kind,subject,mailboxes,focus,details,next_action,created_at,updated_at,version) VALUES(?,?,?,?,?,?,?,?,?,?,1)',
            source.messageId,playerId,source.kind,source.subject,JSON.stringify(source.mailboxes),focus,details,nextAction,now,now);
          audit(actor,'match-analysis-intake-linked',playerId,{source:source.messageId,kind:source.kind});
        }
        return bySource(actor,source,roster);
      });
    }
  };
}

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export const parentReportFields = ['id','playerId','version','priorityId','observationIds','checkId',
  'observationSummary','strengths','trainingFocus','progress','assessmentId','assessmentVersion'];

export const parentReportMessages = {
  REPORT_PARENT_UNVERIFIED:'Check the family linked to this player and its parent email before drafting.',
  REPORT_DRAFT_REVIEW:'Check the existing report email in Gmail before creating another draft.',
  REPORT_MAIL_UNAVAILABLE:'Coach Desk could not prepare the email. Check the Gmail connection and try again.',
  REPORT_SHARING_UNCONFIRMED:'Confirm report sharing and record the linked parent’s email among the approved assessment recipients before drafting.',
  REPORT_FONT_UNAVAILABLE:'Coach Desk could not load the font for this report. Try drafting again.',
  REPORT_FONT_UNSUPPORTED:'Use Download PDF and attach it to a Gmail draft. This report needs a font available on your device.',
  INVALID_PARENT_REPORT:'Choose the supporting observations and priority, then complete the parent-facing sections.',
  PARENT_REPORT_UNAVAILABLE:'This report or its supporting match records are unavailable on this player card.',
  PARENT_REPORT_CHANGED:'This draft changed since you opened it. Reopen the player card to review the latest version.'
};

export function createParentReports({store,coaches,deny,audit,clock,playerLog}) {
  store.run(`CREATE TABLE IF NOT EXISTS coach_parent_reports (
    id TEXT PRIMARY KEY, player_id TEXT NOT NULL, author TEXT NOT NULL REFERENCES coach_users(email),
    latest_editor TEXT NOT NULL REFERENCES coach_users(email), version INTEGER NOT NULL,
    updated_at TEXT NOT NULL, contents TEXT NOT NULL
  ); CREATE INDEX IF NOT EXISTS coach_parent_reports_player ON coach_parent_reports(player_id,updated_at);`);

  function assessmentSource(report,log) {
    return log.assessmentReportSources?.find(s=>s.assessmentId===report.assessmentId && s.priorityId===report.priorityId);
  }
  function hasEvidence(report,log) {
    if (report.assessmentId) return !!assessmentSource(report,log);
    // playerLog exposes a priority only while every underlying observation is accessible.
    const priority=log.priorities.find(item=>item.id===report.priorityId);
    return !!priority && report.observationIds.every(id=>priority.observationIds.includes(id))
      && (!report.checkId||log.checks.some(check=>check.id===report.checkId&&check.priorityId===priority.id));
  }
  function canRead(actor,row,contents,log) {
    return (row.author===actor.email||coaches.full(actor))&&hasEvidence(contents,log);
  }
  function present(actor,row,contents,log) {
    const source=contents.assessmentId && assessmentSource(contents,log);
    return {id:row.id,playerId:row.player_id,...contents,version:row.version,updatedAt:row.updated_at,
      ...(source ? {staleAssessment:source.version!==contents.assessmentVersion,
        canDraftEmail:source.version===contents.assessmentVersion && source.canDraftEmail} : {}),
      canEdit:row.author===actor.email||actor.role==='owner'};
  }
  function list(actor,playerId,log) {
    const rows=store.all('SELECT * FROM coach_parent_reports WHERE player_id=? ORDER BY updated_at DESC,rowid DESC',playerId);
    return rows.flatMap(row=>{
      const contents=JSON.parse(row.contents);
      return canRead(actor,row,contents,log)?[present(actor,row,contents,log)]:[];
    });
  }
  function paragraph(value,required) {
    if(typeof value!=='string'||value.length>1800||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)||required&&!value.trim())
      deny('INVALID_PARENT_REPORT',400);
    return value.trim();
  }
  function matchLogContents(input) {
    const {priorityId,observationIds}=input;
    const checkId=input.checkId??null;
    if(typeof priorityId!=='string'||!uuid.test(priorityId)||
      (checkId!==null&&(typeof checkId!=='string'||!uuid.test(checkId)))||
      !Array.isArray(observationIds)||!observationIds.length||observationIds.length>100||
      observationIds.some(key=>typeof key!=='string'||!uuid.test(key))||new Set(observationIds).size!==observationIds.length)
      deny('INVALID_PARENT_REPORT',400);
    const contents={priorityId,observationIds:[...observationIds].sort(),checkId,
      observationSummary:paragraph(input.observationSummary,true),strengths:paragraph(input.strengths,true),
      trainingFocus:paragraph(input.trainingFocus,true),progress:paragraph(input.progress??'',!!checkId)};
    if(!checkId&&contents.progress)deny('INVALID_PARENT_REPORT',400);
    return contents;
  }
  function assessmentContents(input,log) {
    const {assessmentId,assessmentVersion,priorityId}=input;
    if(typeof assessmentId!=='string'||!uuid.test(assessmentId)||typeof priorityId!=='string'||!/^P[1-9]\d{0,5}$/.test(priorityId)||
       !Number.isSafeInteger(assessmentVersion)||assessmentVersion<1||
       ['observationIds','checkId','observationSummary','strengths','trainingFocus','progress'].some(key=>key in input))
      deny('INVALID_PARENT_REPORT',400);
    const source=assessmentSource(input,log);
    if(!source)deny('PARENT_REPORT_UNAVAILABLE',404);
    if(source.version!==assessmentVersion)deny('PARENT_REPORT_CHANGED',409);
    const {observationSummary,strengths,trainingFocus,progress}=source;
    return {assessmentId,assessmentVersion,priorityId,observationIds:[],checkId:null,observationSummary,strengths,trainingFocus,progress};
  }
  function save(actor,input,roster) {
    const {id,playerId,version}=input;
    if(typeof id!=='string'||!uuid.test(id)||!Number.isSafeInteger(version)||version<0||
      ('assessmentId' in input)!==('assessmentVersion' in input))deny('INVALID_PARENT_REPORT',400);
    return store.transaction(()=>{
      const log=playerLog(actor,playerId,roster);
      const contents='assessmentId' in input ? assessmentContents(input,log) : matchLogContents(input);
      if(!hasEvidence(contents,log))deny('PARENT_REPORT_UNAVAILABLE',404);
      const row=store.get('SELECT * FROM coach_parent_reports WHERE id=?',id);
      const encoded=JSON.stringify(contents),updatedAt=clock().toISOString();
      if(row) {
        const previous=JSON.parse(row.contents);
        if(row.player_id!==playerId||!canRead(actor,row,previous,log))deny('PARENT_REPORT_UNAVAILABLE',404);
        if(row.author!==actor.email&&actor.role!=='owner')deny();
        if(previous.assessmentId!==contents.assessmentId||contents.assessmentId&&previous.priorityId!==contents.priorityId)deny('INVALID_PARENT_REPORT',400);
        const replay=row.latest_editor===actor.email&&row.version===version+1;
        if(row.contents===encoded&&(replay||row.version===version))return present(actor,row,contents,log);
        if(row.version!==version)deny('PARENT_REPORT_CHANGED',409);
        store.run('UPDATE coach_parent_reports SET contents=?,latest_editor=?,version=?,updated_at=? WHERE id=?',
          encoded,actor.email,version+1,updatedAt,id);
      }else{
        if(version!==0)deny('PARENT_REPORT_CHANGED',409);
        store.run('INSERT INTO coach_parent_reports (id,player_id,author,latest_editor,version,updated_at,contents) VALUES(?,?,?,?,1,?,?)',
          id,playerId,actor.email,actor.email,updatedAt,encoded);
      }
      audit(actor,row?'parent-report-updated':'parent-report-created',playerId,{reportId:id});
      return present(actor,{id,player_id:playerId,version:version+1,updated_at:updatedAt,author:row?.author??actor.email},contents,log);
    });
  }
  return {list,save};
}

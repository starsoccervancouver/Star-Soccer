// The editor and the private store use the same field definitions.
const field = (key, label, type = 'text', options) => ({key, label, type, ...(options ? {options} : {})});
const choice = (key, label, options) => field(key, label, 'choice', options);
export const stages = ['Enquiry', 'Intake complete', 'Assessment arranged', 'Evidence collected', 'Coach review', 'Training active', 'Reassessment due', 'Reviewed', 'Waiting for information'];
const permission = ['Pending', 'Confirmed', 'Declined'];
const group = (key, title, fields, rows) => ({key, title, fields, ...(rows || {})});

export const assessmentForm = [
  group('intake', 'Intake', [
    choice('stage', 'Case status', stages), choice('mode', 'How will you watch?', ['Video', 'Live', 'Combined']),
    field('goal', 'What does the player want to improve?', 'long'), field('perspective', 'Parent or team coach observations', 'long'),
    field('enquiry', 'Original enquiry reference'), field('playerContext', 'Age group, team and usual position'),
    field('identity', 'Shirt number and team colours'), field('fixture', 'Fixture, kickoff and venue'),
    field('schedule', 'Training and match commitments'), field('next', 'Next action and owner'),
    field('waiting', 'Missing information and where to resume')
  ]),
  group('permissions', 'Permissions and access', [
    choice('live', 'Live observation permission', permission), choice('video', 'Footage analysis permission', permission),
    choice('sharing', 'Report sharing permission', permission), field('recipients', 'Approved report recipients'),
    choice('marketing', 'Public marketing permission', permission), field('reference', 'Who confirmed, when and for what use?', 'long'),
    field('access', 'Who can access the original footage?'), field('removalOwner', 'Person responsible for removal'),
    field('retention', 'Review or removal date', 'date')
  ]),
  group('sources', 'Match sources', [
    choice('sample', 'Match sample', ['Baseline', 'Follow-up']), choice('mode', 'Source type', ['Live', 'Video']),
    field('fixture', 'Opponent or match name'), field('date', 'Match date', 'date'), field('role', 'Format and playing position'), field('coverage', 'Minutes or periods observed'),
    field('context', 'Team instructions and match context'), field('limits', 'Gaps, angle and player identification'),
    field('reference', 'Source or notes reference'), field('url', 'Restricted footage link', 'url'),
    field('sameFixture', 'Another source from the same fixture (optional)', 'fixtureSource'),
    choice('reviewState', 'Fixture review', ['Pending', 'Reviewed'])
  ], {prefix:'S', max:24, singular:'source'}),
  group('evidence', 'Match evidence', [
    field('sourceId', 'Match source', 'source'), field('time', 'Original timestamp or match minute'),
    field('secondSource', 'Second view of the same moment', 'source'), field('secondTime', 'Second-view timestamp'),
    field('situation', 'Position, pressure and options'), field('action', 'What did the player do?'),
    field('outcome', 'What happened next?'), field('limit', 'Uncertainty or exclusion reason'),
    field('priorityId', 'Priority measured', 'priority'), choice('code', 'Opportunity outcome', ['Uncoded', 'Success', 'Other outcome', 'Excluded'])
  ], {prefix:'E', max:150, singular:'moment'}),
  group('priorities', 'Development priorities', [
    field('title', 'Behaviour to work on'), field('evidenceIds', 'Supporting baseline moments', 'evidence'),
    field('hypothesis', 'Coach’s working explanation', 'long'), field('playerView', 'What was the player trying to do?'),
    field('objective', 'Training objective'), field('cue', 'Player’s coaching cue'),
    field('opportunity', 'What counts as an opportunity?', 'long'), field('success', 'What counts as success?', 'long'),
    field('metLabel', 'Touchline success button (optional)'), field('otherLabel', 'Touchline other outcome button (optional)')
  ], {prefix:'P', max:2, singular:'priority'}),
  group('report', 'Player report', [
    field('strength', 'Strength to build on', 'long'), field('evidenceIds', 'Moments showing the strength', 'evidence'),
    field('summary', 'What we will practise and why, in the player’s words', 'long'),
    field('limits', 'What the evidence leaves open', 'long')
  ]),
  group('training', 'Targeted training', [
    field('priorityId', 'Training priority', 'priority'), field('sessionId', 'Booked Coach Desk session', 'session'),
    field('date', 'Training date', 'date'), field('minutes', 'Session minutes', 'number'), field('groupSize', 'Number of players', 'number'),
    field('equipment', 'Equipment'), field('drillId', 'Saved drill', 'drill'),
    field('rehearsal', 'Rehearsal', 'long'), field('opposed', 'Add pressure or a choice', 'long'), field('game', 'Match-like game', 'long'),
    field('adjustments', 'Easier or harder variation and player feedback', 'long'),
    field('practiceSuccess', 'Practice successes', 'number'), field('practiceTotal', 'Practice opportunities', 'number'),
    field('delivered', 'Activities completed and coach observations', 'long')
  ], {prefix:'T', max:30, singular:'training session'}),
  group('review', 'Match reassessment', [
    choice('baselineReviewed', 'Baseline sample', ['Pending', 'Reviewed']), choice('followupReviewed', 'Follow-up sample', ['Pending', 'Reviewed']),
    field('context', 'Comparison of role, pressure, minutes and coverage', 'long'),
    choice('decision', 'Next coaching decision', ['Continue', 'Progress', 'Revise', 'Close']),
    field('reason', 'Why this decision fits the match evidence', 'long'), field('nextMatch', 'Next match check and coach')
  ]),
  group('pilot', 'Pilot tracking', [
    ...[['intake','Intake'],['observation','Match observation'],['travel','Travel'],['review','Coach review and report'],['preparation','Training preparation'],['delivery','Training delivery'],['followup','Reassessment']].map(([key,label]) => field(key, label + ' minutes', 'number')),
    field('understanding', 'How did the player explain the priority?'), field('friction', 'What slowed delivery or limited the evidence?', 'long'),
    field('change', 'Change to make, owner and next action')
  ])
];

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export function validatePacket(input, deny) {
  const invalid = () => deny('INVALID_ASSESSMENT', 400);
  if (!object(input) || Object.keys(input).some(k => !assessmentForm.some(s => s.key === k))) invalid();
  const normalize = (value, spec) => {
    if (spec.type === 'evidence') {
      if (value === undefined) return [];
      if (!Array.isArray(value) || value.length > 150 || !value.every(id => typeof id === 'string' && /^E[1-9]\d{0,5}$/.test(id)) || new Set(value).size !== value.length) invalid();
      return value;
    }
    if (value === undefined || value === '' || value === null) return '';
    if (spec.type === 'number') {
      if (!Number.isSafeInteger(value) || value < 0 || value > 100000) invalid();
      return value;
    }
    if (typeof value !== 'string' || value.length > (spec.type === 'long' ? 2500 : spec.type === 'url' ? 2048 : 600) || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)) invalid();
    const text = value.trim();
    if (spec.options && !spec.options.includes(text)) invalid();
    if (spec.type === 'date' && (!/^\d{4}-\d\d-\d\d$/.test(text) || !Number.isFinite(Date.parse(text)) || new Date(text).toISOString().slice(0,10) !== text)) invalid();
    if (spec.type === 'url') {
      let url;
      try { url = new URL(text); } catch { invalid(); }
      if (url.protocol !== 'https:' || url.username || url.password) invalid();
    }
    if (spec.type === 'session' && !/^rec[A-Za-z0-9]{14}$/.test(text)) invalid();
    if (spec.type === 'drill' && !/^drill_[A-Za-z0-9_-]{27}$/.test(text)) invalid();
    return text;
  };
  const packet = {};
  for (const section of assessmentForm) {
    const record = item => {
      if (!object(item) || Object.keys(item).some(k => !(k === 'id' && section.prefix) && !(['logId','captureId'].includes(k) && section.key === 'evidence') && !section.fields.some(f => f.key === k))) invalid();
      return Object.fromEntries(section.fields.map(spec => [spec.key, normalize(item[spec.key], spec)]));
    };
    if (section.prefix) {
      const rows = input[section.key] ?? [];
      if (!Array.isArray(rows) || rows.length > section.max) invalid();
      const ids = new Set();
      packet[section.key] = rows.map(item => {
        const data = record(item);
        if (section.key === 'evidence' && item.logId !== undefined) {
          if (typeof item.logId !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(item.logId) || data.time || data.action) invalid();
          data.logId = item.logId;
        }
        if (section.key === 'evidence' && item.captureId !== undefined) {
          if (item.logId || typeof item.captureId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(item.captureId)) invalid();
          data.captureId = item.captureId;
        }
        if (typeof item.id !== 'string' || !new RegExp('^' + section.prefix + '[1-9]\\d{0,5}$').test(item.id) || ids.has(item.id)) invalid();
        ids.add(item.id);
        return {id:item.id, ...data};
      });
    } else packet[section.key] = record(input[section.key] ?? {});
  }
  packet.intake.stage ||= stages[0];
  const sources = new Map(packet.sources.map(row => [row.id, row]));
  for (const source of packet.sources) {
    if (source.sameFixture && (source.sameFixture===source.id || !sources.has(source.sameFixture) ||
      source.sample!==sources.get(source.sameFixture).sample)) invalid();
  }
  const priorities = new Set(packet.priorities.map(row => row.id));
  const evidence = new Set(packet.evidence.map(row => row.id));
  const linked = new Set(), captures = new Set();
  for (const row of packet.evidence) {
    if (row.captureId) {
      if (captures.has(row.captureId)) invalid();
      captures.add(row.captureId);
    }
    if (row.logId && (!row.sourceId || linked.has(row.logId))) invalid();
    if (row.logId) linked.add(row.logId);
    if (row.sourceId && !sources.has(row.sourceId) || row.priorityId && !priorities.has(row.priorityId)) invalid();
    if (row.secondSource && (!sources.has(row.secondSource) || !row.sourceId || row.sourceId === row.secondSource || sources.get(row.sourceId).sample !== sources.get(row.secondSource).sample)) invalid();
    if (['Success','Other outcome'].includes(row.code) && !(row.priorityId && sources.get(row.sourceId)?.sample && (row.logId || row.time && row.action))) invalid();
  }
  for (const row of [packet.report, ...packet.priorities]) if (row.evidenceIds.some(id => !evidence.has(id))) invalid();
  for (const row of packet.training) {
    if (row.priorityId && !priorities.has(row.priorityId)) invalid();
    if (row.practiceSuccess !== '' && row.practiceTotal !== '' && row.practiceSuccess > row.practiceTotal) invalid();
  }
  if (packet.intake.stage === 'Waiting for information' && !packet.intake.waiting) deny('ASSESSMENT_WAITING', 400);
  if (new TextEncoder().encode(JSON.stringify(packet)).byteLength > 59000) deny('ASSESSMENT_SIZE', 400);
  return packet;
}

export function matchCounts(packet, fixtures = fixtureCounts(packet)) {
  return packet.priorities.map(p => {
    const sample = name => {
      const matches = fixtures.filter(f => f.sample === name);
      if (!matches.length || matches.some(f => !f.reviewed)) return null;
      return matches.reduce((count, match) => {
        const result = match.priorities.find(row => row.id === p.id);
        count.success += result.success;
        count.total += result.total;
        return count;
      }, {success:0, total:0});
    };
    return {id:p.id, title:p.title, baseline:sample('Baseline'), followup:sample('Follow-up')};
  });
}

// Different views of one fixture share one review and one set of counts.
function fixtureGroups(packet) {
  const groups = packet.sources.map(source=>({sources:[source],sample:source.sample}));
  const bySource = new Map(groups.map(group=>[group.sources[0].id,group]));
  function sameMatch(primary, secondary) {
    const first=bySource.get(primary), second=bySource.get(secondary);
    if (!first || !second || first===second || first.sample!==second.sample) return;
    for (const source of second.sources) {
      bySource.set(source.id,first);
      first.sources.push(source);
    }
    groups.splice(groups.indexOf(second),1);
  }
  for (const source of packet.sources) if (source.sameFixture) sameMatch(source.sameFixture,source.id);
  for (const e of packet.evidence) if (e.secondSource) sameMatch(e.sourceId,e.secondSource);
  return {groups, bySource};
}

export function checkFixtureDates(packet, previous, linkedObservations, deny) {
  function conflicts(value) {
    const {groups,bySource} = fixtureGroups(value);
    const dated = new Map(groups.map(g => [g,g.sources.map(s => [s.id,s.date])]));
    for (const e of value.evidence) {
      const date = linkedObservations[e.logId]?.matchDate;
      if (date) dated.get(bySource.get(e.sourceId)).push([e.logId,date]);
    }
    return [...dated.values()].filter(entries => new Set(entries.map(([,date]) => date).filter(Boolean)).size > 1)
      .map(entries => JSON.stringify(entries.sort(([a],[b]) => a.localeCompare(b))));
  }
  const current = conflicts(packet);
  if (current.length) {
    const existing = new Set(previous ? conflicts(previous) : []);
    if (current.some(key => !existing.has(key))) deny('ASSESSMENT_FIXTURE_DATE',400);
  }
}

export function fixtureCounts(packet) {
  const {groups, bySource} = fixtureGroups(packet);
  return groups.map(group => {
    const field = key => [...new Set(group.sources.map(s => s[key]).filter(Boolean))].join(' · ');
    const legacy = group.sample === 'Baseline' ? packet.review.baselineReviewed : packet.review.followupReviewed;
    const reviewed = !!group.sample && group.sources.every(source => (source.reviewState || legacy) === 'Reviewed');
    const events = packet.evidence.filter(e => bySource.get(e.sourceId) === group);
    const priorities = packet.priorities.map(p => {
      const coded = events.filter(e => e.priorityId === p.id);
      return {id:p.id, title:p.title, success:coded.filter(e => e.code === 'Success').length,
        total:coded.filter(e => ['Success','Other outcome'].includes(e.code)).length,
        excluded:coded.filter(e => e.code === 'Excluded').length,
        uncoded:coded.filter(e => !e.code || e.code === 'Uncoded').length};
    });
    return {id:group.sources[0].id, sourceIds:group.sources.map(s => s.id), fixture:field('fixture') || group.sources[0].id, date:field('date'),
      role:field('role'), coverage:field('coverage'), sample:group.sample, reviewed, priorities,
      unassigned:events.filter(e => !e.priorityId && e.code !== 'Excluded').length,
      excluded:events.filter(e => !e.priorityId && e.code === 'Excluded').length};
  });
}

// Existing evidence is retained if permission is withdrawn. New observations and footage
// references require the relevant recorded permission before they enter the case.
export function checkCollection(packet, previous, deny) {
  const allowed = source => {
    if (!source || !packet.permissions.reference) return false;
    const mode = packet.intake.mode;
    return (mode === 'Combined' || mode === source.mode) &&
      (source.mode === 'Video' && packet.permissions.video === 'Confirmed' ||
       source.mode === 'Live' && packet.permissions.live === 'Confirmed');
  };
  const permittedMoment = row => allowed(packet.sources.find(s => s.id === row.sourceId)) &&
    (!row.secondSource || allowed(packet.sources.find(s => s.id === row.secondSource)));
  for (const source of packet.sources) {
    if (source.url && !previous?.sources.some(s => s.id === source.id && s.url === source.url && s.mode === source.mode) &&
        (source.mode !== 'Video' || !allowed(source))) deny('ASSESSMENT_PERMISSION', 400);
  }
  for (const row of packet.evidence) {
    const before = previous?.evidence.find(e => e.id === row.id);
    const changedView = [row.sourceId,row.secondSource].filter(Boolean).some(id =>
      previous?.sources.find(s => s.id === id)?.mode !== packet.sources.find(s => s.id === id)?.mode);
    if ((row.logId || row.time || row.action || row.outcome || row.situation || row.secondTime) && !permittedMoment(row) &&
        (!before || changedView || JSON.stringify(before) !== JSON.stringify(row))) deny('ASSESSMENT_PERMISSION', 400);
  }
}

export function reportBasis(packet) {
  const {intake, permissions, sources, evidence, priorities, report} = packet;
  const baseline = sources.filter(s => s.sample === 'Baseline');
  const ids = new Set(baseline.map(s => s.id));
  return JSON.stringify([intake.goal, intake.mode, intake.playerContext, intake.identity, intake.perspective, permissions.live, permissions.video,
    permissions.reference, baseline.map(({reviewState,...source}) => source),
    evidence.filter(e => ids.has(e.sourceId)).map(({captureId,...moment}) => moment),
    priorities.map(({metLabel,otherLabel,...priority}) => priority), report]);
}

export function readyForApproval(packet) {
  const {intake, permissions, sources, evidence, priorities, report} = packet;
  const permitted = mode => mode === 'Live' ? permissions.live === 'Confirmed' : mode === 'Video' && permissions.video === 'Confirmed';
  const modes = intake.mode === 'Combined' ? ['Live', 'Video'] : [intake.mode];
  const baseline = sources.filter(s => s.sample === 'Baseline' && modes.includes(s.mode) && permitted(s.mode));
  const usable = new Set(evidence.filter(e => e.code !== 'Excluded' && e.time && e.action && e.outcome && baseline.some(s => s.id === e.sourceId)).map(e => e.id));
  const supported = row => row.evidenceIds.length && row.evidenceIds.every(id => usable.has(id));
  return intake.goal && permissions.reference && modes.every(mode => permitted(mode) && baseline.some(s => s.mode === mode)) &&
    report.strength && report.summary && supported(report) && priorities.length && priorities.every(p => p.title && p.objective && p.cue && p.opportunity && p.success && supported(p));
}

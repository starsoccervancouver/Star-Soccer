import {readFile, writeFile, mkdir, lstat, realpath} from 'node:fs/promises';
import {dirname, resolve, relative, sep, isAbsolute} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {createHash, randomBytes} from 'node:crypto';
import {build} from 'esbuild';
import {validateClubConfig} from '../private-attendance/club-config.mjs';

const repository = fileURLToPath(new URL('../', import.meta.url));

// Only validators and projections needed by the shared HTTP handler. Never ship
// the corresponding service adapters or a club's pricing and registration rules.
const helpers = {
  'owner-overview': 'rosterReviewKey',
  'coach-attendance': 'validateAttendanceCommand',
  'booking-payments': 'validateBookingPayment',
  'session-books': 'confirmedPayerBalance,isUnpaidSession,payerDueCents,paymentHistoryRows,recentPaymentRows,samePayer,unpaidSessionRows',
  'coach-google-auth': 'googleReturnSeconds',
  'directory-create': 'validateDirectoryCreate',
  'family-parent-name': 'validateParentNameInput,validateFamilyContact,normalizeGuardianName,normalizeContactField',
  'unlinked-player-parent': 'validatePlayerFamilyLink'
};
const coachingTests = [
  'coach-diagram-annotations', 'tactics-motion-fields', 'tactics-player-tools',
  'coach-plan-blocks', 'coach-tactics', 'coach-drills', 'coach-goals', 'coach-resources', 'coach-assessments'
];
const workspace = [
  'workspace', 'workspace-team', 'workspace-presets', 'workspace-starters', 'workspace-blocks',
  'workspace-status', 'workspace-coaching', 'workspace-session', 'workspace-tactics', 'workspace-views',
  'workspace-resources', 'workspace-profiles', 'workspace-assessments', 'workspace-folders',
  'workspace-library', 'starter-sessions', 'starter-programmes', 'starter-roster','starter-recovery'
];

// Explicit allowlist. No directory scans, environment files, existing bindings,
// generated bundles, operator snapshots, accounts, mailbox mappings or exports.
export const SOURCE_FILES = Object.freeze([
  'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'scripts/start-coach-starter.mjs',
  'scripts/check-academy-backup.mjs','scripts/prepare-offsite.mjs',
  ...[
    'club-config', 'deployment-config', 'native-starter', 'native-ledger-schema', 'coach-store',
    'native-programmes', 'programme-page', 'native-registrations', 'registration-http',
    'native-confirmations','confirmation-template',
    'native-attendance','native-payments','native-roster-editor','native-access',
    'native-backup','native-recovery','native-offsite',
    'coach-http', 'coach-auth', 'coach-path', 'coach-diagnostics', 'coach-inquiry-view',
    'coach-assessments', 'assessment-packet', 'assessment-parent-report', 'coach-match-analysis',
    'coach-match-log', 'coach-parent-report', 'coach-resources', 'plan-blocks', 'tactics-validation',
    'schema', 'sqlite-store', 'booking-display', ...Object.keys(helpers)
  ].map(name => 'private-attendance/' + name + '.mjs'),
  ...['build-starter-assets', 'build-coach-frontend', 'coach-assets', 'starter-worker', 'storage']
    .map(name => 'private-attendance/cloudflare/' + name + '.mjs'),
  ...[
    'coach-desk-mark.svg', 'app.css', 'workspace.html', 'overview-bootstrap.js', 'camp-page.css',
    'parent-report-pdf.mjs', 'parent-report-system-text.mjs', 'workspace-dictation.js',
    'workspace-goals.js', 'workspace-navigation.js', 'workspace-groups.js', 'workspace-planner.js',
    ...workspace.flatMap(name => [name + '.js', name + '.css'])
  ].map(name => 'private-attendance/web/' + name),
  ...['manrope-normal-latin.woff2', 'instrument-serif-italic-latin.woff2', 'manrope-OFL.txt', 'instrumentserif-OFL.txt']
    .map(name => 'fonts/' + name),
  ...coachingTests.map(name => 'tests/' + name + '.test.cjs'),
  'tests/independent-starter.test.cjs', 'tests/native-starter.test.cjs',
  'tests/native-programmes.test.cjs', 'tests/programme-isolation.test.cjs', 'tests/programme-browser.cjs',
  'tests/native-registrations.test.cjs','tests/registration-isolation.test.cjs','tests/registration-browser.cjs',
  'tests/confirmation-template.test.cjs','tests/confirmation-isolation.test.cjs',
  'tests/native-attendance.test.cjs','tests/native-payments.test.cjs','tests/operations-isolation.test.cjs',
  'tests/roster-editor.test.cjs','tests/operations-browser.cjs','tests/operations-roles.test.cjs','tests/roles-browser.cjs',
  'tests/backup-operations.test.cjs','tests/native-recovery.test.cjs','tests/recovery-browser.cjs',
  'tests/offsite-bucket.cjs',
  'tests/offsite-schedule.test.cjs',
  'tests/starter-browser.cjs', 'tests/starter-workerd.cjs', 'tests/starter-fixture.cjs',
  'private-attendance/STARTER.md'
]);

const sourceIdentity = /star[\s._-]*soccer|romeo\b/i;
function independentClub(config) {
  const club = validateClubConfig(config);
  const url = new URL(club.siteUrl);
  let path;
  try { path = decodeURIComponent(url.pathname); } catch { throw Error('INVALID_CLUB_SITE'); }
  const display = [club.name, url.hostname, path].join('\n').normalize('NFKC');
  if (sourceIdentity.test(display) || /@|%[a-f\d]{2}|(?:\d[\s()+.-]*){10}/i.test(display))
    throw Error('INDEPENDENT_PUBLIC_CLUB_REQUIRED');
  return club;
}

// esbuild reads only the already validated in-memory sources. External imports
// remain relative to the generated module and are checked by the exported tests.
async function selectedModule(name, text, display) {
  const modules = new Map([[name, text], ['./booking-display.mjs', display]]);
  const result = await build({
    stdin: {contents: 'export {' + helpers[name] + '} from ' + JSON.stringify(name)},
    bundle: true, write: false, format: 'esm', platform: 'node', charset: 'utf8',
    plugins: [{
      name: 'starter-api',
      setup(builder) {
        builder.onResolve({filter: /.*/}, ({path}) => modules.has(path)
          ? {path, namespace: 'shared'}
          : {path, external: true, sideEffects: false});
        builder.onLoad({filter: /.*/, namespace: 'shared'}, ({path}) => ({contents: modules.get(path)}));
      }
    }]
  });
  return result.outputFiles[0].text;
}

function starterPackage(source) {
  const {engines, dependencies, devDependencies} = JSON.parse(source);
  return JSON.stringify({
    name: 'coach-desk-club-starter', private: true, engines, dependencies, devDependencies,
    scripts: {
      build: 'node private-attendance/cloudflare/build-assets.mjs',
      start: 'node scripts/start-coach-starter.mjs',
      'backup:check': 'node scripts/check-academy-backup.mjs',
      'backup:prepare': 'node scripts/prepare-offsite.mjs',
      test: 'node private-attendance/cloudflare/build-assets.mjs && node --test tests/*.test.cjs',
      'test:browser': 'node tests/starter-browser.cjs && node tests/programme-browser.cjs && node tests/registration-browser.cjs && node tests/operations-browser.cjs && node tests/roles-browser.cjs && node tests/recovery-browser.cjs',
      'test:workerd': 'node tests/starter-workerd.cjs'
    }
  }, null, 2) + '\n';
}

function requiredChange(text, pattern, replacement) {
  const updated = text.replace(pattern, replacement);
  if (updated === text) throw Error('STARTER_SOURCE_CONTRACT_CHANGED: ' + pattern);
  return updated;
}

// The normal service has backwards-compatible owner and origin defaults.
// No caller in the independent application may silently acquire an identity.
function independentIdentity(name, text) {
  if (name === 'deployment-config') {
    text = requiredChange(text, /^export const STAR_SOCCER_\w+ = .*;\r?\n/gm, '');
    text = requiredChange(text, /  const origin = validateWorkspaceOrigin[^]*?(?=  if \(typeof ownerEmail)/,
      "  const {COACH_ORIGIN, COACH_OWNER_EMAIL: ownerEmail, COACH_OWNER_NAME: ownerName} = env;\n" +
      "  if (!COACH_ORIGIN || !ownerEmail || !ownerName) throw Error('EXPLICIT_CLUB_IDENTITY_REQUIRED');\n" +
      "  const origin = validateWorkspaceOrigin(COACH_ORIGIN);\n");
  }
  if (name === 'coach-store') {
    text = requiredChange(text, /^export const OWNER_EMAIL=.*;\r?\n/m, '');
    text = requiredChange(text, "ownerEmail=OWNER_EMAIL,ownerName='Star Soccer Owner'", 'ownerEmail,ownerName');
  }
  if (name === 'coach-auth') {
    text = text.replace('deny,OWNER_EMAIL', 'deny').replace('coaches.ownerEmail||OWNER_EMAIL', 'coaches.ownerEmail')
      .replace('Star Soccer Coach Desk', 'Coach Desk');
  }
  if (name === 'coach-http') {
    text = requiredChange(text, "import {campRetryTarget} from './automation-history.mjs';",
      "const campRetryTarget = () => false;");
    text = requiredChange(text, "import {createOperationsPreview,previewCookie} from './operations-preview.mjs';",
      "const previewCookie = '', createOperationsPreview = () => deny('NOT_FOUND', 404);");
    text = requiredChange(text, /const preview = origin===[^]*? : null;/, 'const preview = null;');
  }
  if (name === 'coach-http' || name === 'coach-auth') {
    text = requiredChange(text, "origin='https://attendance.starsoccer.ca'", 'origin');
  }
  if (name === 'coach-google-auth') {
    text = requiredChange(text, /const origin='https:\/\/attendance\.starsoccer\.ca';\r?\nexport const GOOGLE_COACH_REDIRECT=.*;/, '');
  }
  return text;
}

function workspaceSource(path, text) {
  if (path.endsWith('/workspace.html')) {
    text = requiredChange(text, 'Approve a coach', 'Add a staff member');
    text = requiredChange(text, 'Admin — all sessions &amp; notes', 'Admin — view only, no payments or prices');
    text = requiredChange(text, 'Admins can view all sessions and coaching notes. Super admins can also open family registrations and payments. ',
      'Admins can view coaching records and registrations without financial details. Super admins can edit rosters and attendance, and record payments. Only the owner can void payments. ');
    text = requiredChange(text, 'Only the owner can manage accounts.', 'The owner manages access and assigns coaches. To remove access, edit an account and uncheck Account active.');
    text = text.replaceAll('https://starsoccer.ca/', '/')
      .replaceAll('Star Soccer Vancouver', 'Coach Desk').replaceAll('Star Soccer', 'your club');
  }
  if (path.endsWith('/workspace.css')) {
    text += '\n/* The starter exposes only the operations enabled on its server. */\n' +
      '#nav-families,#nav-attention,button[data-tab="profiles"],button[data-tab="assessments"],' +
      '[data-settings-tab="legacy"]{display:none!important}\n';
    // Keep browsing, filters, presentation and playback available to regular admins.
    text += `
      .academy-view-only :is(
        .note-columns > .card:has(#note-form),.note-actions,#planner-note-form,#player-development > button.button,
        #task-editor-title,#task-target,#task-form,.task-row-actions,
        #planner-save,#plan-form button:not(.plan-block-show),#plan-form .dictation-tools,
        #library-form,#library-new,#library-use-saved,#library-view-add,#library-recommendations button,
        .library-card .library-actions button:not([data-view-drill]),
        #resource-add,#resource-form,.resource-actions button,#practice-toolbox button,
        #tactics-save,#tactics-archive,#tactics-save-copy,#tactics-save-library,#tactics-new,#tactics-reuse,
        .tactics-main-toolbar,.tactics-edit-tools,#tactics-add-frame,#tactics-player-tools,#tactics-jump-piece
      ){display:none!important}
      .academy-view-only .note-columns{grid-template-columns:minmax(0,1fr)}
    `;
  }
  if (path.endsWith('/workspace-blocks.js')) {
    text = requiredChange(text, "el.disabled = !enabled || el.dataset.boundary === 'true';",
      "el.disabled = !enabled || el.dataset.boundary === 'true' || (document.documentElement.classList.contains('academy-view-only') && !el.matches('.plan-block-show'));");
  }
  if (path.endsWith('/workspace-tactics.js')) {
    text = requiredChange(text, 'const editable = () => active() && loaded && !pending && !context.busy && !running && !libraryLocked;',
      `const canBrowse = () => active() && loaded && !pending && !context.busy && !running && !libraryLocked;
  const editable = () => canBrowse() && !document.documentElement.classList.contains('academy-view-only');`);
    text = requiredChange(text, 'if (!editable()) return; const chosen = diagrams.find(', 'if (!canBrowse()) return; const chosen = diagrams.find(');
    text = requiredChange(text, 'if (!editable()) return; stopPlayback(); frameIndex = index;', 'if (!canBrowse()) return; stopPlayback(); frameIndex = index;');
    text = requiredChange(text, 'bodyEnabled.disabled = shadowEnabled.disabled = visionEnabled.disabled',
      `librarySelect.disabled = !canBrowse();
    for (const control of frameButtons.children) control.disabled = !canBrowse();
    bodyEnabled.disabled = shadowEnabled.disabled = visionEnabled.disabled`);
  }
  if (path.endsWith('/workspace.js')) {
    text = requiredChange(text, 'window.CoachSessionCreator?.clear();',
      'window.CoachRecovery?.clear();window.CoachSessionCreator?.clear();');
    text = requiredChange(text, 'function showLogin(){generation++;clearPrivate();',
      'function showLogin(){generation++;clearPrivate();window.CoachRecovery?.connect({api});');
    text = requiredChange(text, 'window.CoachSessionCreator?.render({',
      'window.CoachRecovery?.render({profile,data,api,refresh:()=>loadDesk(true)});window.CoachSessionCreator?.render({');
    text = requiredChange(text, 'actions.append(invite);}row.append(info,actions);',
      'actions.append(invite);}window.CoachRecovery?.attach({actions,user:u,credentials,refresh:()=>loadTeam(true)});row.append(info,actions);');
    text = requiredChange(text, /const club=window\.CoachClub\|\|\{[^}]*\};/, 'const club=window.CoachClub;');
    text = requiredChange(text, /const release=node\('p','Last successful website release[^]*?(?=   const links=document\.createElement\('details'\),title=)/,
      'content.append(close);\n');
    text = requiredChange(text, /const action=profile\.familyAccess&&\/\^https:.*?issue\.action:null;/, 'const action=null;');
    text = requiredChange(text, /if\(actionable&&row\.reviewUrl&&profile\.familyAccess&&\(\/\^.*?\)\)\{/,
      "if(actionable&&profile.familyAccess&&/^#view=books&balance=booking-rec[A-Za-z0-9]{14}$/.test(row.reviewUrl)){");
    text = text.replaceAll('?authuser=romeo%40starsoccer.ca', '')
      .replaceAll(' · Vancouver', '').replaceAll("timeZone:'America/Vancouver'", 'timeZone:club.timeZone');
  }
  if (path.endsWith('/workspace-groups.js')) {
    text = requiredChange(text, /const winterWeeks = \[[^]*?(?=  function weekday\()/, 'const campWeek = () => null;\n');
  }
  if (path.endsWith('/workspace-planner.js')) {
    text = text.replace(/window\.CoachClub \|\| \{ timeZone: '[^']+', trainingDays: \[[^\]]+\] \}/, 'window.CoachClub');
  }
  return text.replaceAll('America/Vancouver', 'UTC').replaceAll('Star Soccer', 'Coach Desk');
}

function coachingFixture(text) {
  // Synthetic identity belongs in the test, never in the exported application.
  return text.replaceAll('https://attendance.starsoccer.ca', 'https://desk.academy.test')
    .replace(/(createCoachStore,\s*)OWNER_EMAIL/g, "$1OWNER_EMAIL='owner@academy.test'")
    .replace(/createCoachStore\(\{(\s*)store(?!,\s*ownerEmail)/g, "createCoachStore({$1ownerName:'Academy Owner',ownerEmail:'owner@academy.test',store")
    .replace('createCoachStore({store,ownerEmail:owner})', "createCoachStore({store,ownerEmail:owner,ownerName:'Academy Owner'})")
    .replace(/(createCoach(?:Auth|Handler))\(\{/g, "$1({origin:'https://desk.academy.test',");
}

async function prepare(path, source, display) {
  if (path.endsWith('.woff2')) return source;
  let text = source.toString('utf8');
  if (path === 'package.json') text = starterPackage(text);
  if (path.startsWith('private-attendance/web/')) text = workspaceSource(path, text);
  if (coachingTests.some(name => path === 'tests/' + name + '.test.cjs')) text = coachingFixture(text);
  const server = /^private-attendance\/([^/]+)\.mjs$/.exec(path)?.[1];
  if (server) {
    text = independentIdentity(server, text);
    if (Object.hasOwn(helpers, server)) text = await selectedModule(server, text, display);
    if (server === 'coach-http') text = text.replace("timeZone='America/Vancouver'", "timeZone='UTC'");
    if (server === 'coach-inquiry-view') text = text.replaceAll('Ask Romeo', 'Ask the owner');
  }
  // Fail before writing anything if a source change reintroduces club details.
  if (sourceIdentity.test(text) || /(?:https?:\/\/(?:api\.)?airtable\.com|\bSS-(?:CAMP|PASS|WEEKLY|DAY)-|[\w.+-]+@[\w.-]+\.(?!test\b|invalid\b)[a-z]{2,}(?![\w.-]))/i.test(text))
    throw Error('NON_PORTABLE_SOURCE: ' + path);
  return Buffer.from(text);
}

function disabledWorker() {
  return 'name = "coach-desk-new-club-' + randomBytes(8).toString('hex') + '"\n' +
    'main = "starter-worker.mjs"\ncompatibility_date = "2026-10-28"\ncompatibility_flags = ["nodejs_compat"]\n' +
    'workers_dev = false\npreview_urls = false\n\n[build]\ncommand = "node build-assets.mjs"\n\n' +
    '[vars]\nATTENDANCE_MODE = "disabled"\nOWNER_APPROVED = "false"\nLIVE_EMAIL_SENDS = "false"\n' +
    'LIVE_AIRTABLE_WRITES = "false"\nCOACH_DASHBOARD_ENABLED = "false"\nCOACH_DESK_ONLY = "true"\n' +
    'LEDGER_DATA_PROVIDER = "native"\nPARENT_REGISTRATION_ENABLED = "false"\nCONFIRMATION_DRAFTS = "disabled"\nOFFSITE_BACKUPS = "disabled"\n# Read STARTER.md before provisioning this separate installation.\n\n' +
    '[[durable_objects.bindings]]\nname = "ATTENDANCE_COORDINATOR"\nclass_name = "AttendanceCoordinator"\n\n' +
    '[[migrations]]\ntag = "v1-new-club"\nnew_sqlite_classes = ["AttendanceCoordinator"]\n';
}

export async function exportCoachDesk({destination, config}) {
  const club = independentClub(config), target = resolve(destination), root = await realpath(repository);
  const rel = relative(root, target);
  if (!rel || !rel.startsWith('..' + sep) && rel !== '..' && !isAbsolute(rel)) throw Error('EXPORT_MUST_BE_OUTSIDE_SOURCE');
  // Refuse any existing destination, including symlinks. Never overwrite or delete.
  try { await lstat(target); throw Error('EXPORT_DESTINATION_EXISTS'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (await realpath(dirname(target)) !== dirname(target)) throw Error('EXPORT_PARENT_MUST_BE_REAL_DIRECTORY');

  const sources = new Map(), prepared = new Map();
  for (const path of SOURCE_FILES) {
    const source = resolve(root, path), stat = await lstat(source);
    if (!stat.isFile() || stat.isSymbolicLink() || await realpath(source) !== source)
      throw Error('EXPORT_REQUIRES_REGULAR_SOURCE_FILES');
    sources.set(path, await readFile(source));
  }
  const display = sources.get('private-attendance/booking-display.mjs').toString('utf8');
  for (const [path, source] of sources) {
    if (path === 'private-attendance/booking-display.mjs') continue; // Inlined by selectedModule.
    const output = path.replace('/build-starter-assets.mjs', '/build-assets.mjs');
    prepared.set(output, await prepare(path, source, display));
  }
  // No mailbox mappings in a new installation. Never read the operator's file.
  prepared.set('private-attendance/coach-mailboxes.mjs', 'export const coachMailbox = () => undefined;\n');
  prepared.set('private-attendance/club-config.json', JSON.stringify(club, null, 2) + '\n');
  const mark = (club.name.length <= 12 ? club.name : club.name.split(/\s+/).map(word=>word[0]).slice(0,4).join('').toUpperCase())
    .replaceAll('&','&amp;');
  prepared.set('private-attendance/web/logo.svg',
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 180 60"><rect width="180" height="60" rx="12" fill="' + club.accent + '"/>' +
    '<text x="90" y="37" text-anchor="middle" font-family="sans-serif" font-weight="bold" font-size="20" fill="#10212c">' + mark + '</text></svg>\n');
  prepared.set('private-attendance/cloudflare/wrangler.club.toml', disabledWorker());
  prepared.set('.gitignore', [
    'node_modules/', 'outputs/', '.env*', '.dev.vars*', '*.dpapi', '*.pending', '*.sqlite*', '*.db*', '*.cdesk', '.wrangler/',
    'private-attendance/data/', 'private-attendance/.state/', 'private-attendance/cloudflare/assets.generated.mjs',
    'private-attendance/cloudflare/wrangler.live.toml', ''
  ].join('\n'));
  prepared.set('README.md', '# Coach Desk club starter\n\n' +
    'This independent, disabled installation contains no operational records or credentials. ' +
    'Read [the setup and verification guide](private-attendance/STARTER.md) before provisioning a separate deployment.\n\n' +
    'Run `pnpm install --frozen-lockfile`, `pnpm build`, `pnpm test` and `pnpm start` for local verification. ' +
    'The fictional preview tests registration, roster placement and local unsent drafts. No external mailbox or payment service is connected.\n');

  await mkdir(target);
  const files = [];
  for (const [path, body] of prepared) {
    const output = resolve(target, path);
    await mkdir(dirname(output), {recursive: true});
    await writeFile(output, body, {flag: 'wx'});
    files.push({path, sha256: createHash('sha256').update(body).digest('hex')});
  }
  const manifest = {schemaVersion: 1, containsPrivateData: false, automaticDeployment: false, files};
  await writeFile(resolve(target, 'source-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', {flag: 'wx'});
  return {directory: target, files: files.length + 1, deployable: false};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [destination, configPath, ...rest] = process.argv.slice(2);
  if (!destination || !configPath || rest.length) throw Error('Usage: node scripts/export-coach-desk.mjs NEW_DIRECTORY PUBLIC_CLUB_CONFIG_JSON');
  const result = await exportCoachDesk({destination, config: JSON.parse(await readFile(resolve(configPath), 'utf8'))});
  console.log('Prepared ' + result.files + ' source files in a new, disabled club starter. No records, credentials or deployment copied.');
}

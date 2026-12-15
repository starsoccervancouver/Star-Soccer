# Reuse Coach Desk for another club

Coach Desk is designed as **one club per isolated deployment**. It is not a shared multi-tenant database, a marketplace, or an automatically activated hosted product. Star Soccer continues to use its existing live service and approved accounts.

## Public brand configuration

`club-config.json` controls the club name, HTTPS public-site link, timezone, visible training weekdays, and a light accent color. Weekdays use JavaScript numbering: Sunday 0 through Saturday 6. This config contains no contacts, record identifiers, credentials, permissions or capacity controls. The build rejects unknown fields, unsafe URLs, invalid timezones, duplicate weekdays and dark accents with poor contrast against dark labels. Use your own local `web/logo.svg`; do not include third-party tracking in the logo.

The same-origin `club-config.js` is generated at build time. Staff information is still available only through authenticated, role-scoped routes. Changing public branding can never approve a coach or increase capacity.

## Prepare a separate source starter

Run `pnpm install --frozen-lockfile` in the source repository for the allowlisted helper build. The destination must be new, outside this repository and under an existing real directory. Use only a public brand file for the intended club.

```sh
node scripts/export-coach-desk.mjs /absolute/path/new-club /absolute/path/club-config.json
```

The exporter copies an explicit list of source files and generates a manifest with SHA-256 hashes. It writes a new inactive Worker configuration and local club logo. It excludes live configuration, private data, snapshots, operator mailboxes, production adapters, prices, generated assets, dependencies, Git history and credentials. A starter is an independent source release. Re-export into a new directory to review upgrades, then diff before changing any existing installation.

## Provision a new club

Follow [the independent setup guide](STARTER.md) for the complete local demonstration and deployment checklist.

A new installation has its own origin, Worker, SQLite Durable Object namespace, approved owner and one-time passkey setup. No Airtable account, cutover checkpoint, Google OAuth client, imported schema, roster token or snapshot is required. Owners can create private sessions, publish branded camp pages and assign approved coaches to individual dates. A coach sees only assigned sessions. The optional parent registration form books a package once and covers each selected date. Owner review handles uncertain matches. The fictional preview enables intake and one local unsent draft per new accepted parent booking. Exports keep PARENT_REGISTRATION_ENABLED and CONFIRMATION_DRAFTS disabled. See [the setup and review guide](STARTER.md). The independent pilot records attendance per date and offline cash or e-transfer payments per accepted booking. Owners and super admins can manage roster exceptions and record payments. Owners alone can void payments. Regular admins have read-only access without financial fields. Assigned coaches can correct and clear attendance. No external payment service, scheduler or email transport is enabled.

## Existing Star Soccer deployment

The original live service uses its own Worker and native routing after a verified import and cutover. Its operator tools, identity defaults, passkeys, Google access, provider credentials, mailbox coordinator, jobs and rollout procedure belong to that deployment. Keep those resources separate. Never point the new configuration at an existing namespace. No production migration follows from exporting this starter.

## Shared application reference

The following sections describe the wider shared application and historical feature work. The independent Worker explicitly allows only the routes in [starter-worker.mjs](cloudflare/starter-worker.mjs). See the pilot audit for its tested features and remaining gaps.


## Tactics and animated drill setups

The session planner includes a private 2D tactics board. Coaches can place generic team markers, cones, balls and goals; duplicate phases; move pieces between phases; and play the movement sequence. Boards belong to a dated session and share its coach assignment permissions. They never use player identities automatically and never update attendance, capacity, parent replies or payment records.

The existing private SQLite store adds the `coach_diagrams` table and session index with `CREATE IF NOT EXISTS` on startup. No existing tables or rows are replaced, no Airtable fields change, and no Cloudflare namespace migration is required. Save/archive operations are audited and use expected versions to reject conflicting edits. Session text plans and diagrams save independently. Unsaved boards and undo history stay in memory and clear on sign-out; nothing is saved to browser storage.

The source-only export includes the board, strict data validator, backend routes and isolated tests. Other clubs receive their own empty store, branding, approved accounts and session assignments. There are no third-party tactics libraries, licensed drill templates, parent messages or additional credentials.

## Day-first session planning

The workspace starts with recurring training groups. A group opens its next scheduled session, with dates selectable only inside that group. The roster exposes a verified existing Weekly program link as programId; recurrence also requires the same weekday, time and venue. Distinct programs or slots are never combined. Unmapped rows are grouped for browsing only and share no cross-date note history. Both group and player note history are scoped to the verified recurring group. New drawer notes use the existing private note endpoint and permissions, with uncertain-save readback before any retry.

Drill ideas, animated tactics and the session run sheet open in drawers. Closing a drawer preserves drafts and pauses playback; changing sessions, refreshing or signing out retains the existing discard checks. All new UI state stays in memory. No schema, credentials, attendance records, capacity rules or email behavior change.

## Profile and workspace preferences

Settings & profile groups account details, Team & access, the activity log and existing coaching records. Owner/admin/coach permissions remain enforced by the same server routes. Only the owner can manage accounts; activity and legacy records remain restricted to full-access users. Coaching team is a separate read-only directory for owners and full-access admins, with explicit session assignments, deduplicated roster players and each coach's latest 200 non-archived notes. Its routes return no credentials or account-management controls; ordinary coaches cannot access them.

The starting view, layout spacing and reduced interface motion are optional browser preferences. Only these three validated presentation choices are saved under `coach-desk-display-v1`; no names, emails, player data or permissions are written to browser storage. Preferences apply to that browser and can be restored to defaults. Profiles show existing account details rather than providing a second permission editor.

## Coach Desk audit improvements

The planner keeps an in-progress session available, clears stale plan content when a load fails, and offers an explicit retry. Notes have search, limited history with a load-more control, and dictation in the planner drawer. Follow-ups support title and due-date edits, session filtering and search; drafts retain their original session, and saves preserve record versions and authors. Draft guards cover navigation, session changes, refresh and sign-out, while uncertain saves are checked against saved records before another attempt.

Coaches can copy an accessible session's tactics setup into a new unsaved setup without changing its source. The run sheet compares activity timers with the recorded session length and warns when unsaved plan edits are missing from field or print views. These changes use existing authenticated routes and records: no database or Airtable migration, new credentials, attendance changes, capacity changes or email activation is required.

The full audit browser suites and fixture assets are in the original repository. The independent package includes its own mobile passkey and session journey in `tests/starter-browser.cjs`.

## Focused planning and reusable drills

Training groups are the entry point. Choosing a group opens its next session in a full-screen workspace with Attendance, Session plan and Player & group notes sections; Back to groups and Home are the explicit exits. Recorded dates are selected only inside the group. Draft checks cover session plans, notes, tactics and reusable drill edits. Repeated typing no longer rebuilds supporting panels when their data has not changed. Returning to the same loaded plan reuses the in-memory result; Refresh roster reloads the saved plan and server versions still reject concurrent edits.

The drill archive uses an additive `coach_drills` table and author index in the existing private SQLite store. Startup uses `CREATE TABLE IF NOT EXISTS`; no existing rows, Airtable fields, namespace, credentials, roster or attendance behavior are changed. Coaches see their own drills; owner/admin accounts can access all drills while the original author is retained. Creates use an author-scoped request ID, edits require the expected version, and archive is a soft deletion. Saved session text remains independent of a drill being edited or archived. The library can store validated diagram data, but the current editor creates text drills; dated animated setups remain in the tactics tool.

Suggestions use explicit practice-topic keywords in the already authorized group or selected player's notes. History requires a verified program ID plus matching weekday, time and venue; unmapped sessions use only their own notes. Matching saved drills are offered before original starter ideas. Suggestions explain the topic match and require a coach to add them; they are not assessments or automatic training decisions. No notes go to a third-party AI service or into a shared plan through a suggestion. The archive editor prompts coaches to keep reusable descriptions free of player names or private observations. In-memory drafts, library data and note matching state clear on sign-out or account changes.

The starter initializes a fresh archive and includes generic drill and tactics checks. The original repository retains the broader planning and browser privacy suites.

## Recurring groups and player folders

The homepage and workspace chooser show groups, never a flat session list. Each selected group has its own date picker, including cancelled dates for read-only history. Player folders show only authorized notes from that verified group, with a separate group-notes folder. A player absent from the selected date can still have their history read, but adding a note requires choosing a date where the player is on the roster. Notes retain their original dated session and author. Main note exports follow the selected folder.

This navigation change needs no Airtable or database migration. Existing notes, plans, attendance IDs, capacity logic and private access rules remain authoritative. Private note drafts and player-folder state remain in memory and clear on sign-out. Workspace links can now retain a view and opaque session ID in the URL fragment; restoring a link checks the signed-in account's accessible roster and unsaved changes. Parent email behavior and scheduled jobs do not change.

### Planning and development improvements

The library searches private saved drills, research presets and original starters together, with source, age and activity-stage filters. Presets are immutable public source data; using one creates an editable draft. Adding a drill to a session appends one timed activity without rewriting legacy supporting notes. Each activity can keep an optional diagram snapshot, saved with the shared plan and shown in the field and print views. The standalone tactics board remains separate; changing it does not silently overwrite a saved activity. Complete plan content is limited to 62,000 UTF-8 bytes within the existing 64,000-byte request limit. The 16-activity limit, recovery checks and private drill ownership still apply.

Player profiles support inline private notes and development goals. The existing notes API accepts optional `goal` metadata: `successMeasure`, `status` (`planned`, `in-progress`, `achieved`), `evidence` and an optional accessible saved `drillId`. Evidence is a coaching observation linked to the note's session, not proof of physical attendance. Profiles do not publish parent-facing reports.

Initialization adds a nullable `goal_json` column to `coach_notes` if needed. Existing bodies, authors, dates, versions and attendance records remain unchanged. Legacy clients may omit `goal` to preserve metadata; explicit null clears it, as does changing away from the Goal category. Structured goals require an individual player. Local SQLite and the Durable Object adapter migration, validation, ownership and version conflicts are covered in `tests/coach-goals.test.cjs`; browser fixtures use fictional records only.

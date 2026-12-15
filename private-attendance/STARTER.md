# Coach Desk · independent club review

The export starts disabled. Use fictional accounts and families in the local preview. Camp registration, rosters, attendance and offline payment records share one academy database. The preview cannot send messages, collect money or issue refunds. Keep real registration links on their current destinations until a separate release is approved.

## Run a fictional academy locally

Use Node 24 and pnpm 11. Start in an export built with a fictional site such as https://pine.test/ or https://lake.test/. The public club file is under private-attendance. Use only fictional information. No cloud login or provider account is involved.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm test
pnpm exec playwright install chromium
pnpm start --check
pnpm test:browser
pnpm start
```

The preview launches an isolated Chromium window with a virtual passkey. Requests go to the actual built Worker and a fresh in-memory SQLite database. All unrelated origins are blocked. Choose **Set up secure sign-in**, then **New session** in Overview. Save a dated session, choose **Assign coach**, create a fictional coach, then select their checkbox. Closing the preview drops these demo records. The automated browser check uses two separate browser contexts without a clipboard or mailbox. File reopen and Worker restart checks are separate. Never use this preview or its test authenticator for real accounts.

## Create and publish a camp

1. As the owner, go to **Overview → Camps → New camp**. Enter a public name, description and venue. Keep staff, player and guardian details out of these fields.
2. Set the first and last days, tap any dates to skip, and set local hours and the venue time zone. The academy time zone is the default. Choose up to 60 days within a year, with the same hours each day. Enter ages, capacity and one CAD price per player for the entire camp.
3. **Save draft** keeps the details private. **Preview camp** also saves your edits and shows the page parents would see. Check the dates and price, then choose **Publish camp**. This creates the scheduled sessions together. Use **Assign coach** on each new date.
4. Select **Copy link**. Reopen it later with **Registration link**. For local review use **Open published page** within the preview browser. The fictional domain works only there. In an approved hosted environment the copied URL can be the destination of the academy website’s Register button.
5. Saved edits stay private until **Publish changes**. The URL stays the same. Republish retains plans and assignments on the same dates, cancels removed dates without erasing their history and creates new dates without coaches. **Unpublish** removes public access while retaining the schedule. A conflict with a separate session requires reviewing the date, title, venue and start time.

An interrupted publication or response can be retried. If a different window has changed the record, reopen the latest version. No registration is confirmed by publication.

## Register a player and check both rosters

1. Use the published link for a future two-day camp. Enter a fictional player, date of birth, guardian and email. Tick the package agreement. A player must meet the age range on the first camp day. Registration closes at the first scheduled start in the venue time zone.
2. **Place confirmed** means the whole package was booked once and each selected roster now includes the player. Save the dates and price on screen. No email is sent, payment collected or attendance marked. A full camp accepts no more bookings. A withdrawn link is unavailable.
3. **Registration received** after a repeat means no additional place was booked. If the original response failed, retry the same form. A signed form lasts two hours. Reload the published link after expiry or changes to the offer. All prices and dates are checked against the published version.
4. **Pending review** holds no seat. Open **Overview → Camps → Registrations** as owner. Check the reason and contact the guardian separately if needed. Choose **Decline** for a duplicate. Use **Verify player → Confirm place** only for a verified distinct child. The system rechecks the dates, eligibility, identity and capacity before booking at the agreed price. A conflicting guardian or an existing booking for the same identity cannot be overridden. Declining never removes another booking.
5. Open **Training schedule → Roster** under each date. Use **Refresh roster** if the desk was already open. Coaches get names and ages on their assigned dates only. The owner can review contacts, original dates and package prices. Changing the price affects future bookings only. After a booking, keep the venue, dates, hours and time zone, retain enough places and include all booked ages. Create a new camp for a different schedule.

Only a keyed match and age are retained for the birth date. The guardian and email are self-reported. No ownership check of the email address is performed. Before real use, review consent, privacy and retention, owner follow-up, protection against automated submissions, monitoring and backup recovery. The built-in per-source submission limit resets on a Worker restart. It is not identity verification.

## Use a phone on the training day

1. In **Overview**, expand **Roster** on the training date. Owners and super admins have **Manage roster**. **Add player** offers registered players and a guest form. A manual entry reserves a place on this date only and creates no booking or confirmation.
2. Use **Remove → Remove from date** for a roster mistake. This keeps the original booking, package price, other dates and attendance history. Use **Removed players → Restore** if a place is available. A booked package still counts against the package limit.
3. Assigned coaches can tap **Present**, **Absent** or **Clear** from the session date onward in the venue time zone. Tap the other mark to correct it. A failed save offers a safe retry. If someone else has changed the mark, refresh the roster first.
4. Open **Camps → Registrations**. Check the player, guardian and dates. Tap **Record payment**. The amount starts at the remaining balance. For partial payment enter the amount received, select **Cash** or **E-transfer**, then **Save payment**. Only record a payment you have verified. Each entry goes to that booking alone. Attendance never changes the package price.
5. Open **Payment history** on a paid booking or **Record payment** on a partly paid booking to check entries. The owner can choose **Void payment**, enter a reason and confirm. The history keeps the original amount and correction. If needed, record the correct amount as a separate entry. No money changes hands through this tool.

| Staff role | Access in this pilot |
|---|---|
| Owner | All dates, roster changes, attendance, recording and voiding payments, publication, registration decisions, draft recovery, accounts and coach assignments |
| Super admin | All dates, roster changes, attendance, registration details, draft previews, balances and payment recording. Only the owner can void a payment. |
| Admin | Read-only coaching records, rosters, attendance and registrations across the academy. Private financial fields and confirmation drafts are withheld. |
| Coach | Assigned dates and players, including marking, correcting or clearing attendance. No access to registration contacts, payments or confirmation drafts. |

The owner can change an account’s role or uncheck **Account active** in team settings. Changing access invalidates prior sessions and unfinished setup links. The public camp page still displays the advertised price to visitors.

## Review a confirmation draft

1. In the fictional preview, register a player through the camp link. A confirmed place creates one unsent draft for the guardian. If the original form requires review, the draft waits for the owner to verify and confirm a distinct player. Declined requests, manual roster edits and billing changes do not qualify.
2. As owner, open **Overview → Camps → Registrations → View draft**. Check the recipient, academy, player, camp, venue, local times, dates and agreed price. A package has one draft for all dates. The same player can receive a separate draft for a new booking. There is no Send button.
3. A priced booking starts with **No payment recorded**. A free camp says **No payment required**. If the first draft is composed later, it uses the recorded payments for this booking at that time. Subsequent payments and corrections leave that original draft unchanged. Check the booking for the current balance.
4. If a camp shows **draft pending**, open **Registrations**. Pending confirmations appear first. **Retry draft** checks for an existing copy before finishing the original job. It never books another place. If the original submission or contact cannot be verified, leave the draft pending and investigate the booking. Existing confirmed places remain on the roster.

The fictional harness uses `CONFIRMATION_DRAFTS=local` with a dedicated SQLite test mailbox on a .test domain. No mail account is connected. Both the job and the saved draft use the booking ID as their unique key. The draft preserves the programme version accepted by the family and the academy branding at acceptance. The entire local preview disappears on close. Real domains reject local draft mode. Leave the exported setting disabled. An absent or disabled setting creates no jobs, hides the draft controls and preserves existing history. Enabling it creates no retroactive drafts.

To verify the actual SQLite Durable Object runtime and resource counters, run these optional commands in the disposable export. They install only the local test runtime. The Worker does not depend on it.

```sh
pnpm add -D -E --ignore-scripts miniflare@5.20261208.1
pnpm test:workerd --built --webauthn
```

## Recover access after a lost phone

**Set this up before losing the device.** Open your profile as the owner, choose **Account recovery → Create recovery code** and verify your current passkey. Store the code somewhere you can reach without that phone. Treat it like a key to the whole account. Only a digest stays in the database. The original code cannot be looked up. Creating another invalidates the previous one.

- **Owner** — On the new device, open the academy sign-in page and choose **Lost your phone?** Enter the latest code and save a new passkey. Completion consumes that code and invalidates the previous passkeys and sessions. A cancelled verification leaves the code usable. If the device lost its connection after saving, try the new passkey first. Create a new recovery code and store it offline.
- **Staff** — The owner checks the person's identity, opens **Team & access → Replace phone** for that account and verifies their own passkey. This immediately signs out the staff account and revokes its passkeys. Share the fresh 30-minute setup link privately. Existing assignments stay attached. If the link is lost or expires, issue another setup link. No email is sent.
- **No owner passkey or code available** — Keep the original store intact. Escalate to the academy’s authorized operator for identity verification. The initial setup link cannot unlock an enrolled account. Never delete passkeys or change the owner in storage. A full restore is a separate disaster recovery procedure with a possible gap after the backup.

## Save and verify an encrypted backup

1. The operator provides a unique random 32-byte base64url secret named `ACADEMY_BACKUP_KEY` for this installation. Keep an independent protected copy separate from the backup files, login codes and cookie secret. Retain older keys while their archives are still needed. The browser never receives this key. Without the right key a backup cannot be recovered.
2. As owner, open your profile and choose **Download backup → Verify passkey → Save encrypted file**. Save the dated `.cdesk` file away from the phone. A single snapshot covers records up to that instant. Repeat after important changes and before upgrades. There is no automatic schedule. The pilot rejects files above 4 MiB. It never silently drops rows.
3. On a trusted machine, use a matching export with the correct public club configuration. Supply `CLUB_ID`, `COACH_ORIGIN`, `COACH_OWNER_EMAIL`, `COACH_OWNER_NAME` and the backup key through the private process environment. Run `pnpm backup:check "path/to/file.cdesk"`. This rehearses a restore into an isolated memory-only database and prints the capture timestamp, SHA-256 and counts. It neither connects to a site nor creates a plaintext file. Compare the counts and timestamp with the academy’s records.
4. Backups preserve the matching key, families, sessions, original prices, accepted bookings, seats and exceptions, attendance history, payments and voids, drafts and pending acknowledgements, notes, staff roles, assignments and operation history. They omit sign-in sessions, passkeys, invitations, temporary challenges and recovery codes. Restored users need fresh enrollment.

### Rehearse with a fictional export

Use a new test-only backup key for each fictional club. For a temporary local demo in PowerShell, keep the same shell open until you finish the rehearsal. This key disappears when the shell closes. Never use this method to keep the only copy of a real key.

```powershell
$env:ACADEMY_BACKUP_KEY = node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('base64url'))"
pnpm start --with-backups
# Make a booking, mark the roster, enter a payment and download a backup.
# Close the demo, then use the path to the file you saved.
pnpm start --restore "path/to/file.cdesk"
```

Enroll a new test owner. Verify the registration link, both rosters, the attendance mark, booking balance and original unsent draft. Both preview modes use disposable stores on fictional domains. The test suite exercises download and restoration automatically.

### Hourly offsite backups

As owner, open **Profile → Account recovery** to check **Hourly offsite backup**. The time is the capture time in your academy’s time zone. **Verified** means Coach Desk read the encrypted file back, checked its digest and decrypted it for this academy. It does not guarantee that later edits are covered. **Waiting** means there is no verified file yet. **Overdue** means more than two hours have passed since activation or the last verified capture. If you see **Failed**, **Overdue** or **Setup needed**, save a manual copy if available and contact the operator. Refresh the desk after the next scheduled run. The starter alone sends no alerts. Configure separate monitoring when provisioning the deployment.

**Operator setup for an approved environment**

1. Start with a fresh export per academy. Set the same four identity variables as for the file check above. Run `pnpm backup:prepare <private-bucket-name>` with a unique lowercase bucket name. This offline step writes `academy-binding-v1` and `wrangler.offsite.toml` under `outputs/offsite/<private-bucket-name>/`. It contacts no provider. The review template has the schedule but keeps the desk disabled. Never replace an existing deployment or namespace with this template.
2. After approval, create a dedicated private R2 bucket with no public access. Keep it separate from the other academy and from the database. Set approved retention and [bucket locks](https://developers.cloudflare.com/r2/buckets/bucket-locks/) before relying on the files. Preserve the marker for the lifetime of the bucket. Upload the generated marker once as the exact key `academy-binding-v1`, without editing it. Stop on an existing or mismatched marker. Never repurpose a bucket. Hold a separate protected copy of the academy’s key outside this account.
3. After owner enrollment, configure the server secret `ACADEMY_BACKUP_KEY` separately from the cookie key. Apply only the reviewed `ACADEMY_BACKUPS` bucket binding, `OFFSITE_BACKUPS = "hourly"` and [Cron trigger](https://developers.cloudflare.com/workers/configuration/cron-triggers/) `17 * * * *` to that academy’s approved configuration. Preserve its other settings. The first scheduled event after activation should run at minute 17 UTC. No staff phone needs to be open.
4. Check the owner status, the Worker event result and the new object under `snapshots/v1/<academy fingerprint>/YYYY-MM-DDTHHZ.cdesk`. Verify an independently downloaded copy using `pnpm backup:check`. Record the digest and capture time in protected storage separate from the bucket. Rehearse the procedure below against an empty destination before release. Restore tests should include a retry and a comparison of every operational record.
5. An interrupted upload gets one retry if no object can be found. Repeated triggers check the existing file. Coach Desk never overwrites or deletes old files. Monitor failures, missed events, archive size and storage costs. Check the binding, marker, key, owner enrollment, size limit and trigger before the next hour. Retain the last good file. Pause by disabling the schedule and setting `OFFSITE_BACKUPS = "disabled"`. A separate backup outside the provider account is still needed for loss of that entire account.

### Operator procedure for a future approved recovery

1. Verify the request and owner independently. Review the backup age and record any changes since capture. Freeze incoming changes before final comparison. Keep the original store isolated and untouched. Avoid running two writable installations against the same academy.
2. Check the archive locally first. Prepare a new empty SQLite Durable Object namespace, restricted to the operator during recovery. Keep the same club ID, site, time zone, staff origin and owner identity. Use the matching application build and archive key, a fresh cookie key and a new approved owner setup hash and deadline. Keep public registration, outgoing email and integrations off.
3. Turn off scheduled backups on the fresh destination. Set `RESTORE_SHA256` to the independently verified lowercase digest and `RESTORE_UNTIL` to a fixed Unix timestamp in milliseconds within 30 minutes. Any restore setting locks the normal staff pages and parent forms. Use the private operator channel for a POST to `/workspace/api/recovery/restore` with `Content-Type: application/octet-stream` and the configured Origin header. Never submit keys, SQL or plaintext records.
   - **Downloaded file** — Send the exact verified binary file as the body. Leave both remote restore settings absent.
   - **Direct from offsite storage** — Bind the original private bucket, with read-only access where possible. Pin the exact object key in `RESTORE_OBJECT` in the deployment. Generate a fresh random 32-byte base64url operator token without padding for this destination and this exact file. Set `RESTORE_AUTH_HASH` to its lowercase SHA-256 digest. Send an empty body and present the token privately as `Authorization: Bearer <operator-token>`. Keep it out of URLs, history and logs. Do not reuse the enrollment code. A request cannot choose the file or upload a replacement.
   - **Changing the selected backup** — Stop requests first. A new Worker version may be visible before its storage coordinator has switched versions. With a reused token the older coordinator could still install the previous file. Use a fresh destination and a different token when changing the file. Verify the deployment, bucket, object name and digest together. A replay on the first expected install requires investigation before proceeding.
4. Wait for `restored: true`. On a lost response, retry the same request while still locked and authorized. A successful repeat reports `replay: true` and makes no changes. A mismatched, damaged or incompatible file, incorrect key or nonempty destination is rejected. Keep the installation locked if any verification fails. No merge or in-place restore is available.
5. Remove all restore settings, the recovery bucket binding and the temporary operator credential and restart behind restricted access. Cloudflare retained `RESTORE_AUTH_HASH` during the hosted rehearsal when the upload omitted that secret. Explicitly remove it from the recovery Worker and read back the binding names. Verify that no `RESTORE_*` setting remains, the sign-in screen loads and the signed-out desk consistently returns HTTP 401. Enroll the verified owner with a fresh one-time setup link. Create a new offline recovery code, check all staff roles and re-enroll staff individually. Reconcile bookings, seats, marks, amounts, voids, original draft content and pending work. Use the original request identities for any retries. Recover missing later activity only from verified evidence. Never create replacement payments or messages merely to balance totals.
6. Obtain release approval before reopening. If checks fail, keep the candidate offline and return to the intact original only after reconciling intervening activity. Retain the encrypted recovery file and key under separate academy controls.

## Technical setup for a future isolated environment

Review only. No upload, binding, DNS, secret, account or billing change is part of export.

1. Give the club a dedicated Worker, a distinct approved HTTPS subdomain of the configured public site, a new SQLite Durable Object namespace, and a separately controlled backup and restore boundary. Remove a leading www from the public host when choosing the subdomain. Use the supplied local class binding and initial SQLite migration only on a new namespace. Keep the object name academy-v1 stable within that namespace. Do not bind another script, import a snapshot, share a cookie key, reuse a store or schedule unrelated jobs. Use the separate hourly procedure only after approval.
2. Validate the brand, logo, public site, supported local timezone and weekdays. Rebuild. Configure CLUB_ID as a permanent lowercase slug with single internal hyphens, 3–48 characters. Configure COACH_ORIGIN as the exact HTTPS staff origin with no trailing slash. Set COACH_OWNER_NAME and COACH_OWNER_EMAIL privately for the approved owner. Use an independent 32-byte cryptographically random base64url COOKIE_KEY. Do not copy credentials or staff records. Only the owner can approve coaches and assign sessions.
3. Immediately before the approved owner's first visit, generate another independent 32-byte random base64url string without padding in a secure credential manager. Store only the lowercase SHA-256 hex digest of that string as OWNER_SETUP_HASH and a fixed epoch millisecond expiry less than 30 minutes ahead as OWNER_SETUP_UNTIL. Give the raw value only to the approved owner as the fragment of their private /workspace#enroll= link. Never log, commit or paste the link into a registration page. Treat possession as permission to enroll. A new approved hash invalidates the old invitation on restart. If it has expired before enrollment, provision a new hash and deadline. Remove both setup values once enrolled. Changing either cannot replace an enrolled passkey. After enrollment, create a one-time recovery code as described above.
4. After separate environment approval only, set OWNER_APPROVED, COACH_DASHBOARD_ENABLED and COACH_DESK_ONLY to true, ATTENDANCE_MODE to live and LEDGER_DATA_PROVIDER to native. Keep LIVE_EMAIL_SENDS and LIVE_AIRTABLE_WRITES false. No external provider credentials are accepted. Defaults are off. The first valid API access initializes the schema, owner and one-time setup. These same activation flags exist only inside the local synthetic harness during tests.
5. Confirm a signed-out desk read returns 401. Enroll with a real device in the dedicated approved test environment, sign out and sign back in. Save a session, retry the same request, assign one coach, then restart the Worker. Check that an unassigned coach sees no sessions. The idempotency key is a UUID. Same-day sessions with the same title, venue and local start identify one slot. A conflicting capacity or end time requires review. Nonexistent or ambiguous local times are rejected. Parent intake is separately gated. Set PARENT_REGISTRATION_ENABLED to the string true only in an explicitly approved environment. If missing or false, published details remain readable and the form and approvals are disabled. Verify a fresh parent submission, repeated submission, last place, owner review and restricted rosters before changing any website link.
6. If the store or identity mismatches, stop. Restore the matching configuration or recover a verified backup into a separate namespace under the same club's controls. Do not delete, relabel or repoint the existing store. Keep the service disabled until the original owner, schema version, staff access, sessions, replay behaviour and backup recovery have been checked. Changing ownership or timezone requires an explicit future migration. Test recovery and loss of the only owner passkey before live use.

V1 stores schema metadata and a deployment fingerprint in ol_import, the dated-session definition in ol_catalog, records in ol_record and the corresponding durable request and audit entries in ol_event. After verifying the same owner and deployment, startup adds academy_programmes, academy_programme_versions, academy_programme_sessions and the six camp_ tables for matching, families, players, requests, bookings and dated seats inside the same transaction. Back up the entire store together, including the matching key. No external import, manual SQL, new binding or namespace change is required. An incomplete schema fails closed. Keep an isolated backup before any future approved upgrade. Verify prior dates and assignments, saved links, preview, registration and withdrawal in a separate test restore before any release. To pause intake, disable PARENT_REGISTRATION_ENABLED, restart and verify existing forms can no longer submit. Preserve the current ledger and application for booked rosters. Older publication-only builds cannot enforce booking protections.

On an existing pilot store, initialization adds desk_attendance, desk_extra_seats, desk_seat_state, the academy_active_seats view, booking_payments and booking_payment_voids. Preserve the existing confirmation and audit tables. Verify an accepted multi-day booking, its original draft, a coach assignment and a partial payment after restart. Retry the same save and verify one receipt. Older builds cannot honour these attendance, roster, staff and payment rules. If a release fails, pause access and restore a verified matching application and store together in isolation. Reconcile any intervening entries before reopening.

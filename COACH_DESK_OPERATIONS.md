# Coach Desk release operations

## Gmail intake

The owner connects the Star Soccer account from **Settings → Gmail and Airtable** at the main Coach Desk entry. Enable the Gmail API in the Google Cloud project that owns the existing web OAuth client. Gmail consent uses its registered Coach Desk callback and requests `gmail.readonly` with offline access. Settings shows connection status, the last check and retry errors. Disconnect removes the stored refresh token and cancels the cloud alarm.

An isolated Cloudflare Durable Object normally checks Gmail history every two minutes while connected. It drains queued changes between checks and allows five minutes before retrying a failed sync or Airtable write. On first connection it reads the preceding day and existing Deposited notices. Gmail history expiration triggers catch-up from the last scan. Source lives in `private-attendance/gmail-cloud.mjs`, `gmail-message.mjs` and `gmail-ledger.mjs`. Run `node --test tests/gmail-sync.test.cjs` to verify changes using fictional records.

Inquiries enter **Email Intake**. Structured registrations also enter **Website Registrations** for placement review. An authenticated incoming Interac notice with the owner's **Deposited** label can create a verified family receipt. Applying money to a booking requires an unambiguous match. Airtable calculates the resulting balances. Review unresolved matches in **Email Intake → Needs clarification** and check existing allocations before applying a receipt manually.

For a single-player inquiry, reply to the parent in the same Gmail conversation. Include a line starting with `Player:` and the child's full name, a line starting with `Session:` and the program, date, time and venue, and the sentence “Please reply to confirm.” A clear direct acceptance creates or reuses the family and player. Open **Coach Desk → Reports → Registrations**, check the latest conversation and approve the booking by adding the existing player to the agreed session at the agreed fee. The regular confirmation draft check then applies. Review ambiguous replies in Gmail.

The Star Soccer owner can open **JARVIS Star Soccer inquiries** from the Windows Start menu. It reads recent inquiries from Airtable while the owner is signed in and links to the original conversations. In Coach Desk, the owner’s Gmail status reports `inquiryAcceptanceEnabled` and `inquiryAcceptanceActivatedAt`. Set `INQUIRY_ACCEPTANCE_ENABLED=true` to start processing future replies, or `false` to turn it off.

Automatic camp placement is opt-in. Set `CAMP_AUTO_PLACE_SINCE` to the UTC cutover timestamp in the private Worker configuration only after the camp sessions and attendance coverage have been verified. The Airtable configuration must designate the Worker as the exclusive writer. Pause automatic placement before making manual changes to the same camp roster or capacity. Use current session attendance to check capacity and reconcile any owner-reported headcount before activation.

1. With verified Gmail filing enabled, each structured family submission is processed per player reference. Weekly and camp placement compare the requested dates, price, player, family, capacity and dated roster. Ambiguities remain in the owner operations report.
2. An accepted upcoming booking with complete session coverage can generate one unsent Gmail draft from the saved Review 05 master. The owner sends it. A sending timeout or previously linked piece of correspondence requires an owner check before another draft is created.
3. The worker recognizes the actual sent confirmation and records its Gmail ID. Put **Payments - Incoming/Deposited** on a verified bank deposit. Cash is recorded separately. The owner report shows exact-message matches, receipt allocations, due balances and future charges.
4. Open **Reports → Owner operations report** for roster, Calendar, coach pay, winter camp and paid registration checks. Calendar comparisons require the Calendar API and the owner's read-only events permission.

Review conflicting families, duplicate players, overlapping bookings, and full or changed sessions in the ledger. After a failed write, check the registration, booking and attendance together before intervening. The sync uses stable source keys to retry a placement without creating duplicate coverage.

The guarded local release entry is `node scripts/release-coach-desk.mjs --check` (also the default). It requires committed source with no untracked files, fetches `origin/main`, verifies exact source-tree parity, validates the existing ignored live configuration without printing it, and rebuilds current assets. It does not deploy.

After review, use explicit `--deploy` to run the pinned Wrangler command with existing credentials. A lock in Git's shared directory excludes cooperating releases from other worktrees. An existing lock is never automatically removed: establish whether its owner is still running before manual recovery. Verify both coach entry points after deployment. Keep email sending disabled.

This is a local guard, not centralized release enforcement. Direct Wrangler commands and separate repository clones can bypass its lock. Central CI with protected approval, credential isolation and release history remains future work. Run the automated tests and browser checks before release. No tested production backup/restore or rollback procedure is supplied here; establish one for durable coach state before changes that risk stored data, and rehearse recovery using isolated copies. Never copy production credentials or private records into release artifacts or logs.

Provider backup availability, retention and restoration are not verified by this script. Account recovery also needs an independently verified owner recovery procedure for the hosting provider, Google sign-in and the existing credential store. Keep those recovery records private and separate from this repository.

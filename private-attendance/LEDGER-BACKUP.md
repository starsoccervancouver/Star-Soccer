# Native Coach Desk ledger backup

The live mailbox coordinator captures the native operations ledger and the existing correspondence queue after prior writes finish. The archive contains registration, booking, attendance, payment, allocation, journal and draft-link evidence from that ledger. Staff login data, OAuth tokens, separate Coach Desk workspace tables and Gmail message bodies are outside this backup's scope.

The daily schedule is 4:45 a.m. Vancouver time, 11:45 UTC. The private Worker schedule calls the native mailbox coordinator. It encrypts each archive with a dedicated AES-256-GCM key, writes a new date-stamped object to private R2, then verifies the stored checksum and decrypts the archive to check the date. The conditional write protects an existing daily archive on retry. A failed run emits a fixed error and fails the invocation. The legacy Airtable schedule is paused.

## Production setup

- Use a dedicated, private Standard R2 bucket in the same account. Add a 90-day lifecycle for the backup prefix. Leave public access disabled.
- Store a random 32-byte base64url encryption key in the Worker secret NATIVE_LEDGER_BACKUP_KEY. Keep a separate recoverable copy in the owner's private secrets store. The archive is unusable without this key.
- Deploy through the normal review and release path after confirming the existing native writer. Set NATIVE_LEDGER_BACKUP to "true", bind the bucket as NATIVE_LEDGER_BACKUPS, and add the Cron Trigger "45 11 * * *". Verify that the live release retains the existing durable-object binding and native cutover state.
- Verify the first production execution in Worker logs and verify the encrypted object using the offline command below.

## One-time December 29, 2026 check

After an approved release, the live mailbox heartbeat arms a separate private Cloudflare alarm for 5:00 a.m. Vancouver time (12:00 UTC). Verify the alarm time in the owner's Coach Desk Gmail settings before retiring the local check. The alarm still runs if the daily capture never starts. No new public route or recurring trigger is required.

The alarm reads the dated R2 archive, checks its upload time and checksum, restores it into temporary SQLite memory and checks its capture time and ledger evidence. It also checks the previous object's size and checksum metadata. It cannot write to the live ledger. A successful check is silent. After three unsuccessful attempts two minutes apart, the worker requests a single fixed alert to the verified owner mailbox. It checks Sent before mailing and reconciles uncertain responses without resending. If delivery fails, check the owner settings and Worker logs for NATIVE_BACKUP_OWNER_ALERT_FAILED. An outage of Cloudflare itself can prevent this check from running.

The check expires on December 30 at 12:00 UTC. For an early rollback, restore the prior Worker version and retain the local check. Leave the daily backup trigger, encrypted objects and recovery key in place.

## Isolated restore check

Live-format backups now preserve journal insertion order for edits to the same record. Migration checkpoint ordering is unchanged. Older archives stored in key order cannot reliably reproduce the order of earlier edits. Check the latest edited contacts and booking details separately when verifying an older recovery.

Download one encrypted archive through authorized private storage access. Set NATIVE_LEDGER_BACKUP_KEY from the private secrets store and use:

    node scripts/verify-native-ledger-backup.mjs PATH_TO_PRIVATE_ARCHIVE

The script decrypts the archive in memory, restores the exact checkpoint and correspondence queue into a fresh in-memory SQLite database, checks the links, balances, counts, journal and queue against the captured evidence, and prints only aggregate counts. Exit code zero indicates a verified restore. The temporary database closes at completion. Restoring this archive into a live coordinator is a separate recovery procedure.

To pause future native backups, remove the new Cron Trigger or set NATIVE_LEDGER_BACKUP to "false". Existing objects remain subject to the bucket lifecycle. The Airtable schedule is independent.

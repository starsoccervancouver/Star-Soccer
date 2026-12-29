# Coach Desk draft delivery

The native ledger is authoritative for this release. Keep the current Gmail worker, Studio actions, review settings and backup schedules. No migration, historical replay or new writer is required.

## Before publishing

- Get release approval. Compare the deployed worker and main branch to the tested revision. Recheck any intervening changes and record the current 100% version for rollback.
- Run `pnpm test`, `node --test ops/workspace-studio-ledger/client.test.cjs` and the browser checks in `tests/daily-history-ui.cjs`, `tests/daily-payment-ui.cjs` and `tests/coach-workspace-ui.cjs`.
- Run the Coach Desk release check on the reviewed main tree. Verify the bundled workspace, native ledger and existing bindings before shifting traffic. Keep credentials and customer data out of release notes.
- The missing-date rule is restricted to evidence-backed native Interac records created since the owner decision. Set `RECEIPT_ISSUE_DATE_FROM` to the later UTC activation instant if needed to exclude intervening records. An empty string disables new issue-date eligibility. Do not change posting dates.

## First production checks after approval

1. Verify the release and wait for a fresh Gmail check. Check owner Settings for sender or sync errors. Confirm the configured sender has a saved signature. A successful scan alone cannot prove a draft was created.
2. On the next genuine registration, follow the exact source Gmail ID to its accepted booking and confirmation in Automation History. Verify a single standalone Gmail draft to the parent with its real draft ID. Check the saved sender signature, quoted fee, dates and graphic. Do not resend or redraft an existing confirmation.
3. For a new verified, fully allocated deposit, check the exact Interac reference, payment and allocations. Verify a single receipt draft. When the posting date is unknown, check “Receipt issued” against the Vancouver creation day and confirm that the bank date remains blank.
4. For a first inquiry, compare Studio Activity and Coach Desk for the exact message. Verify a human reply stays threaded and a form inquiry goes directly to the guardian. If an eligible check has no save, inspect owner review after ten minutes and the next worker check.
5. Check the same IDs after the next scheduled cycle. Confirm one draft per event and no sends. Treat ambiguous Gmail writes as unresolved until Drafts and Sent have been checked. Never replay a real parent case as a test.

## Rollback

If an incorrect recipient, duplicate or new ledger error appears, return traffic to the prior worker version and verify it. Preserve the native ledger, draft reservations, queued work and Gmail history. Reconcile affected keys against Gmail before any retry. Do not restore a stale backup or enable a second writer.

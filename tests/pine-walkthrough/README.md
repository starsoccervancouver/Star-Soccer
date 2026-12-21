# Pine Academy payment walkthrough

This branch contains a disposable integration test for an independent Coach Desk export. Production registrations, storage, accounts and deployment settings are outside the fixture.

The included Pine-Preview.mp4 uses simulated payment responses. Only email delivery to the local SMTP inbox and Coach Desk are demonstrated. Stripe remains unverified in this clip.

## Repeat the walkthrough

In the Actions tab, select the **Pine Academy Stripe sandbox and email** run for this branch and rerun its trial job. The workflow also starts for changes to its own file or tests/pine/ on this branch. It builds a fresh copy in the runner's temporary directory, applies tests/pine/install.mjs and starts the mobile Chromium preview. When the optional repository Actions secret PINE_STRIPE_TEST_KEY is present, the script accepts only a restricted sandbox key (rk_test_ prefix). Use a dedicated empty sandbox and grant just the PaymentIntents access for creation, confirmation and retrieval. Put the key only in the GitHub secret manager. Without a key, the Stripe CLI uses the branch owner's GitHub no-reply alias to prefill a temporary, unclaimed sandbox. If Stripe is unavailable, the script runs a separate browser session with a local payment simulation. In that case the video labels the simulation throughout, the artifact records the source in payment-source.txt and the workflow stays red. Check that file and the final status before interpreting a recording.

Open the Pine-Stripe artifact to review Pine-Stripe.mp4, scene timestamps, individual mobile screens and checks.tap. The content is synthetic. Never add a real family, personal email address, secret or live card to this test.

## What to verify

1. The parent registers a player for two dates. The server takes the price from the saved booking.
2. The Stripe test decline leaves the balance due and the local inbox empty. A successful Visa retry uses the same PaymentIntent. The server retrieves it and verifies its identity, test flag, status, currency, booking reference and full amount received.
3. The ledger records one receipt. A paid receipt without a delivery event remains queued. The preview retries queued confirmations every two seconds. The loopback SMTP receiver accepts only Pine test recipients and deduplicates by receipt ID.
4. The mobile preview renders the received email. The script restarts the coordinator and resubmits payment, then checks both rosters, one payment, one message and the staff status.

## Limits

This is a sandbox API exercise with preset test methods. A live release would need parent-facing card entry, independent payment reconciliation for interrupted checkouts, a policy for abandoned holds, a verified email service with bounce handling, and a migration for existing club databases. A displayed delivery status means the local test receiver accepted the message. The test workflow never deploys a site.

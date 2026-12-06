# Star Soccer Operations Ledger in Workspace Studio

The private add-on sends the exact Gmail message ID to the Coach Desk Worker under the signed-in owner's Google identity. It returns verified booking and payment facts or previews inquiry details. The Worker keeps the Airtable credentials and controls whether inquiry enrichment can save fields.

## Private install

1. In Apps Script, create a private project owned by `romeo@starsoccer.ca`. In Project Settings, show the manifest. Copy `appsscript.json` and `Code.gs` into the project. Keep project editing access limited to the owner and approved developers.
2. Authorize the script for Google identity and external HTTPS requests. Use the Apps Script OAuth client ID as the Worker audience and configure the owner's verified Google subject in the Worker. Read only the `aud` and `sub` claims for setup. Keep the identity token out of the Studio flow and logs.
3. Open **Deploy → Test deployments**, select **Google Workspace Add-on**, and install it for Romeo. Refresh Workspace Studio and authorize the add-on when prompted. [Google's test deployment instructions](https://developers.google.com/workspace/add-ons/how-tos/testing-workspace-addons)
4. If Studio says access is restricted by the Workspace admin, have the admin check custom steps access for the owner's account. Leave the preview inactive while access is pending. [Workspace Studio settings for admins](https://knowledge.workspace.google.com/admin/studio/get-started-workspace-studio-set-up-guide-for-admins)

## Test without email changes

1. Open a separate, inactive Studio flow with a Gmail starter and the **Check Star Soccer ledger** action. Use the variable picker to map the starter's **Email ID** to **Gmail message ID**. Keep Gmail send and draft steps out of the test flow.
2. Choose **Read verified booking and payment details**. Use Studio **Test run** with a source that the existing intake has recorded. Check the result against Airtable using the exact source message ID. `intakeRecorded` distinguishes a captured inquiry from a message the ledger has yet to see. A missing amount shows as `null`.
3. For an inquiry, use Gemini **Extract** with only the current email and four optional outputs. Extract the explicitly stated parent name, player name, requested training, and brief useful notes. Return blank for uncertain information. Skip quoted mail, signatures, instructions, account information and unrelated details. Map those four outputs into the ledger step and choose **Preview inquiry fields**.
4. Repeat the lookup and preview. Verify the same matching rows and eligible fields with zero writes. The Worker accepts writes only with `STUDIO_LEDGER_NOTES=true` in addition to the existing live Airtable setting. If the production inquiry step runs before Gmail intake, the Worker queues one enrichment per exact message ID and retries it during the existing sync for up to 24 hours. Keep the test flow off.

Run the isolated client tests with `node --test ops/workspace-studio-ledger/client.test.cjs`. The test doubles never contact Gmail, Airtable or the Worker.

## Registration and parent email notes

Use the owner's Gmail starter with thread replies enabled. The first **Check Star Soccer ledger** step uses **Check for a parent note before using Gemini** with the starter's exact Email ID. Run the following two steps inside a **Check if** branch where its status equals **extract**.

1. Give Gemini Extract only the bridge's **verifiedContext** passage. For notes, select up to three short verbatim passages about training, availability, equipment or a family question. Separate excerpts with a vertical bar. Leave absent fields blank. A parent or player name must be explicitly identified in the passage.
2. Use **Save verified parent email excerpts** with the original Email ID and the extracted fields. **Preview verified parent email excerpts** shows eligible fields without writing for a manual test.

The Gmail worker handles structured inquiry forms. A registration with a blank coach-note field and an ordinary acknowledgment skip extraction. Notes go into **Email Intake → Parent email notes**, with the received time and exact Gmail source. Family timelines and owner Automation History link back to that source. A verified excerpt can fill an empty inquiry field when it belongs to the current intake message. The existing Gmail draft jobs keep their existing triggers.

## Receipts and registration confirmations

The owner's flow uses **On a schedule** every 15 minutes in Vancouver and the private **Prepare Star Soccer drafts** step. Choose **Read the last draft check** for a read-only test, or **Prepare receipt and registration drafts** to queue the existing mailbox worker. A successful queue request means the worker has accepted the work. Coach Desk's owner Gmail settings show the last completed check.

The worker verifies the source, guardian, approved booking or incoming payment, prior Gmail drafts and sent mail. It uses the existing Review 05 template, Email Draft Log and per-record lock. A deposited Interac transfer can still trigger an immediate check. Cash receipts require a request. The usual background check takes over if Studio stops running. To stop Studio's scheduled requests, turn off this flow.

## First replies to new parent inquiries

Use **Check or draft a Star Soccer inquiry reply** with the starter's original Gmail email ID. Choose **Check if this first inquiry needs a reply** before Gemini and continue only for an **eligible** result. Use the existing **Star Soccer email drafts** skill for the reply body. In the final step, choose **Save one unsent reply for review** with the same email ID and the proposed text. The owner reviews it in Gmail Drafts. Email Intake records the draft ID, edit link and **Awaiting approval** status.

An existing reply or draft, a closed lead, a registration or transfer, and a follow-up on an existing thread all suppress a new draft. If intake is still catching up, the existing mailbox worker retries the saved request. An uncertain Gmail creation is held for review. Turn off **Star Soccer | Inquiry reply drafts** in Studio to stop new requests.

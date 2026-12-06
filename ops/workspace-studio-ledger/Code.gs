const LEDGER_BRIDGE_URL = 'https://attendance.starsoccer.ca/workspace/api/studio-ledger';
const INQUIRY_FIELDS = { parentName: 120, playerName: 120, requestedTraining: 120, notes: 400 };
const LEDGER_FIELD_NAMES = {
  'Parent name': 'parentName',
  'Player name': 'playerName',
  'Requested training': 'requestedTraining',
  'Next action': 'notes',
  'Parent email notes': 'notes'
};

function configureLedgerStep() {
  const operation = CardService.newSelectionInput()
    .setTitle('Ledger action')
    .setFieldName('operation')
    .setType(CardService.SelectionInputType.DROPDOWN)
    .addItem('Read verified booking and payment details', 'lookup', true)
    .addItem('Preview inquiry fields', 'preview', false)
    .addItem('Save inquiry fields to an existing record', 'enrich', false)
    .addItem('Check for a parent note before using Gemini', 'prepare-note', false)
    .addItem('Preview verified parent email excerpts', 'preview-note', false)
    .addItem('Save verified parent email excerpts', 'save-note', false);
  const fields = CardService.newCardSection().addWidget(operation);
  fields.addWidget(studioVariableInput('messageId', 'Gmail message ID'));
  fields.addWidget(studioVariableInput('parentName', 'Parent or guardian name'));
  fields.addWidget(studioVariableInput('playerName', 'Player name'));
  fields.addWidget(studioVariableInput('requestedTraining', 'Requested training'));
  fields.addWidget(studioVariableInput('notes', 'Relevant inquiry notes'));
  return CardService.newCardBuilder().addSection(fields).build();
}

function studioVariableInput(name, title) {
  return CardService.newTextInput()
    .setFieldName(name)
    .setTitle(title)
    .setHostAppDataSource(CardService.newHostAppDataSource()
      .setWorkflowDataSource(CardService.newWorkflowDataSource().setIncludeVariables(true)));
}

function configureDraftStep() {
  const mode = CardService.newSelectionInput().setTitle('Draft check').setFieldName('mode')
    .setType(CardService.SelectionInputType.DROPDOWN)
    .addItem('Read the last draft check', 'draft-status', true)
    .addItem('Prepare receipt and registration drafts', 'draft-queue', false);
  return CardService.newCardBuilder().addSection(CardService.newCardSection().addWidget(mode)).build();
}

function runDraftStep(event) {
  return runStudioStep(() => {
    const mode = studioString(event?.workflow?.actionInvocation?.inputs || {}, 'mode') || 'draft-status';
    if (!['draft-status', 'draft-queue'].includes(mode)) throw new LedgerStepError('Choose a supported draft check.');
    return { operation: mode };
  });
}

function configureInquiryReplyStep() {
  const mode = CardService.newSelectionInput().setTitle('Inquiry action').setFieldName('mode')
    .setType(CardService.SelectionInputType.DROPDOWN)
    .addItem('Check if this first inquiry needs a reply', 'reply-check', true)
    .addItem('Save one unsent reply for review', 'reply-draft', false);
  const section = CardService.newCardSection().addWidget(mode)
    .addWidget(studioVariableInput('messageId', 'Original Gmail email ID'))
    .addWidget(studioVariableInput('replyBody', 'Reply text from Gemini (save only)'));
  return CardService.newCardBuilder().addSection(section).build();
}

function buildInquiryReplyRequest(inputs) {
  const messageId = studioString(inputs, 'messageId');
  if (!/^[a-f0-9]{10,32}$/i.test(messageId))
    throw new LedgerStepError('Select the original Gmail email ID from the starter.');
  const operation = studioString(inputs, 'mode') || 'reply-check';
  if (operation === 'reply-check') return { operation, messageId };
  if (operation !== 'reply-draft') throw new LedgerStepError('Choose a supported inquiry action.');
  const replyBody = studioString(inputs, 'replyBody').trim();
  if (!replyBody || replyBody.length > 3000 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(replyBody))
    throw new LedgerStepError('Map the proposed reply body, up to 3,000 characters.');
  return { operation, messageId, replyBody };
}

function runInquiryReplyStep(event) {
  return runStudioStep(() => buildInquiryReplyRequest(event?.workflow?.actionInvocation?.inputs || {}));
}

function runLedgerStep(event) {
  return runStudioStep(() => buildLedgerRequest(event?.workflow?.actionInvocation?.inputs || {}));
}

function runStudioStep(buildRequest) {
  try {
    const result = requestLedgerBridge(buildRequest());
    const action = AddOnsResponseService.newReturnOutputVariablesAction()
      .setVariableDataMap({
        status: AddOnsResponseService.newVariableData().addStringValue(result.status),
        verifiedContext: AddOnsResponseService.newVariableData().addStringValue(result.status === 'extract' ? result.passage : JSON.stringify(result))
      });
    return renderLedgerAction(action);
  } catch (error) {
    const isBridgeError = error instanceof LedgerStepError;
    const text = isBridgeError ? error.message : 'Could not complete the Star Soccer ledger step.';
    const action = AddOnsResponseService.newReturnElementErrorAction()
      .setErrorLog(AddOnsResponseService.newWorkflowTextFormat().addTextFormatElement(
        AddOnsResponseService.newTextFormatElement().setText(text)))
      .setErrorActionability(isBridgeError && !error.retryable ?
        AddOnsResponseService.ErrorActionability.ACTIONABLE : AddOnsResponseService.ErrorActionability.NOT_ACTIONABLE)
      .setErrorRetryability(isBridgeError && error.retryable ?
        AddOnsResponseService.ErrorRetryability.RETRYABLE : AddOnsResponseService.ErrorRetryability.NOT_RETRYABLE);
    return renderLedgerAction(action);
  }
}

function renderLedgerAction(action) {
  return AddOnsResponseService.newRenderActionBuilder()
    .setHostAppAction(AddOnsResponseService.newHostAppAction().setWorkflowAction(action))
    .build();
}

class LedgerStepError extends Error {
  constructor(message, retryable = false) {
    super(message);
    this.retryable = retryable;
  }
}

function buildLedgerRequest(inputs) {
  const messageId = studioString(inputs, 'messageId');
  if (!/^[a-f0-9]{10,32}$/i.test(messageId)) {
    throw new LedgerStepError('Choose the exact Gmail message ID in the Studio variable picker.');
  }
  const operation = studioString(inputs, 'operation') || 'lookup';
  if (!['lookup', 'preview', 'enrich', 'prepare-note', 'save-note', 'preview-note'].includes(operation)) {
    throw new LedgerStepError('Choose a supported Star Soccer ledger action.');
  }
  if (operation === 'lookup' || operation === 'prepare-note') return { messageId, operation };

  const details = {};
  for (const [field, limit] of Object.entries(INQUIRY_FIELDS)) {
    const value = studioString(inputs, field).replace(/\s+/g, ' ');
    if (value.length > limit || /[\x00-\x1F\x7F]/.test(value)) {
      throw new LedgerStepError('One inquiry field is too long or contains unsupported text.');
    }
    if (value) details[field] = value;
  }
  return { messageId, operation, details };
}

function studioString(inputs, id) {
  const value = inputs[id]?.stringValues?.[0];
  return typeof value === 'string' ? value.trim() : '';
}

function requestLedgerBridge(payload) {
  const token = ScriptApp.getIdentityToken();
  if (!token) throw new LedgerStepError('Authorize the add-on with your Star Soccer Workspace account.');

  let response;
  try {
    response = UrlFetchApp.fetch(LEDGER_BRIDGE_URL, {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify(payload),
      headers: { Authorization: 'Bearer ' + token },
      followRedirects: false,
      muteHttpExceptions: true
    });
  } catch {
    throw new LedgerStepError('The Star Soccer ledger bridge could not be reached.', true);
  }

  const status = response.getResponseCode();
  if (status !== 200) throw ledgerHttpError(status);
  const content = response.getContentText();
  if (content.length > 24000) throw new LedgerStepError('The ledger result is too large for Studio.');

  let data;
  try {
    data = JSON.parse(content);
  } catch {
    throw new LedgerStepError('The Star Soccer ledger bridge did not return a valid result.');
  }
  if (payload.operation === 'draft-queue' || payload.operation === 'draft-status') {
    if (!['ready', 'queued', 'checked', 'unavailable'].includes(data?.status))
      throw new LedgerStepError('The draft check returned an unknown status.');
    const timestamp = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) ? value : null;
    return { status: data.status, requestedAt: timestamp(data.requestedAt), completedAt: timestamp(data.completedAt) };
  }
  if (payload.operation === 'reply-check' || payload.operation === 'reply-draft') {
    if (!['eligible', 'existing', 'handled', 'review', 'skip', 'queued', 'drafted'].includes(data?.status))
      throw new LedgerStepError('The inquiry draft check returned an unknown status.');
    return { status: data.status };
  }
  return projectLedgerResult(data);
}

function ledgerHttpError(status) {
  const messages = {
    400: 'The ledger rejected the message ID or inquiry fields.',
    401: 'The ledger could not verify this Google identity. Ask the owner to check the private connection.',
    403: 'This account or ledger action is not authorized.',
    404: 'The Star Soccer ledger bridge is not available on this deployment.',
    409: 'This inquiry needs owner review before any details can be saved.',
    422: 'The inquiry fields could not be verified against the source email.',
    429: 'The Star Soccer ledger is busy. Retry this step.'
  };
  return new LedgerStepError(messages[status] || 'The Star Soccer ledger returned HTTP ' + status + '.',
    status === 429 || status >= 500);
}

function projectLedgerResult(data) {
  if (data?.status === 'extract') {
    if (typeof data.passage !== 'string' || !data.passage.trim() || data.passage.length > 900)
      throw new LedgerStepError('The ledger returned an invalid parent passage.');
    return { status: 'extract', passage: data.passage };
  }
  const allowedStatuses = ['matched', 'pending', 'ambiguous', 'preview', 'saved', 'unchanged', 'skip'];
  if (!allowedStatuses.includes(data?.status)) {
    throw new LedgerStepError('The Star Soccer ledger returned an unknown status.');
  }
  const bookings = ledgerRows(data.bookings).map(row => ({
    reference: ledgerText(row.reference),
    status: ledgerText(row.status),
    type: ledgerText(row.type),
    date: ledgerText(row.date),
    chargeCAD: ledgerNumber(row.chargeCAD),
    paidCAD: ledgerNumber(row.paidCAD),
    balanceCAD: ledgerNumber(row.balanceCAD),
    session: row.session ? {
      name: ledgerText(row.session.name),
      date: ledgerText(row.session.date),
      time: ledgerText(row.session.time),
      venue: ledgerText(row.session.venue)
    } : null
  }));
  const payments = ledgerRows(data.payments).map(row => ({
    date: ledgerText(row.date),
    amountCAD: ledgerNumber(row.amountCAD),
    method: ledgerText(row.method),
    allocations: ledgerRows(row.allocations).map(allocation => ({
      bookingReference: ledgerText(allocation.bookingReference),
      amountCAD: ledgerNumber(allocation.amountCAD)
    }))
  }));
  const fields = Array.isArray(data.fields) ? data.fields.flatMap(field => {
    if (Object.prototype.hasOwnProperty.call(LEDGER_FIELD_NAMES, field)) return [LEDGER_FIELD_NAMES[field]];
    return Object.prototype.hasOwnProperty.call(INQUIRY_FIELDS, field) ? [field] : [];
  }) : [];
  const result = { status: data.status, intakeRecorded: data.intakeRecorded === true,
    bookingCount: bookings.length, paymentCount: payments.length,
    bookings, payments, fields: [...new Set(fields)] };
  if (JSON.stringify(result).length > 12000) throw new LedgerStepError('The ledger result is too large for Studio.');
  return result;
}

function ledgerRows(value) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > 30 || value.some(row => !row || typeof row !== 'object')) {
    throw new LedgerStepError('The Star Soccer ledger returned an invalid result.');
  }
  return value;
}

function ledgerText(value) {
  return typeof value === 'string' ? value.slice(0, 180) : null;
}

function ledgerNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

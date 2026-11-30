/* Publish only confirmed slots in selectivo.html. All display times are local to Vancouver. */
(() => {
  'use strict';
  const form = document.querySelector('#selectivo-interest');
  const select = form.elements.namedItem('Requested tryout');
  const schedule = JSON.parse(document.getElementById('selectivo-schedule').textContent);
  const day = new Intl.DateTimeFormat('en-CA', {timeZone: 'America/Vancouver', weekday: 'short', month: 'long', day: 'numeric'});
  const time = new Intl.DateTimeFormat('en-CA', {timeZone: 'America/Vancouver', hour: 'numeric', minute: '2-digit'});
  const note = document.getElementById('sel-schedule-note');
  const submit = form.querySelector('[type="submit"]');
  const list = document.getElementById('sel-schedule');
  const label = document.getElementById('sel-session-label');
  const title = document.getElementById('interest-title');
  const fee = document.getElementById('sel-fee').textContent;
  const sessions = document.getElementById('sel-sessions').textContent;
  document.getElementById('sel-cost-note').textContent = fee + ' for all ' + sessions + ' sessions.';

  const birthYear = form.elements.namedItem('Player birth year');
  function validateBirthYear() {
    const year = Number(birthYear.value);
    birthYear.setCustomValidity(birthYear.value.length === 4 && (year < 1000 || year > new Date().getFullYear())
      ? 'Enter a four-digit birth year in the past or current year.' : '');
  }
  form.addEventListener('change', validateBirthYear);

  const initialNote = note.textContent;
  function render() {
    const previous = select.value;
    select.length = 1;
    list.replaceChildren();
    for (const slot of schedule) {
      const start = new Date(slot.start);
      const end = new Date(slot.end);
      if (!(start > Date.now() && end > start) || !slot.venue || !['open','closed'].includes(slot.requests)) continue;
      const description = day.format(start) + ' · ' + time.format(start) + '–' + time.format(end) + ' · ' + slot.venue;
      const item = document.createElement('li');
      item.textContent = description + (slot.requests === 'closed' ? ' · Requests closed' : '');
      list.append(item);
      if (slot.requests === 'open') select.add(new Option(description, description));
    }
    list.hidden = !list.children.length;
    const open = select.length > 1;
    select.disabled = !open;
    select.required = open;
    label.hidden = !open;
    select.value = previous;
    if (select.selectedIndex < 0) select.selectedIndex = 0;
    form.elements.namedItem('Requested option').value = open ? 'Selectivo U13 Portugal • tryout request' : 'Selectivo U13 Portugal • December tryout interest';
    title.textContent = open ? 'Request a December tryout' : 'Join the December interest list';
    note.textContent = open ? 'Choose a free session below. Times are local to Vancouver. The coaching team will check availability and confirm attendance separately.'
      : schedule.length ? 'Session requests are currently closed. Join the interest list for updates.' : initialNote;
    if (schedule.length) document.getElementById('sel-date-status').textContent = open
      ? 'December tryout times are available below.' : 'Join the interest list for further tryout updates.';
    const action = open ? 'Request a free tryout' : 'Join the tryout interest list';
    document.querySelectorAll('[data-tryout-cta]').forEach(link => { link.textContent = action; });
    submit.textContent = action;
    form.dataset.acknowledgement = open ? 'Thank you. Your tryout request was submitted. The team will review availability and contact you before a place is confirmed.'
      : schedule.length ? 'Thank you. Your Selectivo interest was submitted. We’ll be in touch about any further tryout opportunities.'
      : 'Thank you for your interest in Selectivo U13 Portugal. Your interest was submitted. We’ll share dates, locations and next steps for the free December tryouts. Team selection and travel arrangements come later.';
  }
  render();
  // Recheck a session left open in a tab before passing it to the shared enquiry handler.
  form.addEventListener('submit', event => {
    if (submit.disabled) return;
    validateBirthYear();
    if (!birthYear.reportValidity()) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (!schedule.length) return;
    const previous = select.value;
    render();
    if (previous && !select.value) {
      event.preventDefault();
      event.stopImmediatePropagation();
      note.textContent = 'That tryout has closed. Please review the current options before submitting.';
      note.tabIndex = -1;
      note.focus();
    }
  }, true);
})();

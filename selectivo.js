/* Publish only confirmed slots in selectivo.html. All display times are local to Vancouver. */
(() => {
  'use strict';
  const form = document.querySelector('#selectivo-interest');
  const header = document.querySelector('.site-header');
  function updateShortcutOffset() {
    document.documentElement.style.setProperty('--selectivo-header-height', header.getBoundingClientRect().height + 'px');
  }
  updateShortcutOffset();
  new ResizeObserver(updateShortcutOffset).observe(header);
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

  function render() {
    const previous = select.value;
    select.length = 1;
    list.replaceChildren();
    for (const slot of schedule) {
      const start = new Date(slot.start);
      const end = slot.end ? new Date(slot.end) : null;
      if (!(start > Date.now() && (!end || end > start)) || !slot.venue || !['open','closed'].includes(slot.requests)) continue;
      const description = slot.label || day.format(start) + ' · ' + time.format(start) + (end ? '–' + time.format(end) : '') + ' · ' + slot.venue;
      const item = document.createElement('li');
      item.textContent = description + (slot.requests === 'closed' ? ' · Registration closed' : '');
      list.append(item);
      if (slot.requests === 'open') select.add(new Option(description, description));
    }
    const openSessions = Array.from(select.options).slice(1);
    if (openSessions.length === 2) {
      const dates = openSessions.map(option => option.value).join(' and ');
      select.add(new Option('Both sessions', dates));
    }
    list.hidden = !list.children.length;
    const open = select.length > 1;
    select.disabled = !open;
    select.required = open;
    label.hidden = !open;
    select.value = previous;
    if (select.selectedIndex < 0) select.selectedIndex = 0;
    form.hidden = !open;
    title.textContent = open ? 'Register for a tryout' : 'Tryout registration is closed';
    if (!open) {
      note.textContent = 'There are no open tryout dates.';
      document.getElementById('sel-date-status').textContent = 'Registration closed.';
    }
    document.querySelectorAll('[data-tryout-cta]').forEach(link => {
      link.hash = open ? 'selectivo-interest' : 'interest';
      link.textContent = open ? 'Register for a tryout' : 'View tryout schedule';
    });
    form.dataset.acknowledgement = 'Your tryout registration was submitted. The coaching team will email you to confirm attendance.';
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
    render();
    if (!select.value) {
      event.preventDefault();
      event.stopImmediatePropagation();
      note.textContent = 'That tryout has closed. Please review the current options before submitting.';
      note.tabIndex = -1;
      note.focus();
    }
  }, true);
})();

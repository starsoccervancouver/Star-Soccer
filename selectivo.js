/* Add confirmed tryouts to selectivo.html. Display dates and times in Vancouver. */
(() => {
  'use strict';
  const form = document.getElementById('selectivo-interest');
  const header = document.querySelector('.site-header');
  const updateHeaderHeight = () => {
    document.documentElement.style.setProperty('--selectivo-header-height', header.getBoundingClientRect().height + 'px');
  };
  updateHeaderHeight();
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(updateHeaderHeight).observe(header);
  } else {
    window.addEventListener('resize', updateHeaderHeight);
  }

  let schedule;
  try {
    schedule = JSON.parse(document.getElementById('selectivo-schedule').textContent);
  } catch {
    return;
  }
  if (!Array.isArray(schedule)) return;

  const zonedTime = /(?:Z|[+-][0-9]{2}:[0-9]{2})$/;
  const slots = schedule.filter(slot =>
    slot && slot.venue && ['open', 'closed'].includes(slot.requests) &&
    zonedTime.test(slot.start) && Number.isFinite(Date.parse(slot.start)) &&
    (!slot.end || zonedTime.test(slot.end) && Date.parse(slot.end) > Date.parse(slot.start))
  ).sort((first, second) => Date.parse(first.start) - Date.parse(second.start));
  if (schedule.length && !slots.length) return;

  const dateFormat = {weekday: 'long', month: 'long', day: 'numeric'};
  const timeFormat = {hour: 'numeric', minute: '2-digit'};

  function formatVancouver(stamp, options) {
    // An explicit offset records the intended Vancouver wall time, even on
    // devices with timezone data predating B.C.'s March 2026 change to UTC−7.
    const utcInstant = stamp.endsWith('Z');
    const timeZone = utcInstant ? 'America/Vancouver' : 'UTC';
    const displayTime = Date.parse(utcInstant ? stamp : stamp.replace(zonedTime, 'Z'));
    return new Intl.DateTimeFormat('en-CA', {...options, timeZone}).format(displayTime);
  }

  for (const slot of slots) {
    slot.startAt = Date.parse(slot.start);
    slot.when = formatVancouver(slot.start, dateFormat) + ' · ' + formatVancouver(slot.start, timeFormat);
    if (slot.end) slot.when += '–' + formatVancouver(slot.end, timeFormat);
    slot.description = slot.when + ' · ' + slot.venue;
  }

  const select = form.elements.namedItem('Requested tryout');
  const placeholder = select.options[0];
  const birthYear = form.elements.namedItem('Player birth year');
  const submit = form.querySelector('[type="submit"]');
  const feedback = form.querySelector('[data-feedback]');
  const note = document.getElementById('sel-schedule-note');
  const list = document.getElementById('sel-schedule');
  const title = document.getElementById('interest-title');
  const summary = document.getElementById('sel-date-status');
  const fallback = document.getElementById('sel-email-fallback');
  const ctas = document.querySelectorAll('[data-tryout-cta]');
  const fee = document.getElementById('sel-fee').textContent;
  const sessions = document.getElementById('sel-sessions').textContent;
  document.getElementById('sel-cost-note').textContent = fee + ' for all ' + sessions + ' sessions.';

  const vancouverYear = new Intl.DateTimeFormat('en-CA', {timeZone: 'America/Vancouver', year: 'numeric'});
  function validateBirthYear() {
    const year = Number(birthYear.value);
    birthYear.setCustomValidity(/^[0-9]{4}$/.test(birthYear.value) && (year < 1000 || year > Number(vancouverYear.format(Date.now())))
      ? 'Enter a four-digit birth year in the past or current year.' : '');
  }
  birthYear.addEventListener('input', validateBirthYear);
  form.dataset.acknowledgement = 'Your tryout registration was submitted. The coaching team will email you to confirm attendance.';

  function updateOptions(openSlots) {
    const selected = select.value;
    const dates = openSlots.map(slot => slot.description);
    const options = dates.map(date => new Option(date, date));
    if (dates.length === 2) options.push(new Option('Both sessions', dates.join(' and ')));
    select.replaceChildren(placeholder, ...options);
    select.value = selected;
    if (select.selectedIndex < 0) select.selectedIndex = 0;
  }

  function scheduleItem(slot) {
    const item = document.createElement('li');
    const date = document.createElement('time');
    date.dateTime = slot.start;
    date.textContent = slot.when;
    item.append(date, ' · ');
    if (slot.venueLink) {
      const link = document.createElement('a');
      link.href = slot.venueLink;
      link.textContent = slot.venue;
      item.append(link);
    } else {
      item.append(slot.venue);
    }
    if (slot.requests === 'closed') item.append(' · Registration closed');
    return item;
  }

  let ready;
  let timer;
  let shownCount = -1;
  let optionCount = -1;

  function refreshSchedule() {
    clearTimeout(timer);
    const now = Date.now();
    const upcoming = slots.filter(slot => slot.startAt > now);
    const openSlots = upcoming.filter(slot => slot.requests === 'open');
    const canRegister = ready && openSlots.length > 0;

    // Keep the submitted values intact while the shared handler owns the form.
    if (!submit.disabled && optionCount !== openSlots.length) {
      updateOptions(openSlots);
      optionCount = openSlots.length;
    }
    if (shownCount !== upcoming.length) {
      shownCount = upcoming.length;
      list.replaceChildren(...upcoming.map(scheduleItem));
      list.hidden = !upcoming.length;
      title.textContent = canRegister ? 'Register for a tryout' : openSlots.length ? 'Tryout schedule' : 'Tryout registration is closed';
      summary.textContent = openSlots.length ? openSlots.map(slot => slot.description).join('. ') : 'Registration closed.';
      note.textContent = canRegister
        ? openSlots.length === 2 ? 'Register once for either date or both sessions. Times are local to Vancouver.' : 'Choose an available session below. Times are local to Vancouver.'
        : openSlots.length ? 'Online registration is unavailable. Times are local to Vancouver.' : 'There are no open tryout dates.';
      fallback.hidden = !openSlots.length || ready;
      const focusWasInForm = form.contains(document.activeElement);
      form.hidden = !canRegister && feedback.hidden;
      submit.hidden = !canRegister;
      if (form.hidden && focusWasInForm) note.focus();
      for (const link of ctas) {
        link.hash = canRegister ? 'selectivo-interest' : 'interest';
        link.textContent = canRegister ? 'Register for a tryout' : 'View tryout schedule';
      }
    }
    if (upcoming.length) timer = setTimeout(refreshSchedule, Math.min(upcoming[0].startAt - now, 2147483647));
  }

  document.addEventListener('DOMContentLoaded', () => {
    ready = !submit.disabled && typeof window.StarFormService?.submit === 'function';
    refreshSchedule();
    window.addEventListener('pageshow', refreshSchedule);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) refreshSchedule();
    });
  }, {once: true});

  // A backgrounded tab can reach a cutoff before the scheduled refresh runs.
  form.addEventListener('submit', event => {
    if (!ready || submit.disabled) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    validateBirthYear();
    if (!birthYear.reportValidity()) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    refreshSchedule();
    if (!select.value) {
      event.preventDefault();
      event.stopImmediatePropagation();
      note.textContent = 'The selected session is no longer available. Review the current tryout schedule.';
      note.focus();
    }
  }, true);
})();

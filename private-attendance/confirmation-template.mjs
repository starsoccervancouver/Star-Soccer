// Pure text for an accepted package. This module has no mailbox access.
import {validateClubConfig} from './club-config.mjs';

const invalid = () => { throw Error('INVALID_CONFIRMATION_DETAILS'); };
const line = (value, limit) => typeof value === 'string' && value.trim() && value.length <= limit &&
  !/[\p{C}\u2028\u2029<>]/u.test(value);
const calendar = new Intl.DateTimeFormat('en-CA', {
  timeZone:'UTC', weekday:'long', month:'long', day:'numeric', year:'numeric'
});

function dateLine(day, index, dates) {
  if (typeof day !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(day) || (index && day <= dates[index-1])) invalid();
  // The published strings are venue calendar days. Formatting as a timestamp
  // in the recipient's or server's zone could shift a day across midnight.
  const value = new Date(day+'T12:00:00Z');
  if (!Number.isFinite(value.valueOf()) || value.toISOString().slice(0,10) !== day) invalid();
  return '• '+calendar.format(value);
}

function timeLabel(value) {
  if (typeof value !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) invalid();
  const hour = Number(value.slice(0,2));
  return (hour % 12 || 12) + value.slice(2) + (hour < 12 ? ' am' : ' pm');
}

export function confirmationTemplate({club, guardian, player, terms, priceCents, paidCents=0}) {
  const {name, siteUrl} = validateClubConfig(club);
  const {title, venue, dates, startTime, endTime, timeZone} = terms || {};
  if (!line(name,70) || !line(guardian,120) || !line(player,120) || !line(title,100) || !line(venue,160) ||
      !line(timeZone,60) || !/^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/.test(timeZone) ||
      !Array.isArray(dates) || !dates.length || dates.length > 60 ||
      !Number.isSafeInteger(priceCents) || priceCents < 0 || priceCents > 100000000 ||
      priceCents !== terms.priceCents) invalid();
  try { new Intl.DateTimeFormat('en-CA',{timeZone}); } catch { invalid(); }
  const hours = timeLabel(startTime)+' – '+timeLabel(endTime)+' ('+timeZone+')';
  if (startTime >= endTime) invalid();

  // Only first composition reads verified allocations. A later payment or
  // void leaves the saved draft intact and cannot enqueue another one.
  if (!Number.isSafeInteger(paidCents) || paidCents<0 || paidCents>priceCents) invalid();
  const paymentStatus = priceCents === 0 ? 'No payment required' : paidCents===0 ? 'No payment recorded'
    : paidCents===priceCents ? 'Paid in full'
    : 'C$'+(paidCents/100).toFixed(2)+' paid · C$'+((priceCents-paidCents)/100).toFixed(2)+' remaining';
  const subject = name+' · '+title+' registration confirmed';
  const text = [
    'Hi '+guardian+',', '',
    player+'’s place at '+title+' is confirmed.', '',
    venue, hours, ...dates.map(dateLine), '',
    'Full camp price · C$'+(priceCents/100).toFixed(2),
    paymentStatus+'.', '',
    'See you on the field,', name, siteUrl
  ].join('\n');
  return {subject, text, paymentStatus};
}

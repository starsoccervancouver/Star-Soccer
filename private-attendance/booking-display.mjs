const money = value => Number.isFinite(value) ? value : null;
export const bookingTermsFields = ['Linked registration kinds','First session source ID','Fixed-price package'];
const bookedKinds = new Set(['SS-CAMP-V2','SS-CAMP-DROPIN-V1','SS-CAMP-DROPIN-V2','SS-DAY-CAMP-V1','SS-PASS-V1','Camp — confirmed email registration']);
export function billingTerms(b) {
  const kinds = Array.isArray(b['Linked registration kinds']) ? b['Linked registration kinds'] : [];
  const ids = Array.isArray(b['First session source ID']) ? b['First session source ID'] : [];
  const first = ids.length === 1 ? ids[0] : '';
  if (b['Fixed-price package'] === true || b['Billing basis'] === 'Pass or package' ||
      ['Camp package','Four consecutive sessions'].includes(b['Booking type']) ||
      kinds.some(kind => bookedKinds.has(kind)) ||
      /^(?:SS-\d{8}-[A-Z0-9-]+-PROD|winter-(?:christmas|boxing)-(?:am|pm):\d{4}-\d{2}-\d{2})$/.test(first)) return 'booked';
  if (b['Billing basis'] === 'Attendance' && b['Booking type'] === 'Drop-in' &&
      (kinds.includes('SS-WEEKLY-V2') || /^SS-\d{8}-(?:MO|TU(?:-WOMEN)?|WE|TH|FR|SA|SU)$/.test(first))) return 'attendance';
  return 'unconfirmed';
}
export function bookingAmounts(b, today) {
  const applied = money(b['Verified applied CAD']);
  const balance = money(b['Balance CAD']);
  const amounts = {applied, balance};
  const dates = String(b['Covered dates'] || b['Start date'] || '').match(/\b\d{4}-\d{2}-\d{2}\b/g) || [];
  if (b['Booking status'] !== 'Accepted' || !dates.some(date => date >= today)) return amounts;

  const fee = b['Charge review'] === 'Agreed' ? money(b['Charge CAD']) : null;
  const dueToday = money(b['Due now CAD']);
  const difference = fee !== null && fee >= 0 && applied !== null && applied >= 0
    ? (Math.round(fee * 100) - Math.round(applied * 100)) / 100 : null;
  const remaining = difference === null ? null : Math.max(0, difference);
  const credit = difference === null ? null : Math.max(0, -difference);
  const status = difference !== null && applied > 0 ? (remaining > 0 ? 'Partially prepaid' : 'Prepaid') : null;
  if (balance !== null && balance < 0 && applied > 0 && difference !== null && b['Billing basis'] === 'Attendance') {
    amounts.balance = Math.min(0, Math.max(balance, difference));
  }
  const terms = billingTerms(b);
  if (terms === 'booked') return {...amounts, upcoming: {status, fee, remaining, dueToday, credit}};
  // The agreed rate can cap an optional prepayment before a visit earns a charge.
  return {...amounts, upcoming: {status, fee, dueToday, credit, terms, advanceAvailable:remaining}};
}

const money = value => Number.isFinite(value) ? value : null;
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
  return {...amounts, upcoming: {status, fee, remaining, dueToday, credit}};
}

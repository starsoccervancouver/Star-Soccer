const cents=value=>Number.isFinite(value)&&value>=0?Math.round(value*100):null;

// A credit belongs to a single identified child in the same household.
// Every allocation must be accounted for before the remaining balance is shown.
export function paymentCredit(payment, allocations, familyId, playerId, paymentId) {
 if(payment.Verification!=='Verified'||payment.Direction!=='Incoming'||
    !['E-transfer','Cash'].includes(payment.Method)||
    payment.Family?.length!==1||payment.Family[0]!==familyId||
    payment['Credit owner']?.length!==1||payment['Credit owner'][0]!==playerId)return null;
 const amount=cents(payment['Amount CAD']),gift=cents(payment['Thank-you gift CAD']??0);
 const training=payment['Training portion CAD']==null?amount-gift:cents(payment['Training portion CAD']);
 if(amount===null||gift===null||training===null||training<0||training+gift>amount)return null;
 const ids=payment['Payment Allocations']||[];
 if(new Set(ids).size!==ids.length||allocations.length!==ids.length)return null;
 let used=0;
 for(const allocation of allocations){
  const f=allocation.fields,applied=cents(f['Applied CAD']);
  if(paymentId&&(f.Payment?.length!==1||f.Payment[0]!==paymentId)||!ids.includes(allocation.id)||f['Review status']!=='Verified allocation'||applied===null)return null;
  used+=applied;
 }
 if(used>training)return null;
 return (training-used)/100;
}

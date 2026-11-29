const returnNote=receiptId=>'Coach Desk returned this allocation to receipt '+receiptId+' for later assignment.';

export function retireAllocation(line,receiptId,notes){
 return {Payment:[],Booking:[],'Review status':'Rejected','Payment reference':line.paymentRef,'Booking reference':line.bookingRef,
  Notes:[notes,returnNote(receiptId)].filter(Boolean).join('\n')};
}

export function wasReturnedToReceipt(fields,receiptId){
 return fields?.['Review status']==='Rejected'&&!fields.Payment?.length&&!fields.Booking?.length&&
  String(fields.Notes||'').split(/\r?\n/).includes(returnNote(receiptId));
}

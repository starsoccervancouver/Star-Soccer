const rec=n=>'rec'+String(n).padStart(14,'0'),day='2026-12-22';
const field=(name,to)=>({id:'f'+name,name,type:to?'multipleRecordLinks':'singleLineText',...(to?{config:{linkedTableId:to}}:{})});
function table(name,fields,rows){
 return {id:name,name,primaryFieldId:'fName',fields:[field('Name'),...fields],expected:rows.length,records:rows.map(([n,values])=>({
  id:rec(n),createdTime:day,cellValuesByFieldId:Object.fromEntries(Object.entries({Name:name+' '+n,...values}).map(([k,v])=>['f'+k,v]))
 }))};
}
function fixture(base){
 return {base,checked:day,tables:[
  table('Families',[field('Guardian name'),field('Email'),field('Phone')],[[1,{'Guardian name':base+' Côté'}],[2,{}]]),
  table('Players',[field('Player'),field('Family','Families')],[[3,{Player:base+' Robin',Family:[rec(1)]}]]),
  table('Bookings',[field('Family','Families'),field('Player','Players'),field('Booking reference')],[[4,{Family:[rec(1)],Player:[rec(3)],'Booking reference':'BOOK-Q7'}]]),
  table('Payments',[field('Family','Families'),field('Verification'),field('Payment date'),field('Evidence reference'),field('Payment reference')],
   [[5,{Family:[rec(1)],Verification:'Verified','Payment date':day,'Payment reference':'PAY-Q7','Evidence reference':'fictional private text'}],
    [6,{Family:[rec(2)],Verification:'Review'}],[7,{}]]),
  table('Payment Allocations',[field('Booking','Bookings'),field('Payment','Payments')],[[8,{Payment:[rec(7)],Booking:[rec(4)]}]])
 ]};
}
module.exports={fixture,rec,day};

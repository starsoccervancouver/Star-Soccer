import {buildSessionBooks} from './session-books.mjs';
import {CoachError} from './coach-store.mjs';

const date=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&
 Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value;
const one=ids=>ids?.length===1?ids[0]:null;
const index=rows=>new Map(rows.map(row=>[row.id,row.fields]));
const cents=n=>Number.isFinite(n)?Math.round(n*100):null;
const cad=n=>n==null?'':n/100;
const money=n=>Number.isFinite(n)?Number(n.toFixed(2)):'';
const csvCell=value=>{
 if(typeof value==='number')return value.toFixed(2);
 const text=String(value??'');
 const safe=/^[\t\r\n]|^[\s\uFEFF]*[=+@-]/.test(text)?"'"+text:text;
 return '"'+safe.replaceAll('"','""')+'"';
};

export function booksCsvRange(input){
 const {startDate,endDate}=input||{};
 if(!date(startDate)||!date(endDate)||startDate>endDate)throw new CoachError('INVALID_DATE_RANGE',400);
 return {startDate,endDate};
}

export function buildBooksCsv(tables,today,input){
 const {startDate,endDate}=booksCsvRange(input);
 const includes=day=>date(day)&&day>=startDate&&day<=endDate;
 const players=index(tables.players),families=index(tables.families),bookings=index(tables.bookings);
 const report=buildSessionBooks(tables,today);
 const accountedReceipts=new Map(report.receipts.map(row=>[row.id,row]));
 const allocations=new Map();
 for(const row of tables.allocations){
  const payment=one(row.fields.Payment);
  if(!payment||row.fields['Review status']!=='Verified allocation'||!cents(row.fields['Applied CAD']))continue;
  if(!allocations.has(payment))allocations.set(payment,[]);
  allocations.get(payment).push(row);
 }
 const dueByBooking=new Map();
 for(const row of report.rows){
  if(!row.bookingId)continue;
  const previous=dueByBooking.get(row.bookingId);
  if(!previous||row.scope==='booking'&&previous.scope!=='booking')dueByBooking.set(row.bookingId,row);
 }
 const columns=[
  ['type','Type'],['day','Date'],['asOf','Balances as of'],['id','Record ID'],['booking','Booking ID'],
  ['receipt','Receipt ID'],['family','Family'],['player','Player'],['creditOwner','Credit owner'],
  ['kind','Booking type'],['status','Status'],['method','Method'],['direction','Direction'],
  ['agreed','Agreed booking fee CAD'],['charge','Effective charge CAD'],['paid','Booking verified applied CAD'],
  ['due','Booking due now CAD'],['upcoming','Booking upcoming balance CAD'],['gross','Verified gross CAD'],
  ['training','Training portion CAD'],['gift','Gift CAD'],['allocation','Allocation CAD'],
  ['credit','Player credit CAD'],['unallocated','Unallocated CAD']
 ];
 const rows=[];
 for(const {id,fields:b} of tables.bookings){
  if(!includes(b['Start date']))continue;
  const book=dueByBooking.get(id);
  rows.push({type:'Booking',day:b['Start date'],id,booking:id,kind:b['Booking type'],status:b['Booking status'],
   family:families.get(one(b.Family))?.Family,player:players.get(one(b.Player))?.Player,
   agreed:b['Charge review']==='Agreed'?money(b['Charge CAD']):'',
   charge:money(b['Attendance-adjusted charge CAD']),paid:money(b['Verified applied CAD']),
   due:money(book?.amountDue),upcoming:money(book?.amountUpcoming)});
 }
 for(const {id,fields:p} of tables.payments){
  const day=p['Payment date'],gross=cents(p['Verified signed CAD']),received=cents(p['Amount CAD']);
  const incoming=p.Direction==='Incoming';
  if(!includes(day)||p.Verification!=='Verified'||!p['Evidence reference']||!p['Verified by']||
   !['Incoming','Refund'].includes(p.Direction)||!(received>0)||gross!==(incoming?received:-received))continue;
  const receipt=accountedReceipts.get(id),gift=cents(p['Thank-you gift CAD']??0);
  const training=p['Training portion CAD']==null&&gift!=null?received-gift:cents(p['Training portion CAD']);
  const splitValid=training!=null&&gift!=null&&training>=0&&gift>=0&&training+gift<=received;
  const lines=allocations.get(id)||[];
  const applied=lines.reduce((sum,row)=>sum+cents(row.fields['Applied CAD']),0);
  const remaining=splitValid&&incoming&&applied>=0&&applied<=training?training-applied:null;
  const creditOwner=receipt?.creditPlayerId?(players.get(receipt.creditPlayerId)?.Player||receipt.creditPlayerId):null;
  const credit=creditOwner&&remaining>0&&cents(receipt.unapplied)===remaining?remaining:0;
  const common={day,receipt:id,method:p.Method,direction:p.Direction,
   family:families.get(one(p.Family))?.Family,player:players.get(receipt?.playerId)?.Player};
  rows.push({...common,type:'Verified receipt',id,status:incoming&&(!receipt||remaining==null)?'Review':'Verified',
   gross:cad(gross),training:splitValid?cad(incoming?training:-training):'',gift:splitValid?cad(incoming?gift:-gift):''});
  for(const line of lines){
   const booking=one(line.fields.Booking);
   rows.push({...common,type:'Allocation',id:line.id,booking,status:'Verified allocation',
    player:players.get(one(bookings.get(booking)?.Player))?.Player,allocation:money(line.fields['Applied CAD'])});
  }
  if(credit)rows.push({...common,type:'Player credit',id,creditOwner,credit:cad(credit)});
  if(remaining>0&&!credit)rows.push({...common,type:'Unallocated',id,unallocated:cad(remaining),status:'Review'});
 }
 const header=columns.map(([,label])=>csvCell(label)).join(',');
 rows.sort((a,b)=>a.day.localeCompare(b.day)||a.type.localeCompare(b.type)||a.id.localeCompare(b.id));
 return '\uFEFF'+[header,...rows.map(row=>columns.map(([key])=>csvCell(key==='asOf'?today:row[key])).join(','))].join('\r\n')+'\r\n';
}

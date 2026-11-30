const {test}=require('node:test');
const assert=require('node:assert/strict');
test('owner check reports the persisted ID, including when a different event matches the schedule',async()=>{
 const {readSessionCalendarLinks}=await import('../private-attendance/session-calendar.mjs');
 const sessions=[{id:'wed',fields:{Date:'2026-12-02',Time:'4:00 pm – 5:15 pm',Venue:'Kitsilano Turf'}}];
 const read=async(id,calendar)=>readSessionCalendarLinks({sessions,storage:{list:async({prefix})=>new Map([[prefix+'wed',{eventId:id}]])},calendar,from:Date.parse('2026-11-29'),until:Date.parse('2026-12-07')});
 const event={id:'original',summary:'Star Soccer | Wednesday training',location:'Kitsilano Turf',start:{dateTime:'2026-12-02T23:00:00Z'},end:{dateTime:'2026-12-03T00:15:00Z'}};
 const [row]=await read('original',[event]);assert.equal(row.eventId,'original');assert.match(row.status,/Exact event ID/);
 assert.match((await read('different',[event]))[0].status,/Saved ID missing/);
 assert.match((await read(null,[event]))[0].status,/No event ID saved/);
 assert.match((await read('original',[event,{...event,id:'second'}]))[0].status,/Another club event/);
 assert.match((await read('original',null))[0].status,/Calendar unavailable/);
});
test('club calendar adopts, creates, moves and retries individual sessions without duplicate events',async()=>{
 const {syncSessionCalendar}=await import('../private-attendance/session-calendar.mjs');
 const values=new Map(),events=new Map(),rows=[],calls=[];
 const storage={get:k=>values.get(k),put:(k,v)=>values.set(k,v),list:({prefix})=>new Map([...values].filter(([k])=>k.startsWith(prefix)))};
 const row=(id,day)=>({id,fields:{Date:day,Session:'Weekly',Time:'4:00 pm – 5:15 pm',Venue:'Kitsilano Turf','Session status':'Confirmed'}});
 const first=row('first','2026-12-02');rows.push(first);
 events.set('existing',{id:'existing',summary:'Star Soccer | Wednesday training',location:'Kitsilano Turf',start:{dateTime:'2026-12-02T23:00:00Z'},end:{dateTime:'2026-12-03T00:15:00Z'}});
 let interrupted=false;
 const fetchFn=async(url,options)=>{
  const path=new URL(url),id=path.pathname.split('/').pop(),body=options.body&&JSON.parse(options.body);
  if(options.method==='GET')return Response.json(id==='events'?{items:[...events.values()].filter(e=>Date.parse(e.start.dateTime)<Date.parse(path.searchParams.get('timeMax'))&&Date.parse(e.end.dateTime)>Date.parse(path.searchParams.get('timeMin')))}:events.get(id));
  calls.push(options.method);
  if(options.method==='POST'){assert.ok(!events.has(body.id));events.set(body.id,body);if(interrupted){interrupted=false;throw Error('interrupted');}}
  else Object.assign(events.get(id),body);
  return Response.json(body);
 };
 const run=()=>syncSessionCalendar({ledger:{list:()=>rows},storage,access:'test',fetchFn,now:Date.parse('2026-11-29T20:00:00Z')});
 await run();assert.deepEqual(calls,[]);assert.equal(values.get('club-calendar:session:first').eventId,'existing');
 first.fields.Date='2026-12-04';await run();await run();assert.deepEqual(calls,['PATCH']);assert.equal(events.get('existing').start.dateTime,'2026-12-04T23:00:00.000Z');
 rows.push(row('second','2026-12-03'));interrupted=true;await run();await run();await run();assert.equal(events.size,2);assert.deepEqual(calls,['PATCH','POST']);assert.deepEqual(values.get('club-calendar:issues'),[]);
 const extra=row('third','2026-12-03');rows.push(extra);await run();assert.match(values.get('club-calendar:issues')[0].reason,/Multiple sessions/);assert.equal(events.size,2);
});

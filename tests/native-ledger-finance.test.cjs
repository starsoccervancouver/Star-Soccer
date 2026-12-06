const test=require('node:test'),assert=require('node:assert/strict');
test('payment evidence, refunds, claims and credits remain separate',async()=>{
 const {openStore}=await import('../private-attendance/sqlite-store.mjs'),{importSnapshot}=await import('../private-attendance/native-ledger.mjs'),db=openStore();
 const fields=['Payment','Amount CAD','Direction','Verification','Verified by','Evidence reference','Verified signed CAD','Player credit CAD'].map(name=>({id:name,name,type:name.endsWith('CAD')?'currency':'singleLineText'}));
 const receipt={Payment:'Sample','Amount CAD':25,Direction:'Incoming',Verification:'Verified','Verified by':'operator','Evidence reference':'synthetic bank item','Verified signed CAD':25,'Player credit CAD':5};
 const values=[receipt,{...receipt,Direction:'Refund','Verified signed CAD':-25,'Player credit CAD':0},{...receipt,Verification:'Unverified','Verified signed CAD':0,'Player credit CAD':0},{...receipt,'Verified by':'','Verified signed CAD':0,'Player credit CAD':0}];
 importSnapshot(db,{base:'fixture',checked:'2026-12-06',tables:[{name:'Payments',id:'p',primaryFieldId:'Payment',fields,expected:4,records:values.map((row,i)=>({id:String(i),createdTime:'2026-12-06',cellValuesByFieldId:row}))}]});
 const sum=kind=>db.get('SELECT sum(cents) n FROM ol_finance WHERE entry=?',kind).n;
 assert.equal(sum('verified-receipt'),2500);assert.equal(sum('verified-refund'),-2500);assert.equal(sum('unverified-claim'),5000);assert.equal(sum('source-player-credit'),500);
 assert.equal(db.get('SELECT COUNT(*) n FROM ol_event').n,0);db.close();
});

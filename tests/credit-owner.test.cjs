const {test}=require('node:test'),assert=require('node:assert/strict');
test('credit owner requires a clear player in the verified family',async()=>{
 const {identifyCreditOwner}=await import('../private-attendance/credit-owner.mjs');
 const family={id:'f',fields:{Players:['a']}},players=[{id:'a',fields:{Family:['f']}},{id:'b',fields:{Family:['f']}}];
 assert.equal(identifyCreditOwner({family,players,bookingPlayer:'a'}),'a');
 family.fields.Players.push('b');
 assert.equal(identifyCreditOwner({family,players,bookingPlayer:'a'}),null);
 assert.equal(identifyCreditOwner({family,players,namedPlayer:'a',bookingPlayer:'a'}),'a');
 assert.equal(identifyCreditOwner({family,players,namedPlayer:'b',bookingPlayer:'a'}),null);
});

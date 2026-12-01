const {test}=require('node:test'),assert=require('node:assert/strict');
test('a verified excess is attributed only to its explicit credit owner',async()=>{
 const {paymentCredit}=await import('../private-attendance/payment-credit.mjs');
 const p={Verification:'Verified',Direction:'Incoming',Method:'E-transfer',Family:['f'],'Credit owner':['a'],'Amount CAD':100,'Payment Allocations':['x']};
 const a={id:'x',fields:{'Review status':'Verified allocation','Applied CAD':60}};
 assert.equal(paymentCredit(p,[a],'f','a'),40);
 assert.equal(paymentCredit(p,[a],'f','b'),null);
 assert.equal(paymentCredit({...p,'Credit owner':[]},[a],'f','a'),null);
 assert.equal(paymentCredit(p,[],'f','a'),null);
 assert.equal(paymentCredit({...p,Verification:'Unverified'},[a],'f','a'),null);
 assert.equal(paymentCredit({...p,'Amount CAD':50},[a],'f','a'),null);
});

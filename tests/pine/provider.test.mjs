import {stripeTest} from './pine-stripe.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
const key=['sk','test','synthetic_fixture'].join('_'), token='a'.repeat(64);
const b={token,amountCents:9050}, pi={id:'pi_TestPine',amount:9050,amount_received:0,status:'requires_payment_method',
  object:'payment_intent',livemode:false,currency:'cad',metadata:{pine_ref:createHash('sha256').update(token).digest('hex')}};
test('No live credential, unexpected object, live intent or wrong booking accepted',async()=>{
  assert.throws(()=>stripeTest('production'));
  for(const change of [{livemode:true},{amount:9000},{currency:'usd'},{metadata:{}},{object:'charge'},{id:'pi_Wrong123'}]){
    const provider=stripeTest(key,async()=>Response.json({...pi,...change}));
    await assert.rejects(provider.retrieve({...b,intentId:pi.id}));
  }
});
test('Only test method IDs, deterministic retries and independent decline / success attempts',async()=>{
  const calls=[];
  const provider=stripeTest(key,async(url,init)=>{
    assert.ok(url.startsWith('https://api.stripe.com/v1/payment_intents'));
    assert.equal(init.redirect,'error');
    const method=init.body?.get('payment_method');
    calls.push({key:init.headers['Idempotency-Key'],method});
    if(method==='pm_card_chargeDeclined')return Response.json({error:{code:'card_declined'}},{status:402});
    return Response.json({...pi,status:method?'succeeded':pi.status});
  });
  const booked={...b,intentId:await provider.create(b)};
  await provider.create(b);
  assert.equal(await provider.confirm(booked,'decline'),'declined');
  assert.equal(await provider.confirm(booked,'visa'),'succeeded');
  await provider.confirm(booked,'visa');
  await assert.rejects(provider.confirm(booked,'custom'));
  assert.equal(calls[0].key,calls[1].key);
  assert.equal(calls[3].method,'pm_card_visa');
  assert.equal(calls[3].key,calls[4].key);
  assert.notEqual(calls[2].key,calls[3].key);
  assert.equal(calls.length,5);
});

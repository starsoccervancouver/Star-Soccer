// Offline contract fixture. This transport is opt-in only and never makes
// network requests. The recording and its checkout must identify the simulation.
import assert from 'node:assert/strict';
import {stripeTest} from './pine-stripe.mjs';
export function simulated(){
  let pi=null;
  const id='pi_FictionalPineOne';
  const base='https://api.stripe.com/v1/payment_intents';
  const key=['rk','test','local_fixture_only'].join('_');
  return stripeTest(key,async (url,{body,method})=>{
    if(url===base && method==='POST'){
      assert.equal(pi,null);
      assert.equal(body.get('currency'),'cad');
      assert.equal(body.get('amount'),'9050');
      assert.equal(body.get('payment_method_types[0]'),'card');
      pi={id,object:'payment_intent',status:'requires_payment_method',amount:9050,amount_received:0,currency:'cad',
          livemode:false,metadata:{pine_ref:body.get('metadata[pine_ref]')}};
    }else if(url===base+'/'+id+'/confirm' && method==='POST'){
      assert.equal(pi.status,'requires_payment_method');
      const choice=body.get('payment_method');
      if(choice==='pm_card_chargeDeclined')return Response.json({error:{code:'card_declined'}},{status:402});
      assert.equal(choice,'pm_card_visa');
      pi={...pi,status:'succeeded',amount_received:pi.amount};
    }else{
      assert.equal(url,base+'/'+id);
      assert.equal(method,'GET');
    }
    return Response.json(pi);
  });
}

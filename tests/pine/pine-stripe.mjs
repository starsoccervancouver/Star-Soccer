// Sandbox-only provider. Test method IDs are intentionally chosen server-side.
// Never forward family or athlete fields to the processor.
import {createHash} from 'node:crypto';
const hash = s => createHash('sha256').update(s).digest('hex');
const validId = id => typeof id==='string' && /^pi_[a-zA-Z0-9]{5,100}$/.test(id);
const methods = new Map([['decline','pm_card_chargeDeclined'],['visa','pm_card_visa']]);
export function stripeTest(key, request=fetch){
  if(typeof key!=='string'||!/^(?:rkcs|rk|sk)_test_[A-Za-z0-9_]{12,}$/.test(key)) throw Error('TEST_CREDENTIAL_REQUIRED');
  async function api(route,data,idempotency){
    const headers={Authorization:'Bearer '+key};
    if(data)headers['Idempotency-Key']='pine-v1-'+hash(idempotency);
    const response=await request('https://api.stripe.com/v1/payment_intents'+route,{
      method:data?'POST':'GET',headers,redirect:'error',signal:AbortSignal.timeout(18000),
      body:data?new URLSearchParams(data):undefined
    });
    const v=await response.json();
    if(!response.ok){
      if(response.status===402 && v.error?.code==='card_declined' && route.endsWith('/confirm'))return 'declined';
      throw Error('TEST_PROVIDER_HTTP_'+response.status);
    }
    if(v.object!=='payment_intent'||v.livemode!==false||!validId(v.id))throw Error('TEST_INTENT_REQUIRED');
    return v;
  }
  function check(intent,b){
    if(intent.amount!==b.amountCents || intent.currency!=='cad'||intent.metadata?.pine_ref!==hash(b.token)||
      (b.intentId&&intent.id!==b.intentId))throw Error('PAYMENT_NOT_MATCHED');
    return intent;
  }
  return Object.freeze({
    source:'Stripe sandbox',
    async create(b){
      if(b.paid||b.intentId||!Number.isSafeInteger(b.amountCents)||b.amountCents<50) throw Error('INVALID_BOOKING');
      const pi=await api('',{amount:String(b.amountCents),currency:'cad','payment_method_types[]':'card',
        'metadata[pine_ref]':hash(b.token),description:'Pine Academy test camp'},b.token+'/create');
      return check(pi,b).id;
    },
    async retrieve(b){
      if(!validId(b.intentId))throw Error('INVALID_TEST_INTENT');
      return check(await api('/'+b.intentId),b);
    },
    async confirm(b,choice){
      if(!methods.has(choice)||!validId(b.intentId)||b.paid)throw Error('INVALID_TEST_METHOD');
      const pi=await api('/'+b.intentId+'/confirm',{payment_method:methods.get(choice)},b.token+'/confirm/'+choice);
      return pi==='declined'?'declined':check(pi,b).status;
    }
  });
}

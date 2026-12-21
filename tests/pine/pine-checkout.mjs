import {ledger} from './pine-ledger.mjs';
import {page,response,escape,money,dateLabel,time} from './programme-page.mjs';

// Test adapter for an independent export with an empty database.
export function createCheckout(store,settings,club,origin) {
  if (club.name!=='Pine Academy'||club.siteUrl!=='https://pine.test/'||origin!=='https://desk.pine.test')
    throw Error('FICTIONAL_PINE_ONLY');
  const {provider,mailbox}=settings;
  const db=ledger(store);
  const sending=new Map(), paying=new Map();
  const invalid=()=>response(page(club,'Invalid checkout','<main class="result"><h1>Check your booking</h1><p>Return to the camp page or contact the academy.</p></main>'),400);
  const view=(b,state='open')=>{
    if(b.paid)state='paid';
    const [heading,copy]={
      open:['Pay for camp','Your place is reserved. Payment confirms both dates.'],
      declined:['Card declined','No payment or email went through. Try another test card for this booking.'],
      checking:['Checking payment','We could not verify payment. Retry this booking to check the same payment.'],
      paid:['Paid in full',b.sent?'Registration confirmed. We sent the details to your Pine test inbox.':'Your place is confirmed. Your email is queued for delivery.']
    }[state];
    const price=money(b.amountCents);
    const payForm=b.paid?'':'<form method="post" action="/pine/pay">'+
      '<input type="hidden" name="token" value="'+b.token+'">'+
      '<fieldset><legend>'+(settings.simulated?'Simulated method':'Stripe test method')+'</legend>'+
      '<label><input type="radio" name="choice" value="visa" checked>Test Visa ···· 4242</label>'+
      '<label><input type="radio" name="choice" value="decline">Simulate a decline</label></fieldset>'+
      '<button>Pay '+price+' in test mode</button></form>';
    return response(page(club,heading,'<main class="result pine" data-outcome="'+state+'">'+
      '<p class="eyebrow">'+(settings.simulated?'Payment simulation':'Stripe sandbox')+' &nbsp; / &nbsp; Test only</p><h1>'+heading+'</h1><p>'+copy+'</p>'+
      '<div class="package"><h2>'+escape(b.title)+'</h2><strong>'+price+(b.paid?' paid · C$0.00 due':' due')+'</strong>'+
      '<p>'+escape(b.venue)+'<br>'+escape(time(b.startTime))+' – '+escape(time(b.endTime))+' · '+escape(b.timeZone)+'</p>'+
      '<ul>'+b.dates.map(d=>'<li>'+dateLabel.format(new Date(d+'T12:00:00Z'))+'</li>').join('')+'</ul></div>'+
      payForm+'<p class="zone">Fictional booking. No real money moves.</p></main>'),200);
  };
  async function deliver(token){
    if(sending.has(token)) return sending.get(token);
    const task=(async()=>{
      const b=db.read(token);
      if(!b.paid||b.sent)return b;
      const {to,player,title,amountCents,venue,dates,startTime,endTime,timeZone}=b;
      await mailbox.send({id:b.receiptId,to,player,title,amountCents,venue,dates,startTime,endTime,timeZone});
      return db.sent(token);
    })();
    sending.set(token,task);
    try{return await task}finally{sending.delete(token)}
  }
  // Paid receipts missing a delivery event form the durable outbox. An
  // interrupted send is safe to replay with the same receiver-side ID.
  async function drain(){
    return Promise.allSettled(db.unsent().map(deliver));
  }
  async function processPayment(token,choice){
    let b=db.read(token);
    if(!b.paid){
      try{
        if(!b.intentId)b=db.bind(token,await provider.create(b));
        let pi=await provider.retrieve(b);
        if(pi.status==='requires_payment_method'){
          const result=await provider.confirm(b,choice);
          pi=await provider.retrieve(b);
          if(pi.status==='requires_payment_method'&&result==='declined')return 'declined';
        }
        db.settle(token,pi);
      }catch{return 'checking'}
    }
    try{await deliver(token)}catch{/* paid receipt stays in the outbox */}
    return 'paid';
  }
  async function pay(request){
    if(request.method!=='POST'||request.headers.get('origin')!==origin||
      (request.headers.has('sec-fetch-site')&&request.headers.get('sec-fetch-site')!=='same-origin')||
      request.headers.get('content-type')?.split(';')[0]!=='application/x-www-form-urlencoded'||
      Number(request.headers.get('content-length'))>160)return invalid();
    try{
      const body=await request.text();
      if(body.length>160)return invalid();
      const form=new URLSearchParams(body),token=form.get('token'),choice=form.get('choice');
      if(form.size!==2||!['visa','decline'].includes(choice)||!/^[a-f0-9]{64}$/.test(token))return invalid();
      db.read(token);
      if(!paying.has(token))paying.set(token,processPayment(token,choice).finally(()=>paying.delete(token)));
      const state=await paying.get(token);
      return view(db.read(token),state);
    }catch{return invalid()}
  }
  return {simulated:settings.simulated,open:command=>view(db.open(command)),pay,drain};
}

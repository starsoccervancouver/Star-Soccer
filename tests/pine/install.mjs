// Overlay only an isolated, disposable Coach Desk export. Leave the source,
// existing clubs, release code and deployment configuration alone.
import {readFileSync,writeFileSync,copyFileSync,constants,realpathSync} from 'node:fs';
import {join} from 'node:path';
const target=realpathSync(process.argv[2]),base=join(target,'private-attendance');
const manifest=JSON.parse(readFileSync(join(target,'source-manifest.json')));
const club=JSON.parse(readFileSync(join(base,'club-config.json')));
if(!process.env.RUNNER_TEMP || target!==join(realpathSync(process.env.RUNNER_TEMP),'pine')||
   manifest.automaticDeployment!==false||manifest.containsPrivateData!==false||
   club.name!=='Pine Academy'||club.siteUrl!=='https://pine.test/')throw Error('Expected a fresh Pine export');
function patch(file,changes,append=''){
  const dest=join(base,file);
  if(realpathSync(dest)!==dest)throw Error('Expected a regular file');
  let source=readFileSync(dest,'utf8');
  for(const [from,to] of changes){
    if(source.split(from).length!==2)throw Error('Unexpected source in '+file+' near '+from);
    source=source.replace(from,()=>to);
  }
  writeFileSync(dest,source+append);
}
for(const f of ['pine-ledger.mjs','pine-ledger.test.mjs','pine-mail.mjs','mail.test.mjs',
  'pine-checkout.mjs','pine-stripe.mjs','simulated.mjs','sandbox.mjs','provider.test.mjs'])
  copyFileSync(new URL(f,import.meta.url),join(base,f),constants.COPYFILE_EXCL);
copyFileSync(new URL('record.cjs',import.meta.url),join(target,'tests/pine-stripe-record.cjs'),constants.COPYFILE_EXCL);
patch('programme-page.mjs',[], '\nexport {page,response,escape,money,dateLabel,time};\n');
patch('cloudflare/starter-worker.mjs',[
  ["import {registrationHandler}", "import {createCheckout} from '../pine-checkout.mjs';\nimport {registrationHandler}"],
  ["this.register = registrationHandler({club,",
   "this.checkout = env.PINE_TEST && club.siteUrl==='https://pine.test/' && this.origin==='https://desk.pine.test' && accepting ? createCheckout(store,env.PINE_TEST,club,this.origin) : null;\n      if(this.checkout)env.PINE_TEST.drain=this.checkout.drain;\n      this.register = registrationHandler({checkout:this.checkout,club,"],
  ["const token = registrationToken(url,request.method);","if(url.pathname==='/pine/pay' && !url.search && this.checkout)return this.checkout.pay(request);\n      const token = registrationToken(url,request.method);"],
  ["if (apiPath(url) || registrationToken(url,request.method)) {","if (apiPath(url) || registrationToken(url,request.method) || (url.pathname==='/pine/pay' && env.PINE_TEST)) {"]
]);
patch('registration-http.mjs',[
  ["registrationHandler({club,","registrationHandler({checkout,club,"],
  ["return registrationPage(club,current,request.method,ticket,accepting);",
   "const screen=registrationPage(club,current,request.method,ticket,accepting);\n      if(!checkout||request.method!=='GET')return screen;\n      const hint=current?.terms?.priceCents?checkout.simulated?'Next, try a simulated payment. No real money moves.':'Next, pay in the Stripe sandbox. No real money moves.':'No payment is collected here.';\n      return new Response((await screen.text()).replace('No payment is collected here.',hint),{status:screen.status,headers:screen.headers});"],
  ["const {ticket,...input}=fields;","const {ticket,...input}=fields;\n    if(checkout&&!/^[a-z0-9][a-z0-9._+-]{0,63}@pine\\.test$/i.test(input.email))return respond('invalid');"],
  ["return registrationResult(club,result);","if(checkout&&result.status==='confirmed'&&result.priceCents>0)return checkout.open(claim.requestId);\n      return registrationResult(club,result);"]
]);
patch('native-payments.mjs',[
  ["CHECK(method IN ('cash','e-transfer'))","CHECK(method IN ('cash','e-transfer','stripe-test'))"],
  ["const current=booking(input);","const current=booking(input);\n      if(store.get(\"SELECT 1 FROM ol_event WHERE action='pine-checkout-opened' AND record=? LIMIT 1\",bookingId))unavailable();"],
  ["if (row.status==='confirmed') row.balance=balance(byId.get(row.bookingId));",
   "if(row.status==='confirmed'){\n          row.balance=balance(byId.get(row.bookingId));\n          if(store.get(\"SELECT 1 FROM ol_event WHERE action='pine-checkout-opened' AND record=? LIMIT 1\",row.bookingId)){\n            const sent=store.get(\"SELECT 1 FROM ol_event WHERE key=? AND action='pine-confirmation-sent' AND record=?\",'pine-sent:'+row.bookingId,row.bookingId);\n            row.pineStatus=sent?'sent':row.balance.dueCents?'due':'queued';\n          }\n        }"]
]);
patch('web/starter-programmes.js',[
  ["const methodLabel=method=>method==='cash'?", "const methodLabel=method=>method==='stripe-test'?'Stripe test':method==='cash'?"],
  ["} else if (ctx.profile.role==='owner') receipt.append(button('Void payment'", "} else if (ctx.profile.role==='owner' && item.method!=='stripe-test') receipt.append(button('Void payment'"],
  ["if (['pending','draft'].includes(r.confirmation)) {", "if(r.pineStatus){\n          card.append(make('p','camp-hint',r.pineStatus==='sent'?'Confirmation delivered to test inbox':r.pineStatus==='due'?'Confirmation waits for payment':'Confirmation queued'));\n        }else if (['pending','draft'].includes(r.confirmation)) {"],
  ["if (!r.priceCents) return line;","if (!r.priceCents || (r.pineStatus&&r.balance.dueCents)) return line;"]
]);
patch('web/camp-page.css',[],[
  '', '.pine{padding:24px 0}.pine .package{margin-top:16px;padding:16px}.pine li{padding:6px 0}',
  '.pine form{border:none;padding:16px 0}.pine fieldset{border:none;padding:0;margin:0 0 12px}.pine legend{font-size:14px;font-weight:800;margin:0 0 4px}',
  '.pine label{flex-direction:row;align-items:center;cursor:pointer;gap:12px;padding:9px 12px;min-height:44px;border:1px solid #39474d;margin:6px 0;border-radius:10px}',
  '.pine label:has(:checked){border-color:var(--club);background:#1b3037}.pine input{width:18px;height:18px}.pine button{width:100%}',
  '.pine[data-outcome="paid"] .zone{margin-top:18px}.pine[data-outcome="declined"] h1{color:#ffbf87}', ''
].join('\n'));

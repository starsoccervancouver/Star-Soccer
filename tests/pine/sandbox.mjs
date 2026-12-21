// One temporary, unclaimed Stripe CLI sandbox per manual recording session.
// The profile and all returned values stay on the disposable runner.
import {spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stripeTest} from './pine-stripe.mjs';
export function sandbox(){
  const supplied=process.env.PINE_STRIPE_TEST_KEY;
  delete process.env.PINE_STRIPE_TEST_KEY;
  delete process.env.PINE_TEST_SECRET;
  if(supplied){
    if(!supplied.startsWith('rk_test_'))throw Error('RESTRICTED_SANDBOX_KEY_ONLY');
    return stripeTest(supplied);
  }
  const home=mkdtempSync(join(tmpdir(),'pine-sandbox-'));
  try{
    const email=process.env.PINE_GIT_EMAIL;
    if(!/^(?:[0-9]+\+)?starsoccervancouver@users\.noreply\.github\.com$/i.test(email||''))throw Error('CHECK_BRANCH_OWNER');
    let output='';
    try{
      const run=spawnSync(join(process.env.RUNNER_TEMP,'stripe'),['sandbox','create','--email',email,'--non-interactive','--log-level','debug'],
        {env:{HOME:home,XDG_CONFIG_HOME:home,PATH:process.env.PATH,STRIPE_CLI_TELEMETRY_OPTOUT:'1'},cwd:home,
         timeout:90000,encoding:'utf8',stdio:['ignore','pipe','pipe']});
      output=String(run.stdout);
      if(run.error||run.status!==0||output.includes('Could not provision a sandbox automatically'))throw run;
    }catch(e){
      const m=String(e.stdout)+' '+String(e.stderr);
      const category=/rate.limit|too many|429\b/i.test(m)?'RATE_LIMIT':/unrecognized|unknown flag|unknown command/i.test(m)?'CLI_VERSION':
       /email.*(invalid|valid|disposable)|invalid.*email/i.test(m)?'EMAIL':/forbidden|not allowed|blocked|restricted|403\b/i.test(m)?'ACCESS':
       /captcha|interactive login required/i.test(m)?'CHALLENGE':/timeout|timed out/i.test(m)?'TIMEOUT':'PROVISIONING';
      throw Error('STRIPE_SANDBOX_'+category);
    }
    const k=output.match(/"secret_key"\s*:\s*"((?:rkcs|rk|sk)_test_[a-zA-Z0-9_]+)"/)?.[1];
    if(!k)throw Error(output.includes('secret_key')?'UNEXPECTED_KEY_FORMAT':'NO_SANDBOX_KEY');
    return stripeTest(k);
  }finally{rmSync(home,{recursive:true,force:true})}
}

// Local, ephemeral demonstration for fictional .test exports only.
// Chromium supplies a secure origin and a virtual platform authenticator.
// Every request is handled by the built entry point. No external connections.
import {chromium} from 'playwright';
import {pathToFileURL} from 'node:url';
import {once} from 'node:events';
import {readFile,stat} from 'node:fs/promises';
import {verifyArchive} from './check-academy-backup.mjs';
import {validBackupKey} from '../private-attendance/native-backup.mjs';
import publicClub from '../private-attendance/club-config.json' with {type:'json'};
import fixtures from '../tests/starter-fixture.cjs';

export async function preview({headless = false, viewport = {width:1280,height:850},backupKey,restoreBytes} = {}) {
  const host = new URL(publicClub.siteUrl).hostname;
  if (!/^[a-z][a-z0-9-]{1,35}\.test$/.test(host)) throw Error('Use a fictional https://academy.test/ site for the local demonstration.');
  const slug = host.split('.')[0];
  if((restoreBytes || backupKey!==undefined) && !validBackupKey(backupKey)) throw Error('A separate test backup key is required.');
  const app = await fixtures.academy(slug,{built:true});
  if(backupKey)app.env.ACADEMY_BACKUP_KEY=backupKey;
  if(restoreBytes){
    try{
      const {sha256}=await verifyArchive({club:publicClub,env:app.env,bytes:restoreBytes});
      app.env.RESTORE_SHA256=sha256;
      app.env.RESTORE_UNTIL=String(Date.now()+900000);
      const response=await app.request('recovery/restore',{method:'POST',body:restoreBytes,
        headers:{origin:app.origin,'Content-Type':'application/octet-stream'}});
      if(!response.ok || !(await response.json()).restored)throw Error();
      delete app.env.RESTORE_SHA256;
      delete app.env.RESTORE_UNTIL;
      app.restart();
    }catch{
      app.close();
      throw Error('This backup could not be restored. Check the academy, file and test key.');
    }
  }
  const browser = await chromium.launch({headless,args:['--host-resolver-rules=MAP * ~NOTFOUND']});
  const failures = [];
  let drop = '';
  async function staffPage(url, size = viewport) {
    const context = await browser.newContext({viewport:size,hasTouch:size.width<600,isMobile:size.width<600,serviceWorkers:'block'});
    await context.route('**/*',async route=>{
      const req = route.request();
      if (new URL(req.url()).origin !== app.origin) {
        failures.push('external request');
        return route.abort('blockedbyclient');
      }
      const headers = await req.allHeaders();
      headers['accept-encoding'] = 'identity';
      const response = await app.fetch(new Request(req.url(),{
        method:req.method(),headers,body:req.postDataBuffer()
      }));
      if (drop && req.url().endsWith('/'+drop) && response.ok) {
        drop = '';
        return route.abort('failed'); // Test the real uncertain outcome after commit.
      }
      if (response.status >= 400) failures.push(new URL(req.url()).pathname + ' ' + response.status);
      const outgoing = Object.fromEntries(response.headers);
      if (outgoing['set-cookie']) outgoing['set-cookie'] = response.headers.getSetCookie().join('\n');
      await route.fulfill({status:response.status,headers:outgoing,body:Buffer.from(await response.arrayBuffer())});
    });
    const page = await context.newPage();
    page.on('pageerror',error=>failures.push(error.name));
    const client = await context.newCDPSession(page);
    await client.send('WebAuthn.enable');
    await client.send('WebAuthn.addVirtualAuthenticator',{options:{
      protocol:'ctap2', transport:'internal',hasResidentKey:true,hasUserVerification:true,
      isUserVerified:true,automaticPresenceSimulation:true
    }});
    if (url) await page.goto(url);
    return page;
  }
  return {app,browser,staffPage,failures,club:publicClub,slug,dropNextSave(path='sessions/create'){drop=path;},
    async close(){await browser.close();app.close();}};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const smoke = process.argv.includes('--check');
  const index=process.argv.indexOf('--restore');
  const withBackup=index!==-1 || process.argv.includes('--with-backups');
  const key=withBackup?process.env.ACADEMY_BACKUP_KEY:undefined;
  if(withBackup&&!validBackupKey(key))throw Error('Configure a separate ACADEMY_BACKUP_KEY for this fictional preview.');
  let restoreBytes;
  if(index!==-1){
    const file=process.argv[index+1];
    const info=file && await stat(file).catch(()=>null);
    if(!info?.isFile()||info.size>4*1024*1024)throw Error('Choose one valid .cdesk file.');
    restoreBytes=await readFile(file);
  }
  const demo = await preview({headless:smoke,backupKey:key,restoreBytes});
  try {
    const page = await demo.staffPage(demo.app.invite);
    await page.locator('#enroll-button').waitFor({state:'visible',timeout:10000});
    if (smoke) console.log('Local Worker ready for owner setup.');
    else {
      console.log('Fictional academy open. Set up secure sign-in in the preview. Closing it discards the temporary database.');
      await once(page,'close');
    }
  } finally { await demo.close(); }
}

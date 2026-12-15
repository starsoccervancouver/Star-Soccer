// Offline operator preparation for an independent export. No provider client,
// secret material, bucket creation, network access or live configuration edit.
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import raw from '../private-attendance/club-config.json' with {type:'json'};
import {validateClubConfig} from '../private-attendance/club-config.mjs';
import {deploymentIdentity} from '../private-attendance/deployment-config.mjs';
import {academyIdentity} from '../private-attendance/native-starter.mjs';
import {backupCron} from '../private-attendance/native-offsite.mjs';

export function prepareOffsite({club,env,bucket,template}){
  club=validateClubConfig(club);
  if(!env.CLUB_ID || !env.COACH_OWNER_NAME || !env.COACH_OWNER_EMAIL || !env.COACH_ORIGIN)
    throw Error('EXPLICIT_CLUB_IDENTITY_REQUIRED');
  if(typeof bucket!=='string' || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket))throw Error('INVALID_BUCKET');
  const identity=deploymentIdentity(env);
  const host=new URL(club.siteUrl).hostname.replace(/^www\./,'');
  if(!new URL(identity.origin).hostname.endsWith('.'+host) || identity.origin===new URL(club.siteUrl).origin)
    throw Error('CHECK_CLUB_ORIGIN');
  const marker=academyIdentity({...identity,clubSite:club.siteUrl,timeZone:club.timeZone,clubId:env.CLUB_ID});
  // Only generate from the disabled export. Never duplicate a live file.
  if(!template.includes('ATTENDANCE_MODE = "disabled"') || !template.includes('OWNER_APPROVED = "false"') ||
      !template.includes('OFFSITE_BACKUPS = "disabled"') || /\[triggers\]|r2_buckets|COOKIE_KEY|ACADEMY_BACKUP_KEY/.test(template))
    throw Error('REQUIRES_DISABLED_EXPORT');
  const config=template.replace('OFFSITE_BACKUPS = "disabled"','OFFSITE_BACKUPS = "hourly"')
    .replace('main = "starter-worker.mjs"','main = "../../../private-attendance/cloudflare/starter-worker.mjs"')
    .replace('command = "node build-assets.mjs"','command = "node ../../../private-attendance/cloudflare/build-assets.mjs"')+
    '\n[[r2_buckets]]\nbinding = "ACADEMY_BACKUPS"\nbucket_name = "'+bucket+'"\n'+
    '\n[triggers]\ncrons = ["'+backupCron+'"]\n';
  return {marker,config};
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    if(process.argv.length!==3)throw Error();
    const bucket=process.argv[2];
    const template=await readFile(new URL('../private-attendance/cloudflare/wrangler.club.toml',import.meta.url),'utf8');
    const {marker,config}=prepareOffsite({club:raw,env:process.env,bucket,template});
    const parent=new URL('../outputs/offsite/',import.meta.url);
    const dir=new URL(bucket+'/',parent);
    await mkdir(parent,{recursive:true});
    await mkdir(dir);
    await writeFile(new URL('academy-binding-v1',dir),marker,{flag:'wx'});
    await writeFile(new URL('wrangler.offsite.toml',dir),config,{flag:'wx'});
    console.log('Prepared a marker and disabled review configuration in outputs/offsite/'+bucket+'. No service was changed.');
  }catch{
    console.error('Preparation failed. Use a fresh export, explicit academy settings and an unused output folder with a valid bucket name.');
    process.exitCode=1;
  }
}

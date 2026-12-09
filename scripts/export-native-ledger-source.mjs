// Read-only extraction to a new private folder. Route all requests to the fixed Airtable origin.
import {mkdirSync,writeFileSync,realpathSync,existsSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
const base='appnaG94HQpEaRios', token=process.env.AIRTABLE_TOKEN, parent=process.argv[2];
if(!token||!parent)throw Error('Supply the approved private parent directory and a read-only AIRTABLE_TOKEN');
const directory=realpathSync(parent);
for(let p=directory;;p=dirname(p)){if(existsSync(resolve(p,'.git')))throw Error('Use a private non-Git directory');if(dirname(p)===p)break;}
const dest=resolve(directory,'source-'+Date.now());mkdirSync(dest,{mode:0o700});
const save=(name,value)=>writeFileSync(resolve(dest,name),JSON.stringify(value),{flag:'wx',mode:0o600});
async function read(path,params={}){
 const url=new URL('/v0/'+path,'https://api.airtable.com');url.search=new URLSearchParams(params);
 for(let attempt=0;attempt<5;attempt++){
  await sleep(230);
  const r=await fetch(url,{headers:{Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(30000)});
  if(r.ok)return r.json();
  if(r.status!==429&&r.status<500)throw Error('Airtable read failed: '+r.status);
  await sleep(r.status===429?30000:1000*(attempt+1));
 }
 throw Error('Airtable read retry limit reached');
}
const {tables}=await read('meta/bases/'+base+'/tables'),manifest={base,checked:new Date().toISOString(),tables:[]};
for(const t of tables){
 const records=[];let offset;const seen=new Set();
 do{
  const page=await read(base+'/'+t.id,{returnFieldsByFieldId:'true',pageSize:'100',...(offset?{offset}:{})});
  for(const row of page.records){
   if(seen.has(row.id))throw Error('Source changed. Start a fresh export');
   seen.add(row.id);records.push({id:row.id,createdTime:row.createdTime,cellValuesByFieldId:row.fields});
  }
  offset=page.offset;
 }while(offset);
 save(t.id+'.json',records);
 manifest.tables.push({id:t.id,name:t.name,primaryFieldId:t.primaryFieldId,fields:t.fields.map(f=>({...f,config:f.options})),expected:records.length,views:t.views});
}
// The manifest is the completion marker. Never import a partial extraction.
save('manifest.json',manifest);console.log(dest);

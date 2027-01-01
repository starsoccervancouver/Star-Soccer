/* January 2027 review build. Run after stage-site.cjs. Never rewrite the source
   catalog, historic Wednesday records, or the deployment workflow. */
const fs = require('node:fs');
const path = require('node:path');
const {createHash}=require('node:crypto');
const {feed}=require('../private-attendance/weekly-offers.cjs');
const T=require('../training.js');
const root=path.resolve(__dirname,'../_site');
const read=n=>fs.readFileSync(path.join(root,n),'utf8');
const write=(n,data)=>fs.writeFileSync(path.join(root,n),data);
const digest=s=>createHash('sha256').update(s).digest('hex');

function build(date=T.localClock().date) {
  if(!date.startsWith('2027-01-'))return;
  const catalog=structuredClone(T.catalog);
  const base=read('training.js').split('  const catalog = ')[1].split(';')[0];
  const slot=id=>catalog.sessions.find(s=>s.id===id);
  const original=structuredClone([slot('wednesday'),slot('friday')]);
  Object.assign(slot('wednesday'),{id:'monday',day:'Monday',program:'Monday weekly training',weekday:1,
    startMinutes:945,time:'3:45–5:15 PM',minAge:10,maxAge:14,first:'2027-01-04',last:'2027-01-25'});
  Object.assign(slot('friday'),{minAge:8,time:'3:45–5:15 PM',endMinutes:1035});
  for(const id of ['monday','friday','sunday']){
    const s=slot(id);
    if(s.location!=='kits'||s.dropin!==(id==='friday'?25:30)||s.pass4!==(id==='friday'?80:95))throw Error('Recheck terms for '+id);
  }
  catalog.january2027={original};
  delete catalog.version;
  catalog.version=digest(JSON.stringify(catalog));
  const source=read('training.js');
  if(JSON.stringify(JSON.parse(base))!==JSON.stringify(T.catalog))throw Error('Catalog changed during staging');
  write('training.js',source.replace(base,JSON.stringify(catalog,null,2)));
  write('program-catalog.json',JSON.stringify(feed(catalog),null,2));
  for(const file of ['index.html','locations.html','programs.html','registration.html']){
    let html=read(file).replaceAll('6–16','6–14').replaceAll('11–16','10–14').replaceAll('6–12','8–12')
      .replaceAll('wednesday','monday').replaceAll('Wednesday','Monday')
      .replaceAll('4:00–5:15 PM','3:45–5:15 PM').replaceAll('3:45–5:00 PM','3:45–5:15 PM')
      .replace('data-max-age="16" data-min-age="11"','data-max-age="14" data-min-age="10"')
      .replace('data-max-age="12" data-min-age="6"','data-max-age="12" data-min-age="8"')
      .replace('Monday is for ages 10–14; Thursday and Sunday are ages 6–9; Friday is ages 8–12.', 'In January, Monday is for ages 10–14, Friday for ages 8–12, and Thursday and Sunday for ages 6–9.')
      .replace('Find a youth group by age and day,','Choose a January group by age and day,')
      .replace('Weekly groups for ages 6–14 in Kitsilano.', 'January groups for ages 6–14 in Kitsilano.')
      .replace('Weekly sessions</h3><ul class="venue-sessions"><li><strong>Monday','January sessions</h3><ul class="venue-sessions"><li><strong>Monday')
      .replace('<dl class="booking-guide">','<dl class="booking-guide"><div><dt>January schedule</dt><dd>The Wednesday group meets on Mondays this January. Already booked or holding a pass? Please contact us before registering again. Your existing booking stays in place until we agree on a change.</dd></div>')
      .replace(/(training|weekly-signup|weekly-signup-form|pass-calendar|site-ux)\.js\?v=[\w-]+/g,(_,s)=>s+'.js?v='+digest(read(s+'.js')).slice(0,12));
    write(file,html);
  }
}
module.exports=build;
if(require.main===module)build();

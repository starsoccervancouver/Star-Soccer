/* Vancouver January 2027 only. Leave the underlying historical catalog intact. */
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
  const original=structuredClone([slot('wednesday'),slot('friday'),slot('thursday')]);
  catalog.sessions=catalog.sessions.filter(row=>row.id!=='thursday');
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
      .replace('Weekly · Wed, Thu, Fri','Weekly · Mon, Fri')
      .replaceAll('wednesday','monday').replaceAll('Wednesday','Monday')
      .replaceAll('4:00–5:15 PM','3:45–5:15 PM').replaceAll('3:45–5:00 PM','3:45–5:15 PM')
      .replace('data-max-age="16" data-min-age="11"','data-max-age="14" data-min-age="10"')
      .replace('data-max-age="12" data-min-age="6"','data-max-age="12" data-min-age="8"')
      .replace('Monday is for ages 10–14; Thursday and Sunday are ages 6–9; Friday is ages 8–12.', 'In January, Monday is for ages 10–14, Friday for ages 8–12, and Sunday for ages 6–9.')
      .replace('Find a youth group by age and day,','Choose a January group by age and day,')
      .replace('Weekly groups for ages 6–14 in Kitsilano.', 'January groups for ages 6–14 in Kitsilano.')
      .replace('Weekly sessions</h3><ul class="venue-sessions"><li><strong>Monday','January sessions</h3><ul class="venue-sessions"><li><strong>Monday')
      .replace('<dl class="booking-guide">','<dl class="booking-guide"><div><dt>January schedule</dt><dd>Already booked or holding a pass? Please contact us before registering again. Your existing booking stays in place until we agree on a change.</dd></div>')
      .replace(/(training|weekly-signup|weekly-signup-form|pass-calendar|site-ux)\.js\?v=[\w-]+/g,(_,s)=>s+'.js?v='+digest(read(s+'.js')).slice(0,12));
    html=html
      .replace(/<article class="schedule-entry" id="session-thursday"[\s\S]*?<\/article>/,'')
      .replace(/<a class="shortcut-link" href="programs.html\?day=thursday[^"]*">[^<]*<\/a>/,'')
      .replace('the Monday, Thursday and Sunday youth groups','the Monday and Sunday youth groups')
      .replaceAll('Kitsilano Turf and Connaught Park','Kitsilano Turf')
      .replace(' and <a href="locations.html#connaught">Connaught Park</a>;',';')
      .replace('pick a day and venue','pick a day')
      .replace('Choose a January group by age and day, or join', 'January at Kitsilano Turf<br>Mon, Fri &amp; Sun<br>')
      .replace('women’s soccer</a>. Choose your session below.', 'women’s soccer</a>')
      .replace('Connaught Park</strong><span>Youth training · Kitsilano','Connaught Park</strong><span>Park directions')
      .replace('Current weekly venue</p><h2 id="connaught-name"', 'Park directions</p><h2 id="connaught-name"')
      .replace(/<h3>Weekly sessions<\/h3><ul class="venue-sessions"><li><strong>Thursday[\s\S]*?See Connaught Park training times<\/a>/,
        '<h3>January youth training</h3><div class="flow-actions"><a class="button" href="#kits">See Kitsilano Turf times</a>')
      .replace(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g,(tag,json)=>{
        const graph=JSON.parse(json);
        for(const entry of graph['@graph']||[]){
          if(!entry['@id']?.endsWith('#weekly-training'))continue;
          entry.audience.suggestedMaxAge=14;
          entry.availableChannel=entry.availableChannel.filter(c=>!c.serviceUrl.includes('location=connaught'));
        }
        return tag.replace(json,JSON.stringify(graph));
      });
    if(/Thursday|Wednesday|session-thursday|4:30–5:30 PM|3:45–5:00 PM|4:00–5:15 PM/.test(html))
      throw Error('Outdated January weekly schedule on '+file);
    write(file,html);
  }
}
module.exports=build;
if(require.main===module)build();

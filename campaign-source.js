/* Only validated campaign tags and a recognized public entry path are retained. */
(function(root) {
  'use strict';
  const storageKey='star-soccer-campaign-v1',maxAge=24*60*60*1000;
  const fields=Object.freeze({utm_source:'Campaign source (URL tag)',utm_medium:'Campaign medium (URL tag)',utm_campaign:'Campaign name (URL tag)'});
  const keys=Object.keys(fields);
  const slug=value=>typeof value==='string' && /^[A-Za-z0-9_-]{1,60}$/.test(value)?value:null;
  const publicPaths=new Set([
    '/', '/index.html', '/programs.html', '/camps.html', '/coach.html',
    '/contact.html', '/locations.html', '/methodology.html', '/privacy.html',
    '/registration.html', '/pro-d-camp-registration.html', '/selectivo.html',
    '/boxing-camp-registration.html', '/christmas-camp-registration.html', '/school-day-off-camp-registration.html',
    '/program-private-small-group.html', '/private-coaching-inquiry.html',
    '/small-group-training-inquiry.html', '/goalkeeping-inquiry.html', '/match-analysis.html'
  ]);
  const isLandingPath=value=>publicPaths.has(value);
  const visitPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  function cleanValues(value) {
    if(!value || typeof value!=='object' || Array.isArray(value))return null;
    const present=Object.keys(value);
    if(!present.length || present.some(key=>!keys.includes(key) || !slug(value[key])))return null;
    return Object.freeze(Object.fromEntries(present.map(key=>[key,value[key]])));
  }
  function parseSearch(search) {
    const params=new URLSearchParams(search),values={};
    let present=false;
    for(const key of keys) {
      const entries=params.getAll(key);
      if(!entries.length)continue;
      present=true;
      // Reject the whole incoming group, including duplicate or empty tags.
      if(entries.length!==1 || !slug(entries[0]))return {present:true,values:null};
      values[key]=entries[0];
    }
    return {present,values:present?Object.freeze(values):null};
  }
  function validRecord(record,now) {
    if(!record || typeof record!=='object' || Array.isArray(record) || Object.keys(record).sort().join(',')!=='capturedAt,values,version')return null;
    if(record.version!==1 || !Number.isSafeInteger(record.capturedAt) || record.capturedAt<0 || !Number.isFinite(now) || now-record.capturedAt<0 || now-record.capturedAt>=maxAge)return null;
    const values=cleanValues(record.values);
    return values?{version:1,capturedAt:record.capturedAt,values}:null;
  }
  function readStored(raw,now) {
    if(typeof raw!=='string' || raw.length>1000)return null;
    try{return validRecord(JSON.parse(raw),now);}catch{return null;}
  }
  function append(data,values) {
    const clean=cleanValues(values);
    // Own only these three metadata fields; referral and all form entries stay independent.
    for(const key of keys) {
      if(clean && Object.hasOwn(clean,key))data.set(fields[key],clean[key]);
      else data.delete(fields[key]);
    }
    return data;
  }
  function create(search,storage,clock=Date.now) {
    const incoming=parseSearch(search),now=clock();
    let record=null;
    const clear=()=>{try{storage?.removeItem(storageKey);}catch{/* Forms work without storage. */}};
    if(incoming.present) {
      // Remove the previous group first so a denied write cannot leave mixed/stale tags.
      clear();
      if(incoming.values) {
        record=validRecord({version:1,capturedAt:now,values:incoming.values},now);
        try{if(record)storage?.setItem(storageKey,JSON.stringify(record));}catch{/* Keep only this document's explicit tags. */}
      }
    } else {
      try {
        const raw=storage?.getItem(storageKey);
        record=readStored(raw,now);
        if(raw && !record)clear();
      } catch {/* Storage denial means no carried attribution. */}
    }
    return Object.freeze({append(data) {
      const current=validRecord(record,clock());
      if(record && !current){record=null;clear();}
      return append(data,current?.values);
    }});
  }
  const channels=Object.freeze(['Google organic','Paid','Google Maps','Other campaign','Other referral','Google referral (unverified)','Unknown']);
  function firstSource(search,referrer,origin) {
    const params=new URLSearchParams(search), parsed=parseSearch(search);
    if(['gclid','gbraid','wbraid','dclid','msclkid'].some(key=>params.has(key)))return 'Paid';
    if(parsed.present){
      if(!parsed.values)return 'Unknown';
      const source=parsed.values.utm_source?.toLowerCase(),medium=parsed.values.utm_medium?.toLowerCase();
      if(/^(cpc|ppc|paid|paid[-_](search|social)|display|cpm)$/.test(medium))return 'Paid';
      if(/(?:^|[-_])(?:gbp|gmb|maps)(?:$|[-_])/.test((parsed.values.utm_campaign||'').toLowerCase()))return 'Google Maps';
      if(source==='google' && medium==='organic')return 'Google organic';
      return source && medium?'Other campaign':'Unknown';
    }
    let url;
    try{url=new URL(referrer);}catch{return 'Unknown';}
    if(!['https:','http:'].includes(url.protocol)||url.username||url.password)return 'Unknown';
    if(url.origin===origin || ['starsoccer.ca','www.starsoccer.ca'].includes(url.hostname))return 'Unknown';
    // Google sometimes strips the referring path. An origin alone cannot distinguish Maps or Ads.
    if(/^(www\.)?google\.(ca|com|co\.uk|com\.au|de|fr)$/.test(url.hostname)){
      if(/^\/maps(?:\/|$)/.test(url.pathname))return 'Google Maps';
      if(/^\/(?:aclk|pagead)(?:\/|$)/.test(url.pathname))return 'Paid';
      return /^\/search\/?$/.test(url.pathname)?'Google organic':'Google referral (unverified)';
    }
    return 'Other referral';
  }
  const api=Object.freeze({firstSource,channels,slug,parseSearch,readStored,append,create,storageKey,maxAge,fields,isLandingPath,visitPattern});
  if(typeof module!=='undefined' && module.exports){module.exports=api;return;}
  let storage;
  try{storage=root.sessionStorage;}catch{/* The getter can also be denied. */}
  // A new tagged click must not inherit a previous visit, and a fresh
  // external referral must not inherit an earlier ad's campaign.
  let external=false,referrer='',nav;
  try {
    if(storage)referrer=root.document?.referrer || '';
    nav=root.performance?.getEntriesByType?.('navigation')?.[0]?.type;
    const previous=new URL(referrer);
    external=previous.origin!==root.location.origin && !['starsoccer.ca','www.starsoccer.ca'].includes(previous.hostname);
  } catch { /* Referrer unavailable. */ }
  const incoming=parseSearch(root.location.search);
  const newEntry=nav!=='reload' && nav!=='back_forward' && (external || incoming.values?.utm_medium==='paid_social');
  if(newEntry && !incoming.present) {
    try {storage?.removeItem(storageKey);} catch {storage=null;}
  }
  const campaign=create(root.location.search,storage);
  const landingKey='star-soccer-landing-v1';
  function withVisit(record) {
    if(visitPattern.test(record.visitId)) return record;
    const visitId=root.crypto?.randomUUID?.();
    if(visitId) record.visitId=visitId;
    storage?.setItem(landingKey,JSON.stringify(record));
    return record;
  }
  function readLanding(now) {
    try {
      const raw=storage?.getItem(landingKey);
      if(raw && !newEntry) {
        const record=JSON.parse(raw);
        if(Number.isSafeInteger(record?.time) && record.time<=now && now-record.time<maxAge)
          return withVisit(record);
      }
      const pathname=root.location.pathname;
      let source='Unknown';
      if(isLandingPath(pathname))source=firstSource(root.location.search,referrer,root.location.origin);
      const record={path:isLandingPath(pathname)?pathname:null,time:now,source};
      return storage?withVisit(record):null;
    } catch { return null; }
  }
  const landing=readLanding(Date.now());
  const campVersion=/^SS-(?:CAMP-V2|CAMP-DROPIN-V[12]|DAY-CAMP-V1)$/;
  const sourceAt=(age)=>age>=0 && age<maxAge && channels.includes(landing?.source)?landing.source:'Unknown';
  root.StarCampaignSource=Object.freeze({appendPrivate(data) {
    this.append(data);
    const age=landing?Date.now()-landing.time:maxAge;
    data.set('Original traffic source',sourceAt(age));
    return data;
  },append(data) {
    campaign.append(data);
    const age=landing?Date.now()-landing.time:maxAge;
    if(landing && age>=0 && age<maxAge && isLandingPath(landing.path))
      data.set('Landing page path',landing.path);
    else data.delete('Landing page path');
    const registration=data.has('Client reference') || data.has('Registration reference');
    const version=data.get('Registration version') || data.get('Intake version') || '';
    if(registration && campVersion.test(version)) data.set('Original traffic source',sourceAt(age));
    if(registration && age>=0 && age<maxAge && landing && visitPattern.test(landing.visitId))
      data.set('Visit ID',landing.visitId);
    else data.delete('Visit ID');
    return data;
  }});
})(typeof window!=='undefined'?window:globalThis);

// Only the explicitly rendered offer crosses the public boundary. A preview
// uses the same renderer but is returned through the authenticated staff API.
import {deny} from './coach-store.mjs';

const entities = {'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'};
const escape = value => String(value).replace(/[&<>"']/g, ch=>entities[ch]);
const money = cents => 'C$' + (cents/100).toFixed(2);
const dateLabel = new Intl.DateTimeFormat('en-CA',{
  timeZone:'UTC',weekday:'short',month:'short',day:'numeric',year:'numeric'
});
function time(text) {
  const [hour,minute] = text.split(':');
  return (Number(hour)%12 || 12) + ':' + minute + (Number(hour)<12?' am':' pm');
}
function page(club, heading, content) {
  const brand = escape(club.name);
  const title = escape(heading);
  const home = escape(club.siteUrl);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>${title} · ${brand}</title>
<link rel="stylesheet" href="/assets/camp-page.css"></head>
<body><header><a href="${home}" rel="noreferrer"><span class="crest" aria-hidden="true"></span>${brand}</a>
<span class="category">Camps</span></header>${content}
<footer><a href="${home}" rel="noreferrer">Back to ${brand} <span aria-hidden="true">↗</span></a></footer></body></html>`;
}
function offer(club,{terms:t,closed,full},ticket,accepting) {
  const count = t.dates.length;
  const ages = t.minAge === t.maxAge ? 'Age '+t.minAge : 'Ages '+t.minAge+'–'+t.maxAge;
  const dates = t.dates.map(date=>'<li><time datetime="'+escape(date)+'">'+dateLabel.format(new Date(date+'T12:00:00Z'))+'</time></li>').join('');
  const notice = closed ? 'Registration has closed.' : full ? 'This camp is full.' : accepting ? '' : 'Registration is not open yet.';
  const signup = notice ? '' : `<form method="post" id="register" aria-labelledby="form-title">
    <input type="hidden" name="ticket" value="${escape(ticket)}">
    <p class="eyebrow">${escape(t.title)}</p>
    <h2 id="form-title">Register a player</h2>
    <p>One form per player. We check age on the first day of camp.</p>
    <div class="fields">
      <label>Player’s full name<input name="player" required maxlength="120" autocomplete="off" autocapitalize="words"></label>
      <label>Player’s date of birth<input type="date" name="birthDate" required autocomplete="off"></label>
      <label>Parent or guardian’s full name<input name="guardian" required maxlength="120" autocomplete="name" autocapitalize="words"></label>
      <label>Parent or guardian’s email<input type="email" name="email" required maxlength="254" autocomplete="email" spellcheck="false"></label>
    </div>
    <label class="consent"><input type="checkbox" name="consent" required value="yes">
      <span>I’m authorised to register this player and agree to the full camp price of <strong>${money(t.priceCents)} per player</strong>.</span>
    </label>
    <div class="submit"><button>Submit registration</button><p>No payment is collected here.</p></div>
  </form>`;
  return page(club,t.title,`<main>
    <section class="hero">
      <div class="pitch" aria-hidden="true"><i></i></div>
      <p class="eyebrow">${count} ${count===1?'day':'days'} &nbsp; / &nbsp; ${escape(ages)}</p>
      <h1>${escape(t.title)}</h1>
      <p class="description">${escape(t.description)}</p>
    </section>
    <div class="details">
      <section class="schedule">
        <h2>Camp schedule</h2>
        <p class="hours">${escape(time(t.startTime))} – ${escape(time(t.endTime))}</p>
        <p class="zone">Local time · ${escape(t.timeZone)}</p>
        ${count>7?'<details><summary>Show all '+count+' dates</summary><ul>'+dates+'</ul></details>':'<ul>'+dates+'</ul>'}
        <h2>Venue</h2><p class="venue">${escape(t.venue)}</p>
      </section>
      <aside>
        <h2>Full camp</h2><p class="price">${money(t.priceCents)}</p>
        <p>Per player${count>1?' for all '+count+' days':''}</p>
        <dl><dt>Age group</dt><dd>${escape(ages)}</dd>
        <dt>Capacity</dt><dd>${escape(t.capacity)} ${t.capacity===1?'place':'places'}</dd></dl>
        ${notice?'<p class="status">'+notice+'</p>':'<a class="cta" href="#register">Register a player <span aria-hidden="true">↓</span></a>'}
      </aside>
    </div>
    ${signup}
  </main>`);
}
export function programmeApi(programmes,club,origin,registrations,accepting,confirmations,payments) {
  const withDetails=(actor,id,result)=>{
    if (actor.role==='admin'&&!actor.familyAccess) return result;
    if (confirmations) confirmations.withStatuses(actor,id,result);
    return payments.withBalances(actor,id,result);
  };
  const withLink = programme => ({...programme,url:programme.publishedVersion === null
    ? null : origin+'/register/'+programme.token});
  const change = action => (actor,input)=>{
    const {programme,replay} = programmes[action](actor,input);
    return {programme:withLink(programme),replay};
  };
  return Object.freeze({
    list(actor) { return {programmes:programmes.list(actor).programmes.map(p=>p.token?withLink(p):p),
      registrationCounts:Object.fromEntries(registrations.counts(actor)),
      ...(confirmations&&actor.role==='owner'?{draftIssues:confirmations.issues(actor)}:{})}; },
    registrations(actor,{id}) { return withDetails(actor,id,registrations.list(actor,id)); },
    payments:(actor,input)=>payments.details(actor,input),
    'record-payment':(actor,input)=>payments.record(actor,input),
    'void-payment':(actor,input)=>payments.void(actor,input),
    resolve(actor,input) {
      if (!accepting && input.decision==='accept') deny('REGISTRATION_UNAVAILABLE',409);
      return withDetails(actor,input.programmeId,registrations.resolve(actor,input));
    },
    draft(actor,input) {
      if (!confirmations) deny('CONFIRMATION_NOT_FOUND',404);
      return confirmations.preview(actor,input);
    },
    'retry-draft'(actor,input) {
      if (!confirmations) deny('CONFIRMATION_NOT_FOUND',404);
      confirmations.retry(actor,input);
      return withDetails(actor,input.programmeId,registrations.list(actor,input.programmeId));
    },
    preview(actor,{id,expectedVersion}) {
      const programme = programmes.get(actor,id);
      if (expectedVersion !== programme.version) deny('PROGRAMME_CHANGED',409);
      const terms=programme.terms;
      const count=registrations.counts(actor).get(programme.id)?.confirmed||0;
      return {programme:withLink(programme),html:offer(club,{terms,full:count>=terms.capacity,
        closed:programmes.closed(terms)},'',accepting)};
    },
    save:change('save'), publish:change('publish'), withdraw:change('withdraw')
  });
}
function response(body,status) {
  return new Response(body,{
    status,
    headers:{
      'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store, no-transform',
      'Content-Security-Policy':"default-src 'none'; style-src 'self'; font-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      'Referrer-Policy':'same-origin','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY',
      'Strict-Transport-Security':'max-age=31536000','X-Robots-Tag':'noindex, nofollow'
    }
  });
}

export function registrationPage(club,current,method,ticket,accepting) {
  if (method==='HEAD') return response(null,current?200:404);
  if (!current) return registrationResult(club,{status:'unavailable'});
  return response(offer(club,current,ticket,accepting),200);
}

const messages = {
  confirmed:[200,'Place confirmed','Your player is on the roster for every camp date. No payment was taken.'],
  review:[200,'Pending review','The academy needs to check the details before confirming a place. Please don’t register again.'],
  received:[200,'Registration received','No additional booking was made. Contact the academy if you need to check your place.'],
  unavailable:[404,'Camp unavailable','This registration page is unavailable. Visit the academy website for current programmes.'],
  full:[409,'This camp is full','The last place has been taken. No new booking was made.'],
  invalid:[400,'Check your details','Enter the player’s name and date of birth, your name and a valid email, then agree to the camp price.'],
  ineligible:[400,'Check the age group','The player must be in the listed age group on the first day of camp.'],
  changed:[409,'Camp details changed','Please check the latest dates and price before registering again.'],
  conflict:[409,'Form already submitted','Start a new form for another player. Contact the academy for corrections.'],
  expired:[403,'Form expired','Open the camp again to get a fresh registration form.'],
  forbidden:[403,'Reopen the camp','Please register directly on the academy’s registration page.'],
  large:[413,'Form too long','Check the length of the names and email.'],
  format:[415,'Use the registration form','Please use the form on the camp page.'],
  limited:[429,'Please wait a minute','Try again in a minute or contact the academy.'],
  retry:[503,'We couldn’t verify your place','Reload this page to retry the same submission safely.']
};
export function registrationResult(club,result) {
  const state=Object.hasOwn(messages,result.status)?result.status:'retry';
  const [code,heading,copy]=messages[state];
  const summary=state==='confirmed'?`<div class="package"><h2>${escape(result.title)}</h2><strong>Full camp · ${money(result.priceCents)}</strong>
    <p>${escape(result.venue)}<br>${escape(time(result.startTime))} – ${escape(time(result.endTime))} · ${escape(result.timeZone)}</p>
    <ul>${result.dates.map(d=>'<li>'+dateLabel.format(new Date(d+'T12:00:00Z'))+'</li>').join('')}</ul></div>`:'';
  const link=['unavailable','retry','limited'].includes(state)?'':`<a class="cta" href="">${state==='confirmed'?'Register another player':'Back to camp'}</a>`;
  return response(page(club,heading,`<main class="result" data-outcome="${state}">
    <p class="eyebrow">Camp registration</p><h1>${heading}</h1><p>${copy}</p>${summary}${link}</main>`),code);
}

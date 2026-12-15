const {test} = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {provision, api, ok, brand, sessionInput} = require('./starter-fixture.cjs');

function terms(slug) {
  return {
    title:'Summer skills', description:'Fictional skills camp', venue:'West Field',
    timeZone:brand(slug).timeZone, dates:['2030-08-01','2030-08-02'],
    startTime:'09:30', endTime:'11:00', minAge:8, maxAge:11, priceCents:9000, capacity:12
  };
}
const save = (slug, requestId = randomUUID()) => ({requestId,expectedVersion:0,terms:terms(slug)});
const ref = p => ({id:p.id,expectedVersion:p.version});
const command = p => ({...ref(p),requestId:randomUUID()});
const owner = (app, action, input) => api(app, app.owner, action ? 'programmes/' + action : 'programmes', input);
const link = (app, p) => app.origin + '/register/' + p.token;
const get = (app, url, init) => app.fetch(new Request(url, init));

// Preview uses an empty ticket. The only changing part of the public form
// is its signed request ticket, including when staff visit the public URL.
function withoutTicket(html) {
  const field=/<input type="hidden" name="ticket" value="([a-zA-Z0-9._-]+)">/g;
  const values=[...html.matchAll(field)];
  assert.equal(values.length,1);
  return html.replace(field,'<input type="hidden" name="ticket" value="">');
}

async function publicPage(app, p) {
  assert.equal(p.url, link(app,p));
  const before = app.storage.changes();
  const response = await get(app,p.url);
  assert.equal(response.status,200);
  assert.match(response.headers.get('content-type'),/^text\/html\b/i);
  assert.match(response.headers.get('cache-control'),/\bno-store\b/i);
  // Same-origin form submissions need the Origin header. External links must
  // never send the registration URL.
  assert.equal(response.headers.get('referrer-policy'),'same-origin');
  const csp = response.headers.get('content-security-policy');
  for (const directive of ["default-src 'none'","form-action 'self'","frame-ancestors 'none'"]) assert(csp.includes(directive));
  assert.equal(response.headers.get('set-cookie'),null);
  const html = await response.text();
  const head = await get(app,p.url,{method:'HEAD'});
  assert.equal(head.status,200);
  assert.equal(await head.text(),'');
  // Even a signed-in owner opening the parent link must see only the public snapshot.
  const signed = await get(app,p.url,{headers:{Cookie:'__Host-ss_staff='+app.owner.token}});
  assert.equal(signed.status,200);
  assert.equal(withoutTicket(await signed.text()),withoutTicket(html));
  assert.equal(app.storage.changes(),before,'a parent read should not create a record');
  for (const privateValue of [app.env.COACH_OWNER_EMAIL, app.env.COOKIE_KEY, app.env.OWNER_SETUP_HASH,
    app.owner.token, app.owner.csrf, app.token, p.id, 'Private roster marker']) {
    assert(!html.includes(privateValue),'private staff or record information in public HTML');
  }
  assert.doesNotMatch(html,/<script\b|\/workspace\/api\/|__Host-ss_staff|@[\w.-]+\.test/i);
  assert.match(html,/<form\b[^>]*method="post"/i);
  assert.doesNotMatch(html,/\b(?:form)?action\s*=|\bformmethod\s*=/i);
  const fields=[...html.matchAll(/<input\b[^>]*\bname="([^"]+)"[^>]*>/gi)];
  assert.deepEqual(fields.map(field=>field[1]).sort(),['birthDate','consent','email','guardian','player','ticket']);
  const consent=fields.find(field=>field[1]==='consent')[0];
  assert.match(consent,/type="checkbox"/);
  assert.match(consent,/\brequired\b/);
  assert.match(consent,/value="yes"/);
  assert.doesNotMatch(consent,/\bchecked\b/);
  return withoutTicket(html);
}

test('the owner can preview, publish, revise and withdraw one stable public page', async t=>{
  const app = await provision(t,'pine');
  await ok(api(app,app.owner,'sessions/create',{...sessionInput(),title:'Private roster marker'}));
  const {programme:draft} = await ok(owner(app,'save',save('pine')));
  assert.deepEqual(draft.terms,terms('pine'));
  assert.equal(draft.version,1);
  assert.equal(draft.url,null);
  assert.match(draft.token,/^[0-9a-f]{32}$/);
  const url = link(app,draft);
  const closed = await get(app,url);
  assert.equal(closed.status,404);
  const unknown = await get(app,app.origin+'/register/'+'f'.repeat(32));
  assert.equal(unknown.status,404);
  assert.equal(await closed.text(),await unknown.text(),'a draft link cannot disclose the existence of a programme');
  const first = await ok(owner(app,'preview',ref(draft)));
  assert.equal((await get(app,url)).status,404,'preview cannot publish');
  const {programme:live} = await ok(owner(app,'publish',command(draft)));
  assert.equal(live.version,draft.version+1);
  assert.equal(live.publishedVersion,live.version);
  assert.equal(live.url,url);
  const page = await publicPage(app,live);
  assert.equal(page,first.html);
  for (const text of [brand('pine').name, brand('pine').siteUrl, draft.terms.title, draft.terms.description,
    draft.terms.venue, draft.terms.timeZone, ...draft.terms.dates, '9:30 am', '11:00 am', 'Ages 8–11',
    '12 places', 'C$90.00']) assert(page.includes(text),text);
  assert.equal((await owner(app,'preview',ref(draft))).status,409);

  const update = {...command(live),terms:{...live.terms,title:'New skills clinic',description:'Bring a ball & water',priceCents:12345}};
  const {programme:edited} = await ok(owner(app,'save',update));
  assert.equal(edited.version,live.version+1);
  assert.equal(edited.publishedVersion,live.version);
  assert.equal((await owner(app,'save',{...update,requestId:randomUUID()})).status,409);
  const second = await ok(owner(app,'preview',ref(edited)));
  assert(second.html.includes(update.terms.title));
  assert(second.html.includes('Bring a ball &amp; water'));
  assert(second.html.includes('C$123.45'));
  app.restart();
  assert.equal(await publicPage(app,live),page,'an unpublished edit survived a restart without going public');
  const {programme:revised} = await ok(owner(app,'publish',command(edited)));
  assert.equal(revised.url,url);
  assert.equal(await publicPage(app,revised),second.html);
  const {programme:hidden} = await ok(owner(app,'withdraw',command(revised)));
  assert.equal(hidden.url,null);
  assert.equal(hidden.version,revised.version+1);
  app.restart();
  assert.equal((await get(app,url)).status,404);
  assert.deepEqual((await ok(owner(app))).programmes,[hidden]);
  assert.equal((await owner(app,'publish',command(revised))).status,409);
  assert.equal((await get(app,url)).status,404,'a stale command cannot restore a withdrawn page');
  const {programme:restored} = await ok(owner(app,'publish',command(hidden)));
  assert.equal(restored.url,url);
  assert.equal(await publicPage(app,restored),second.html);
});

test('public links and private mutations are confined to the issuing club', async t=>{
  const pine = await provision(t,'pine'), lake = await provision(t,'lake');
  const requestId = randomUUID();
  async function publish(app,slug) {
    const {programme} = await ok(owner(app,'save',save(slug,requestId)));
    return (await ok(owner(app,'publish',command(programme)))).programme;
  }
  const a = await publish(pine,'pine'), b = await publish(lake,'lake');
  assert.notEqual(a.id,b.id);
  assert.notEqual(a.token,b.token);
  for (const [app,other,slug,foreignSlug,own,foreign] of [
    [pine,lake,'pine','lake',a,b], [lake,pine,'lake','pine',b,a]
  ]) {
    const html = await publicPage(app,own);
    assert(html.includes(brand(slug).name));
    assert(!html.includes(brand(foreignSlug).name));
    assert(!html.includes(brand(foreignSlug).siteUrl));
    assert.deepEqual((await ok(owner(app))).programmes.map(p=>p.id),[own.id]);
    const before = app.storage.changes();
    assert.equal((await get(app,foreign.url)).status,404);
    for (const token of [foreign.token, own.id, own.token.slice(1), own.token+'1', 'z'.repeat(32), '0'.repeat(32)]) {
      const response = await get(app,app.origin+'/register/'+token);
      assert.equal(response.status,404);
      assert(!(await response.text()).includes(own.terms.title));
    }
    assert.equal((await get(app,own.url+'?priceCents=1&capacity=10000')).status,404);
    const post = await get(app,own.url,{method:'POST',headers:{Origin:app.origin,'Content-Type':'application/json'},body:JSON.stringify({priceCents:1})});
    assert.equal(post.status,415,'the form cannot accept client pricing or alternate encodings');
    assert.equal((await api(app,other.owner,'programmes')).status,401);
    assert.equal((await api(app,other.owner,'programmes/save',save(slug))).status,403);
    for (const [action,body] of [['preview',ref(foreign)], ['save',{...command(foreign),terms:own.terms}],
      ['publish',command(foreign)], ['withdraw',command(foreign)]]) {
      assert.equal((await owner(app,action,body)).status,404,action);
    }
    assert.equal(app.storage.changes(),before);
    assert.equal(await publicPage(app,own),html);
  }
});

test('programme management requires the owner, trusted origin and CSRF token even for an assigned coach', async t=>{
  const app = await provision(t,'pine');
  const account = {name:'Field Coach',email:'coach@pine.test',role:'coach'};
  await ok(api(app,app.owner,'users/save',account));
  const {session} = await ok(api(app,app.owner,'sessions/create',sessionInput()));
  await ok(api(app,app.owner,'assign',{email:account.email,sessionId:session.id,assigned:true}));
  const coach = app.auth.createVerifiedSession(account.email);
  const {programme} = await ok(owner(app,'save',save('pine')));
  const before = app.storage.changes();
  assert.equal((await app.request('programmes')).status,401);
  assert.equal((await api(app,coach,'programmes')).status,403);
  for (const [action,body] of [['save',save('pine')], ['save',{...command(programme),terms:programme.terms}],
    ['preview',ref(programme)], ['publish',command(programme)], ['withdraw',command(programme)]]) {
    const path = 'programmes/'+action;
    assert.equal((await api(app,coach,path,body)).status,403,action);
    assert.equal((await api(app,app.owner,path,body,{origin:'https://desk.lake.test'})).status,403);
    assert.equal((await api(app,app.owner,path,body,{'X-CSRF-Token':'bad'})).status,403);
  }
  assert.equal(app.storage.changes(),before);
  assert.equal((await get(app,link(app,programme))).status,404);
  assert.deepEqual((await ok(owner(app))).programmes,[programme]);
});

test('invalid terms and client-supplied publication controls cannot create a draft', async t=>{
  const app = await provision(t,'pine');
  const before = app.storage.changes();
  for (const patch of [
    {title:''}, {dates:[]}, {dates:['2030-02-30']}, {dates:['2030-08-01','2030-08-01']},
    {timeZone:'Invalid/Time'}, {endTime:'09:15'}, {minAge:12,maxAge:8},
    {priceCents:-1}, {priceCents:10.1}, {capacity:0}, {capacity:1.5}, {publishedVersion:1}
  ]) {
    const input = save('pine');
    assert.equal((await owner(app,'save',{...input,terms:{...input.terms,...patch}})).status,400,JSON.stringify(patch));
  }
  for (const patch of [{requestId:'bad'}, {token:'0'.repeat(32)}, {url:'https://lake.test/'}, {publishedVersion:1}]) {
    assert.equal((await owner(app,'save',{...save('pine'),...patch})).status,400);
  }
  assert.deepEqual((await ok(owner(app))).programmes,[]);
  assert.equal(app.storage.changes(),before);
});

test('concurrent retries and lost acknowledgements cannot duplicate drafts or roll back publication', async t=>{
  const app = await provision(t,'pine');
  const input = save('pine');
  const [first,second] = await Promise.all([ok(owner(app,'save',input)),ok(owner(app,'save',input))]);
  assert.equal(first.programme.id,second.programme.id);
  assert.equal([first,second].filter(x=>!x.replay).length,1);
  const publish = command(first.programme);
  const publicationAudits = () => app.store.get("SELECT COUNT(*) AS n FROM ol_event WHERE action='programme-published'").n;
  app.storage.failOnce(/INSERT INTO ol_event/);
  assert.equal((await owner(app,'publish',publish)).status,503);
  app.restart();
  assert.equal(publicationAudits(),0);
  assert.equal((await get(app,link(app,first.programme))).status,404);
  assert.deepEqual((await ok(owner(app))).programmes,[first.programme]);
  const {programme:live} = await ok(owner(app,'publish',publish));
  app.restart();
  const before = app.storage.changes();
  assert((await ok(owner(app,'publish',publish))).replay);
  const changed = {...input,terms:{...input.terms,capacity:25}};
  assert.equal((await owner(app,'save',changed)).status,409);
  assert.deepEqual((await ok(owner(app))).programmes,[live]);
  assert.equal(publicationAudits(),1);
  assert.equal(app.storage.changes(),before);
});

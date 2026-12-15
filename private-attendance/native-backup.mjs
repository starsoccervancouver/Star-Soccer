// A complete, authenticated snapshot of one independent academy. The archive
// contains data only. All schema, identifiers and insert statements come from
// the installed application. Credentials always start fresh in the new store.
import {Buffer} from 'node:buffer';
import {createHash,randomBytes} from 'node:crypto';
import {academyIdentity,initializeNativeStarter} from './native-starter.mjs';

const header=Buffer.from('CDESK01');
const limit=4*1024*1024;
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const failure=()=>{throw Error('ACADEMY_BACKUP_REJECTED');};
const required=[
  'ol_import','ol_catalog','ol_record','ol_link','ol_money','ol_issue','ol_finance','ol_quota','ol_event',
  'academy_programmes','academy_programme_versions','academy_programme_sessions',
  'camp_registration_key','camp_families','camp_players','camp_registration_requests','camp_bookings','camp_roster',
  'desk_extra_seats','desk_seat_state','desk_attendance','booking_payments','booking_payment_voids',
  'coach_users','coach_assignments','coach_notes','coach_plans','coach_diagrams','coach_drills','coach_review_snoozes',
  'removed_player_profiles','books_review_decisions','coach_pending_payments','coach_tasks','coach_audit',
  'coach_attendance_saves','coach_attendance_commands','coach_resources','coach_match_analysis','coach_match_log',
  'coach_parent_reports','coach_assessments'
];
const drafts=['camp_confirmation_jobs','camp_confirmation_drafts'];
const excluded=new Set(['staff_passkeys','staff_invites','staff_challenges','staff_sessions','staff_recovery',
  'academy_restore_receipt','academy_backup_status']);
const tableNames=store=>store.all("SELECT name FROM sqlite_master WHERE type='table' AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*'").map(row=>row.name);

export function validBackupKey(key) {
  return typeof key==='string' && /^[A-Za-z0-9_-]{43}$/.test(key) && new Set(key).size>=16 &&
    Buffer.from(key,'base64url').toString('base64url')===key;
}
function cipherKey(key) {
  if(!validBackupKey(key))failure();
  return crypto.subtle.importKey('raw',Buffer.from(key,'base64url'),'AES-GCM',false,['encrypt','decrypt']);
}
function algorithm(iv,base) {
  return {name:'AES-GCM',iv,tagLength:128,additionalData:Buffer.concat([header,Buffer.from(base)])};
}

function layout(store) {
  const found=tableNames(store).filter(n=>!excluded.has(n));
  const names=found.includes(drafts[0])?[...required,...drafts]:required;
  if(found.length!==names.length || !names.every(n=>found.includes(n)))failure();
  return names.map(name=>({name,columns:store.all('PRAGMA table_info('+name+')').map(c=>c.name)}));
}
function validateRecords(store,hasDrafts) {
  if(store.get('PRAGMA foreign_key_check'))failure();
  const bad=sql=>!!store.get('SELECT 1 FROM '+sql+' LIMIT 1');
  if(bad(`camp_registration_requests q LEFT JOIN ol_event e ON e.key='registration:'||q.id
       WHERE e.record IS NULL OR e.record<>q.id OR NOT EXISTS(SELECT 1 FROM camp_registration_key WHERE id=1)`))failure();
  // Saving a total without the corresponding retry history could make a
  // replay indistinguishable from another real payment.
  for(const [action,table,column] of [['payment-recorded','booking_payments','id'],
                                      ['payment-voided','booking_payment_voids','payment']]){
    const {ok}=store.get(`SELECT COUNT(*)=(SELECT COUNT(*) FROM ${table})
        AND COUNT(DISTINCT p.${column})=COUNT(*) AS ok
      FROM ol_event e LEFT JOIN ${table} p ON p.${column}=e.record AND p.booking=json_extract(e.payload,'$.bookingId')
      WHERE e.action=? AND e.key GLOB 'payment:*'`,action);
    if(!ok)failure();
  }
  if(bad(`camp_bookings b
      JOIN camp_registration_requests q ON q.id=b.request
      JOIN academy_programme_versions v ON v.programme=q.programme AND v.version=q.version
      WHERE q.status<>'confirmed' OR b.programme<>q.programme OR b.price_cents<>json_extract(v.terms,'$.priceCents')
      OR (SELECT COUNT(*) FROM camp_roster c WHERE c.booking=b.id)<>json_array_length(v.terms,'$.dates')`) ||
    bad(`camp_registration_requests q LEFT JOIN camp_bookings b ON b.request=q.id
      WHERE q.status='confirmed' AND b.id IS NULL`) ||
    bad(`camp_roster c JOIN camp_bookings b ON b.id=c.booking JOIN academy_programme_sessions s ON s.record=c.record
      WHERE b.programme<>s.programme OR s.slot IS NULL`) ||
    bad(`booking_payment_voids x JOIN booking_payments p ON p.id=x.payment WHERE x.booking<>p.booking`) ||
    bad(`booking_payments p JOIN camp_bookings b ON b.id=p.booking
      LEFT JOIN booking_payment_voids x ON x.payment=p.id WHERE x.payment IS NULL
      GROUP BY b.id HAVING SUM(p.amount_cents)>b.price_cents`) ||
    bad(`desk_attendance a WHERE NOT EXISTS(
        SELECT 1 FROM camp_roster c JOIN camp_bookings b ON b.id=c.booking JOIN ol_record r ON r.id=c.record
        WHERE c.id=a.attendance_id AND b.player=a.player_id AND r.source_id=a.session_id)
      AND NOT EXISTS(SELECT 1 FROM desk_extra_seats s JOIN ol_record r ON r.id=s.record
        WHERE s.id=a.attendance_id AND s.player=a.player_id AND r.source_id=a.session_id)`))failure();
  if(hasDrafts && bad(`camp_confirmation_jobs j JOIN camp_bookings b ON b.id=j.booking
      LEFT JOIN camp_confirmation_drafts d ON d.booking=j.booking
      WHERE j.request<>b.request OR j.programme<>b.programme OR (j.status='draft' AND d.booking IS NULL)`))failure();
  // A pending job with an existing draft is valid after an interrupted acknowledgement.
}

function capture(store,createdAt) {
  const tables=layout(store);
  validateRecords(store,tables.length>required.length);
  let remaining=limit;
  for(const t of tables) {
    // Keep the order of receipts and versions. Avoid unbounded reads before
    // checking the size. A large snapshot is refused, never truncated.
    t.rows=[];
    let cursor=0;
    for(;;) {
      const rows=store.all('SELECT rowid AS snapshot_row,* FROM '+t.name+' WHERE rowid>? ORDER BY rowid LIMIT 64',cursor);
      for(const row of rows){
        cursor=row.snapshot_row;
        const values=t.columns.map(c=>row[c]);
        if(!values.every(value=>value===null||typeof value==='string'||Number.isSafeInteger(value)))failure();
        remaining-=Buffer.byteLength(JSON.stringify(values))+1;
        if(remaining<0)failure();
        t.rows.push(values);
      }
      if(rows.length<64)break;
    }
    if(t.rows.length!==store.get('SELECT COUNT(*) AS n FROM '+t.name).n)failure();
  }
  const base=store.get('SELECT base FROM ol_import')?.base;
  if(!/^native:[0-9a-f]{64}$/.test(base))failure();
  const plain=Buffer.from(JSON.stringify({createdAt,tables}));
  if(plain.length+header.length+12+16>limit)failure();
  return {plain,base};
}
export async function createBackup({store,key,createdAt=new Date().toISOString()}) {
  const secret=await cipherKey(key);
  const {plain,base}=store.transaction(()=>capture(store,createdAt));
  const iv=randomBytes(12);
  const encrypted=await crypto.subtle.encrypt(algorithm(iv,base),secret,plain);
  return Buffer.concat([header,iv,Buffer.from(encrypted)]);
}

// The same authenticated decoder is used for both upload verification and
// recovery. No stored SQL, staffing credentials or object metadata are trusted.
export async function decodeBackup(data,key,base) {
  if(data.length<header.length+29 || data.length>limit || !data.subarray(0,header.length).equals(header))failure();
  const offset=header.length+12;
  const secret=await cipherKey(key);
  const clear=await crypto.subtle.decrypt(algorithm(data.subarray(header.length,offset),base),
    secret,data.subarray(offset));
  const snapshot=JSON.parse(Buffer.from(clear).toString('utf8'));
  if(!Array.isArray(snapshot.tables) || !Number.isFinite(Date.parse(snapshot.createdAt)))failure();
  return snapshot;
}

async function readArchive(request) {
  if(!request.body || Number(request.headers.get('content-length'))>limit)failure();
  const reader=request.body.getReader(),chunks=[];
  let size=0;
  for(;;) {
    const {value,done}=await reader.read();
    if(done)break;
    size+=value.byteLength;
    if(size>limit){await reader.cancel();failure();}
    chunks.push(value);
  }
  const data=Buffer.concat(chunks);
  if(data.length<header.length+29 || !data.subarray(0,header.length).equals(header))failure();
  return data;
}

// An installation receipt lives only in the destination. Replaying the same
// upload after losing the response cannot reimport the records.
function install(store,config,club,snapshot,digest,until) {
  return store.transaction(()=>{
    if(Date.now()>=until)failure();
    const existing=tableNames(store);
    if(existing.length){
      // Once the installation has opened for owner setup the restore window
      // is permanently closed, even for the original file.
      if(!existing.includes('academy_restore_receipt') || existing.includes('staff_passkeys'))failure();
      const receipt=store.get('SELECT * FROM academy_restore_receipt');
      if(receipt?.digest!==digest || receipt.base!==academyIdentity(config))failure();
      return {restored:true,replay:true};
    }
    const {tables,createdAt}=snapshot;
    if(!Array.isArray(tables) || !Number.isFinite(Date.parse(createdAt)))failure();
    const hasDrafts=tables.length===required.length+drafts.length;
    if(!hasDrafts && tables.length!==required.length)failure();
    // Reuse the starter's own schema inside this one synchronous transaction.
    const tx={...store,transaction:fn=>fn()};
    initializeNativeStarter({...config,store:tx,confirmationClub:hasDrafts?club:null});
    const expected=layout(store);
    const original=store.get('SELECT hash,base,schema_json FROM ol_import');
    const catalog=store.get('SELECT * FROM ol_catalog');
    // These are the three seed rows in a newly initialized installation.
    for(const name of ['coach_users','ol_catalog','ol_import'])store.run('DELETE FROM '+name);
    for(const [i,{name,columns}] of expected.entries()){
      const table=tables[i];
      if(table.name!==name || !Array.isArray(table.rows) || JSON.stringify(columns)!==JSON.stringify(table.columns))failure();
      const insert='INSERT INTO '+name+' VALUES('+columns.map(()=>'?').join(',')+')';
      for(const values of table.rows){
        if(!Array.isArray(values) || values.length!==columns.length ||
            !values.every(v=>v===null || typeof v==='string' || Number.isSafeInteger(v)))failure();
        store.run(insert,...values);
      }
    }
    const owners=store.all("SELECT email,active FROM coach_users WHERE role='owner'");
    if(owners.length!==1 || owners[0].email!==config.ownerEmail || owners[0].active!==1 ||
      JSON.stringify(store.all('SELECT hash,base,schema_json FROM ol_import'))!==JSON.stringify([original]) ||
      JSON.stringify(store.all('SELECT * FROM ol_catalog'))!==JSON.stringify([catalog]))failure();
    // Verify every persisted value, order and count, including original request
    // identities and pending work. Any mismatch rolls the entire install back.
    if(!capture(store,createdAt).plain.equals(Buffer.from(JSON.stringify(snapshot))))failure();
    store.run('CREATE TABLE academy_restore_receipt(digest TEXT PRIMARY KEY,base TEXT NOT NULL,created TEXT NOT NULL)');
    store.run('INSERT INTO academy_restore_receipt VALUES(?,?,?)',digest,original.base,createdAt);
    return {restored:true,replay:false};
  });
}

export function restoreHandler({store,identity,club,env,checkSetup,readPinned}) {
  return async request=>{
    const response=(status,body)=>Response.json(body,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
    if(new URL(request.url).pathname!=='/workspace/api/recovery/restore')return response(503,{error:'RESTORE_MODE'});
    try{
      const pin=env.RESTORE_SHA256,until=Number(env.RESTORE_UNTIL);
      if(request.method!=='POST'||request.headers.get('origin')!==identity.origin ||
         request.headers.get('content-type')!=='application/octet-stream' ||
         !/^[a-f0-9]{64}$/.test(pin||'') || !Number.isSafeInteger(until) || until<=Date.now() ||
         until>Date.now()+1800000 || env.ACADEMY_BACKUP_KEY===env.COOKIE_KEY)failure();
      checkSetup();
      // An operator may pin one object in recovery configuration. No caller
      // can select a bucket, supply a URL, or replace that file with a POST.
      const remote=env.RESTORE_OBJECT!==undefined;
      if(remote){
        // In this mode the caller does not need to possess the file. Require
        // a separate, short-lived operator credential before even reading R2.
        const token=/^Bearer ([\w-]{43})$/.exec(request.headers.get('authorization')||'')?.[1];
        if(!readPinned || !validBackupKey(token) || token===env.ACADEMY_BACKUP_KEY || token===env.COOKIE_KEY ||
           hash(token)!==env.RESTORE_AUTH_HASH || env.RESTORE_AUTH_HASH===env.OWNER_SETUP_HASH ||
           (request.body && (await request.body.getReader().read()).done!==true))failure();
      }else if(env.RESTORE_AUTH_HASH!==undefined)failure();
      const data=remote?await readPinned():await readArchive(request);
      if(hash(data)!==pin)failure();
      const snapshot=await decodeBackup(data,env.ACADEMY_BACKUP_KEY,academyIdentity(identity));
      checkSetup();
      return response(200,install(store,identity,club,snapshot,pin,until));
    }catch{
      return response(409,{error:'RESTORE_REJECTED'});
    }
  };
}

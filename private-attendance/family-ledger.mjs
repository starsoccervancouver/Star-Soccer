import {paymentCredit} from './payment-credit.mjs';
import {notesFromRow,parentNoteField} from './parent-email-notes.mjs';
import {bookingAmounts,bookingTermsFields} from './booking-display.mjs';
// The ledger is read on demand after the staff permission check. Monetary totals
// come from the ledger's reconciliation fields, including sibling allocations.
const recordId = /^rec[A-Za-z0-9]{14}$/;
const directoryPlayerFields = ['Family', 'Player', 'Player status'];
const profileFields = ['Family', 'Guardian name', 'Email', 'Phone', 'Players',
  'Balance CAD', 'Balance status', 'Due now total CAD', 'Verified family receipts CAD', 'Unpriced bookings','Payments'];
const familyFields = [...profileFields, 'Website Registrations', 'Bookings','Email Intake'];
const linkedFields = {
  intake: ['Kind','Review',parentNoteField],
  players: ['Player','Verified applied total CAD','Outstanding CAD','Payment status'],
  registrations: ['Received at','Booking','Source Gmail ID','Reference', 'Child', 'Weekday', 'Requested option', 'Next session date', 'Status', 'Registration kind', 'Processing notes'],
  bookings: ['Source booking ID', 'Booking reference', 'Booking type', 'Booking status', 'Start date', 'Covered dates', 'Charge CAD', 'Charge review', 'Billing basis', 'Verified applied CAD', 'Balance CAD', 'Due now CAD', 'Payment attention', 'Player', ...bookingTermsFields],
  payments: ['Payment Allocations','Evidence reference','Payment reference', 'Payment date', 'Method', 'Direction', 'Verification', 'Amount CAD','Credit owner','Training portion CAD','Thank-you gift CAD']
};
const money = value => Number.isFinite(value) ? value : null;
const balanceFields = ['Balance CAD','Due now total CAD','Verified family receipts CAD'];
const balancesOf = fields => ({
  balance:money(fields[balanceFields[0]]),dueNow:money(fields[balanceFields[1]]),verifiedReceipts:money(fields[balanceFields[2]])
});
function familyName(fields, players) {
  const guardian = fields['Guardian name']?.trim();
  const child = players.find(player => player.name)?.name;
  return [guardian, child].filter(Boolean).join(' / ') || fields.Family || 'Unnamed family';
}
function activeNamedPlayer(fields) {
  return fields['Player status'] !== 'Inactive' && typeof fields.Player === 'string' && fields.Player.trim().length > 0;
}
const playerLinks = fields => Array.isArray(fields.Players) ? fields.Players : [];

export function createFamilyLedger(read, {clock = Date.now, readDirectoryPlayers} = {}) {
  let recentDirectory;
  async function related(table, ids, familyId) {
    if (ids === undefined) return [];
    if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string' || !recordId.test(id))) throw Error('INVALID_FAMILY_LINK');
    const results = [];
    const unique = [...new Set(ids)];
    // Up to one 100-record Airtable page per bounded list of validated IDs.
    const pageSize = 100;
    for (let offset = 0; offset < unique.length; offset += pageSize) {
      const batch = unique.slice(offset, offset + pageSize);
      const rows = await read(table, ['Family', ...linkedFields[table]], batch);
      const returned = new Set(rows.map(row => row.id));
      if (rows.length !== batch.length || batch.some(id => !returned.has(id)) || rows.some(row => row.fields.Family?.length !== 1 || row.fields.Family[0] !== familyId)) {
        throw Error('INCONSISTENT_FAMILY_LINK');
      }
      results.push(...rows);
    }
    return results;
  }
  async function missingParentPlayers(families, cache) {
    if (cache.players) return cache.players;
    const ids = [...new Set(families.filter(({fields}) => !fields['Guardian name']?.trim())
      .flatMap(({fields}) => playerLinks(fields)).filter(id => typeof id === 'string' && recordId.test(id)))];
    if(readDirectoryPlayers)return readDirectoryPlayers(directoryPlayerFields,ids);
    // One filtered lookup normally covers both children of unnamed families and players without a family record.
    const conditions = ['NOT({Family})', ...ids.slice(0, 100).map(id => "RECORD_ID()='" + id + "'")];
    const formula = ids.length ? 'OR(' + conditions.join(',') + ')' : conditions[0];
    const players = [...await read('players', directoryPlayerFields, null, formula)];
    for (let offset = 100; offset < ids.length; offset += 100) {
      players.push(...await read('players', directoryPlayerFields, ids.slice(offset, offset + 100)));
    }
    return players;
  }
  async function readDirectory(cache, includePlayerLinks) {
    cache.families ??= read('families', ['Guardian name', 'Players']);
    if (includePlayerLinks) cache.players ??= read('players', directoryPlayerFields);
    const [rows, allPlayers] = await Promise.all([cache.families, includePlayerLinks ? cache.players : null]);
    const players = allPlayers ?? await missingParentPlayers(rows, cache);
    const byId = new Map(players.filter(({id}) => recordId.test(id)).map(player => [player.id, player.fields]));
    const cards = rows.filter(({id}) => recordId.test(id)).map(({id, fields}) => {
      const guardian = fields['Guardian name']?.trim();
      if (guardian && !includePlayerLinks) return {id, name:guardian};
      const playerIds = [...new Set(playerLinks(fields))].filter(playerId => {
        const parents = byId.get(playerId)?.Family;
        return parents?.length === 1 && parents[0] === id;
      });
      const name = guardian || playerIds.map(key => byId.get(key).Player).filter(name => typeof name === 'string')
        .map(name => name.trim()).filter(Boolean).join(', ') || 'Parent name unavailable';
      return {id, name, ...(!guardian && {needsParentName:true}), ...(includePlayerLinks && {playerIds})};
    });
    const claimed = new Set(rows.flatMap(({fields}) => playerLinks(fields)));
    for (const [id, fields] of byId) {
      if (claimed.has(id) || !(fields.Family == null || (Array.isArray(fields.Family) && !fields.Family.length)) || !activeNamedPlayer(fields)) continue;
      cards.push({id, name:fields.Player.trim(), unlinkedPlayer:true, needsParentName:true, ...(includePlayerLinks && {playerIds:[id]})});
    }
    return cards.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }
  return {
    async linkOptions() {
      const rows = await read('families', ['Guardian name','Family','Email','Phone']);
      const options = rows.filter(row => recordId.test(row.id)).map(({id,fields}) => {
        const [guardian,label,email,phone] = ['Guardian name','Family','Email','Phone'].map(key => fields[key]?.trim() || '');
        const name = guardian || label || email || phone || 'Unnamed family';
        const hint = [...new Set([label,email,phone])].filter(value => value && value !== name).join(' · ');
        return {id,name,hint};
      });
      const byName = Map.groupBy(options, option => option.name.toLocaleLowerCase('en-CA'));
      for (const group of byName.values()) {
        if (group.length === 1) { delete group[0].hint; continue; }
        for (const matches of Map.groupBy(group, option => option.hint.toLocaleLowerCase('en-CA')).values()) {
          for (const option of matches) {
            if (!option.hint || matches.length > 1) option.hint = [option.hint,option.id].filter(Boolean).join(' · ');
          }
        }
      }
      return options.sort((a,b) => a.name.localeCompare(b.name) || (a.hint || '').localeCompare(b.hint || '') || a.id.localeCompare(b.id));
    },
    async paidPlayerBookings(playerId) {
      if (!recordId.test(playerId)) throw Error('INVALID_PLAYER');
      const [player] = await read('players', ['Bookings'], [playerId]);
      if (player?.id !== playerId) throw Error('PLAYER_NOT_FOUND');
      const ids = [...new Set(player.fields.Bookings || [])];
      const result = [];
      for (let offset = 0; offset < ids.length; offset += 100) {
        const batch = ids.slice(offset, offset + 100);
        if (!batch.every(id => recordId.test(id))) throw Error('INVALID_BOOKING_LINK');
        const rows = await read('bookings', ['Player','Booking reference','Booking type','Covered dates','Start date','Verified applied CAD','Balance CAD'], batch);
        const byId = new Map(rows.map(row => [row.id, row.fields]));
        for (const id of batch) {
          const b = byId.get(id);
          if (!b?.Player?.includes(playerId)) throw Error('INCONSISTENT_BOOKING_LINK');
          const applied = b['Verified applied CAD'];
          if (Number.isFinite(applied) && applied > 0 && Number.isFinite(b['Balance CAD']) && b['Balance CAD'] <= 0)
            result.push({reference:b['Booking reference'],type:b['Booking type'],dates:b['Covered dates'] || b['Start date'],applied, shared:b.Player.length > 1});
        }
      }
      return result;
    },
    async familyLabels(ids) {
      const labels = new Map();
      if (ids.some(id => !recordId.test(id))) throw Error('INVALID_FAMILY');
      for (let offset = 0; offset < ids.length; offset += 100) {
        const rows = await read('families', ['Family', 'Guardian name'], ids.slice(offset, offset + 100));
        for (const {id, fields} of rows) labels.set(id, fields['Guardian name'] || fields.Family || '');
      }
      return labels;
    },
    async registeredPlayers() {
      const players = await read('players', ['Player', 'Family', 'Player status']);
      return players.filter(({fields}) => activeNamedPlayer(fields) && !/\(name pending\)/i.test(fields.Player))
        .map(({id, fields}) => {
          const player = {id, name:fields.Player, familyId:null}, links = fields.Family;
          if (links == null || Array.isArray(links) && !links.length) return player;
          if (Array.isArray(links) && links.length === 1 && typeof links[0] === 'string' && recordId.test(links[0])) {
            player.familyId = links[0];
          } else player.familyLinkUnavailable = true;
          return player;
        });
    },
    async balances() {
      return (await read('families',balanceFields)).map(({id,fields}) => ({familyId:id,...balancesOf(fields)}));
    },
    async parentContact(playerId, includeEmail) {
      if (!recordId.test(playerId)) throw Error('INVALID_PLAYER');
      const [player] = await read('players', ['Family','Player status'], [playerId]);
      const links = player?.fields.Family;
      if (player?.id !== playerId || player.fields['Player status']==='Inactive' || links?.length !== 1 || !recordId.test(links[0])) return null;
      const fields = includeEmail ? ['Phone','Email'] : ['Phone'];
      const [family] = await read('families', fields, links);
      if (family?.id !== links[0]) return null;
      return {phone:family.fields.Phone || null, ...(includeEmail ? {email:family.fields.Email || null} : {})};
    },
    async reportRecipient(playerId) {
      if (!recordId.test(playerId)) throw Error('INVALID_PLAYER');
      const players = await read('players', ['Player','Player status','Family'], [playerId]);
      const player = players[0], links = player?.fields?.Family;
      if (players.length !== 1 || player.id !== playerId || !activeNamedPlayer(player.fields) ||
          /\(name pending\)/i.test(player.fields.Player) || !Array.isArray(links) || links.length !== 1 || !recordId.test(links[0])) return null;
      const families = await read('families', ['Players','Guardian name','Email'], links);
      const family = families[0];
      if (families.length !== 1 || family.id !== links[0] || !playerLinks(family.fields).includes(playerId)) return null;
      const recipient = typeof family.fields.Email === 'string' ? family.fields.Email.trim().toLowerCase() : '';
      if (recipient.length > 254 || !/^[\w.!#$%&'*+\/=?^`{|}~-]+@[\w.-]+\.[a-z]{2,63}$/i.test(recipient)) return null;
      return {familyId:family.id, playerName:player.fields.Player.trim(), recipient,
        guardianName:typeof family.fields['Guardian name'] === 'string' ? family.fields['Guardian name'].trim() : ''};
    },
    invalidateDirectory() {
      recentDirectory = undefined;
    },
    async directory({reuseRecent = false, includePlayerLinks = true} = {}) {
      if (!reuseRecent) return readDirectory({}, includePlayerLinks);
      const now = clock();
      if (!recentDirectory || now >= recentDirectory.expires) recentDirectory = {expires: now + 30000};
      const cache = recentDirectory, view = includePlayerLinks ? 'linked' : 'names';
      cache[view] ??= readDirectory(cache, includePlayerLinks);
      try { return await cache[view]; }
      catch (error) {
        if (recentDirectory === cache) recentDirectory = undefined;
        throw error;
      }
    },
    async detail(id, {history = true} = {}) {
      if (!recordId.test(id)) throw Error('INVALID_FAMILY');
      const [row] = await read('families', history ? familyFields : profileFields, [id]);
      if (!row || row.id !== id) return null;
      const f = row.fields;
      const players = await related('players', f.Players, id);
      const names = new Map(players.map(row => [row.id, row.fields]));
      const playerProfiles = [...new Set(f.Players || [])].map(id => {
        const p=names.get(id);
        return {id,name:p.Player,applied:money(p['Verified applied total CAD']),dueNow:money(p['Outstanding CAD']),paymentStatus:p['Payment status']};
      });
      const profile = {
        name: familyName(f, playerProfiles), guardian: f['Guardian name'], email: f.Email, phone: f.Phone,
        players: playerProfiles.map(player => player.name), playerProfiles, ...balancesOf(f), balanceStatus: f['Balance status'], unpricedBookings: f['Unpriced bookings']
      };
      const paymentsForCredits=await related('payments',f.Payments,id);
      const creditAllocationIds=[...new Set(paymentsForCredits.flatMap(p=>p.fields['Payment Allocations']||[]))];
      const creditRows=[];
      for(let i=0;i<creditAllocationIds.length;i+=100)
        creditRows.push(...await read('allocations',['Payment','Applied CAD','Review status'],creditAllocationIds.slice(i,i+100)));
      for(const payment of paymentsForCredits){
        const p=payment.fields,owner=p['Credit owner']?.length===1?p['Credit owner'][0]:null;
        const player=playerProfiles.find(x=>x.id===owner);
        if(!player)continue;
        const ids=p['Payment Allocations']||[];
        const remaining=paymentCredit(p,creditRows.filter(r=>ids.includes(r.id)),id,owner,payment.id);
        if(remaining>0)player.credit=Math.round(((player.credit||0)+remaining)*100)/100;
      }
      if (!history) return profile;
      const today = new Intl.DateTimeFormat('en-CA', {timeZone:'America/Vancouver',year:'numeric',month:'2-digit',day:'2-digit'}).format(clock());
      const registrations = await related('registrations', f['Website Registrations'], id);
      const bookings = await related('bookings', f.Bookings, id);
      const payments = paymentsForCredits;
      const timeline=[];
      const seenNotes=new Set();
      for(const {fields:email} of await related('intake',f['Email Intake'],id)){
        if(['Ignore','Duplicate'].includes(email.Review))continue;
        for(const note of notesFromRow(email[parentNoteField])){
          if(seenNotes.has(note.message))continue;
          seenNotes.add(note.message);
          timeline.push({kind:'Parent note',date:note.date,title:note.text,details:[],message:note.message});
        }
      }
      const messageId=value=>/^[0-9a-f]{12,32}$/i.test(value||'')?value:null;
      const byBooking=new Map();
      for(const {fields:r} of registrations){
        timeline.push({kind:'Registration',date:r['Received at'],title:[r.Child,r['Requested option']||r['Registration kind']].filter(Boolean).join(' · '),details:[r.Status],message:messageId(r['Source Gmail ID'])});
      }
      for(const {id:key,fields:b} of bookings){
        const regs=registrations.filter(({fields:r})=>r.Booking?.includes(key));
        const players=(b.Player||[]).map(k=>names.get(k)?.Player).filter(Boolean).join(', ')||
          (/^past-session-receipt:rec[A-Za-z0-9]{14}$/.test(b['Source booking ID']||'')?'Past Session':'Player not linked');
        const program=[...new Set(regs.map(({fields:r})=>r['Requested option']).filter(Boolean))].join(', ')||b['Booking type'];
        const title=[players,program,b['Booking reference']].filter(Boolean).join(' · ');
        byBooking.set(key,title);
        timeline.push({kind:'Booking',date:b['Start date'],title,details:[b['Covered dates'],b['Booking status']],message:regs.length===1?messageId(regs[0].fields['Source Gmail ID']):null});
      }
      const allocationIds=[...new Set(payments.flatMap(p=>p.fields['Payment Allocations']||[]))];
      if(allocationIds.some(key=>!recordId.test(key)))throw Error('INVALID_ALLOCATION_LINK');
      const allocations=new Map();
      for(let i=0;i<allocationIds.length;i+=100){
        for(const row of await read('allocations',['Payment','Booking','Applied CAD','Review status'],allocationIds.slice(i,i+100)))allocations.set(row.id,row.fields);
      }
      const cad=n=>Number.isFinite(n)?new Intl.NumberFormat('en-CA',{style:'currency',currency:'CAD'}).format(n):'Amount unavailable';
      for(const {id:key,fields:p} of payments){
        const details=[p.Direction,p.Verification];
        const links=p['Payment Allocations']||[];
        if(!links.length)details.push('No booking allocation recorded');
        for(const link of links){
          const a=allocations.get(link);
          if(a?.Payment?.length!==1||a.Payment[0]!==key||a.Booking?.length!==1||!byBooking.has(a.Booking[0])||a['Review status']!=='Verified allocation'){
            details.push('Allocation needs review');continue;
          }
          details.push(cad(a['Applied CAD'])+' applied to '+byBooking.get(a.Booking[0]));
        }
        const ids=[...new Set(Array.from((p['Evidence reference']||'').matchAll(/\bGmail ([0-9a-f]{12,32})\b/gi),m=>m[1]))];
        timeline.push({kind:'Payment',date:p['Payment date'],title:[cad(p['Amount CAD']),p.Method,p['Payment reference']].filter(Boolean).join(' · '),details,message:ids.length===1?ids[0]:null});
      }
      timeline.sort((a,b)=>(b.date||'').localeCompare(a.date||''));
      return {
        ...profile, timeline,
        registrations: registrations.map(({fields: r}) => ({reference: r.Reference, child: r.Child, program: r['Requested option'] || r['Registration kind'], weekday: r.Weekday, date: r['Next session date'], status: r.Status==='Processing'&&r['Processing notes']?.startsWith('Pending owner confirmation.')?'Pending confirmation':r.Status})),
        bookings: bookings.map(({fields: b}) => ({reference: b['Booking reference'], playerIds: b.Player || [], players: (b.Player || []).map(id => names.get(id)?.Player).filter(Boolean),
          type: b['Booking type'], status: b['Booking status'], dates: b['Covered dates'] || b['Start date'], ...bookingAmounts(b, today)})),
        payments: payments.map(({fields: p}) => ({reference: p['Payment reference'], date: p['Payment date'], method: p.Method, direction: p.Direction, verification: p.Verification, amount: money(p['Amount CAD'])}))
      };
    }
  };
}

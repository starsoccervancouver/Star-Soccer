export function identifyCreditOwner({family, players, namedPlayer, bookingPlayer}) {
 const familyId=family.id, members=(family.fields.Players||[]).filter(id=>
  players.some(p=>p.id===id&&p.fields.Family?.length===1&&p.fields.Family[0]===familyId));
 const unique=[...new Set(members)];
 if(unique.length!==(family.fields.Players||[]).length)return null;
 if(namedPlayer)return unique.includes(namedPlayer)&&(!bookingPlayer||bookingPlayer===namedPlayer)?namedPlayer:null;
 return unique.length===1&&(!bookingPlayer||bookingPlayer===unique[0])?unique[0]:null;
}

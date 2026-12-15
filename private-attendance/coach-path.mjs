export function validateCoachPath(value='/workspace'){
 if(typeof value!=='string'||!/^\/[a-z][a-z0-9-]{0,40}$/.test(value))throw Error('INVALID_COACH_PATH');
 return value;
}
export function normalizeCoachPath(path,basePath){
 return path===basePath||path.startsWith(basePath+'/')?'/workspace'+path.slice(basePath.length):null;
}
// Only a Coach Desk fragment can follow the configured local entry path after sign-in.
export function coachReturnFragment(value){
 if(typeof value==='string'&&/^#view=reports&filter=(?:(?:inquiries|registrations|payments|other)&item=[\w-]{43}|inquiries&item=[a-f0-9]{10,32})$/.test(value))return value;
 if(typeof value==='string'&&/^#view=profiles&player=rec[A-Za-z0-9]{14}$/.test(value))return value;
 if(typeof value==='string'&&/^#view=ledger&record=[a-f0-9]{32}$/.test(value))return value;
 if(typeof value==='string'&&/^#view=ledger&booking=rec[A-Za-z0-9]{14}$/.test(value))return value;
 if(typeof value==='string'&&/^#view=families&family=rec[A-Za-z0-9]{14}&field=(email|phone|name)$/.test(value))return value;
 if(typeof value==='string'&&/^#view=plan&session=rec[A-Za-z0-9]{14}&section=attendance&seat=rec[A-Za-z0-9]{14}$/.test(value))return value;
 if(typeof value==='string'&&/^#view=books&balance=(family|player)-rec[A-Za-z0-9]{14}&receipt=rec[A-Za-z0-9]{14}$/.test(value))return value;
 return typeof value==='string'&&value.length<=180&&/^#view=(?:home|plan|profiles|families|books|ledger|reports|library|coaches|settings|team|activity|legacy)(?:&(?:family|balance|session|section|filter)=[A-Za-z0-9-]+){0,3}$/.test(value)?value:'';
}

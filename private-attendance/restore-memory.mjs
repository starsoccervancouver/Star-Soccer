// This adapter has no file, storage binding or production connection argument.
// Every call owns an empty ephemeral database, including failed attempts.
export async function withMemoryDatabase(SQL, verify){
 const sqlite=new SQL.Database(),statements=new Map();
 const statement=sql=>{
  if(!statements.has(sql))statements.set(sql,sqlite.prepare(sql));
  return statements.get(sql);
 };
 function query(sql,params,first){
  const stmt=statement(sql),rows=[];
  try{
   stmt.bind(params);
   while(stmt.step()){
    const row=stmt.getAsObject();
    if(first)return row;
    rows.push(row);
   }
   return first?undefined:rows;
  }finally{stmt.reset();}
 }
 try{
  sqlite.run('PRAGMA foreign_keys=ON');
  sqlite.run('PRAGMA temp_store=MEMORY');
  return await verify({
   get:(sql,...p)=>query(sql,p,true),
   all:(sql,...p)=>query(sql,p,false),
   run(sql,...p){
    if(!p.length)return void sqlite.run(sql);
    const stmt=statement(sql);
    try{stmt.bind(p);stmt.step();return {changes:sqlite.getRowsModified()};}
    finally{stmt.reset();}
   },
   transaction(fn){
    sqlite.run('BEGIN IMMEDIATE');
    try{
     const result=fn();
     if(result?.then)throw Error('Expected synchronous restore');
     sqlite.run('COMMIT');return result;
    }catch(err){sqlite.run('ROLLBACK');throw err;}
   }
  });
 }finally{sqlite.close();}
}

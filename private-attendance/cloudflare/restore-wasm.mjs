import initSQLite from './sqlite.generated.mjs';
import wasm from 'sql.js/dist/sql-wasm-browser.wasm';
import {withMemoryDatabase} from '../restore-memory.mjs';

export async function inMemoryRestore(verify){
 const SQL=await initSQLite({
  instantiateWasm(imports,receive){
   const instance=new WebAssembly.Instance(wasm,imports);
   receive(instance,wasm);
   return instance.exports;
  },
  printErr:()=>{},print:()=>{}
 });
 return withMemoryDatabase(SQL,verify);
}

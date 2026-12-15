// Isolated object store for node:test. The workerd suite uses the real
// Miniflare R2 binding. No user bucket names, credentials or network calls.
const {createHash}=require('node:crypto');
const copyBuffer=value=>Uint8Array.from(value).buffer;

function testBucket(base) {
  const objects=new Map();
  const metadata=({key,size,etag,httpEtag,uploaded,checksums,customMetadata,httpMetadata})=>
    structuredClone({key,size,etag,httpEtag,uploaded,checksums,customMetadata,httpMetadata});
  function write(key,bytes,{sha256,customMetadata={},httpMetadata={}}={}){
    const digest=createHash('sha256').update(bytes).digest();
    if(sha256!==undefined){
      const expected=typeof sha256==='string'?Buffer.from(sha256,'hex'):Buffer.from(sha256);
      if(!digest.equals(expected))throw Error('Unexpected object checksum');
    }
    const entry={key,bytes,size:bytes.length,etag:digest.toString('hex').slice(0,32),
      uploaded:new Date(),checksums:{sha256:copyBuffer(digest)},
      customMetadata:structuredClone(customMetadata),httpMetadata:structuredClone(httpMetadata),
      async arrayBuffer(){ return copyBuffer(this.bytes); },
      async text(){ return this.bytes.toString('utf8'); }};
    entry.httpEtag='"'+entry.etag+'"';
    objects.set(key,entry);
    return metadata(entry);
  }
  if(base!==undefined)write('academy-binding-v1',Buffer.from(base));
  return {
    objects,
    async put(key,value,options={}){
      const bytes=Buffer.from(await new Response(value).arrayBuffer());
      const {onlyIf}=options;
      const avoid=onlyIf instanceof Headers?onlyIf.get('If-None-Match'):onlyIf?.etagDoesNotMatch;
      const match=onlyIf instanceof Headers?onlyIf.get('If-Match'):onlyIf?.etagMatches;
      const old=objects.get(key);
      if(old && avoid && ['*',old.etag,old.httpEtag].includes(avoid))return null;
      if(match && (!old || !['*',old.etag,old.httpEtag].includes(match)))return null;
      return write(key,bytes,options);
    },
    async head(key){
      const entry=objects.get(key);
      return entry?metadata(entry):null;
    },
    async get(key){
      const entry=objects.get(key);
      if(!entry)return null;
      const response=new Response(copyBuffer(entry.bytes));
      return {...metadata(entry),body:response.body,get bodyUsed(){return response.bodyUsed;},
        text:()=>response.text(),arrayBuffer:()=>response.arrayBuffer(),json:()=>response.json()};
    },
    async list({prefix=''}={}){
      return {objects:[...objects.keys()].filter(k=>k.startsWith(prefix)).sort()
        .map(k=>metadata(objects.get(k))),truncated:false,delimitedPrefixes:[]};
    }
  };
}
module.exports={testBucket};

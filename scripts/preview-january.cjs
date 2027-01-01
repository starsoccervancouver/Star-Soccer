const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'../_site');
const mime={html:'text/html; charset=utf-8',css:'text/css',js:'text/javascript',json:'application/json',svg:'image/svg+xml',jpg:'image/jpeg',png:'image/png',webp:'image/webp',woff2:'font/woff2',avif:'image/avif'};
const mock=`<script>
window.__preview=[];
const originalFetch=window.fetch.bind(window);
window.fetch=async function(url,opts){
  if(String(url).startsWith('https://formspree.io/f/') && opts?.method?.toUpperCase()==='POST'){
    window.__preview.push(opts.body instanceof FormData?Object.fromEntries(opts.body):JSON.parse(opts.body));
    return Response.json({next:'/preview-complete',success:true});
  }
  if(new URL(url,location.href).origin!==location.origin)throw Error('Preview is offline');
  return originalFetch(url,opts);
};
</script>`;
http.createServer((req,res)=>{
 const url=new URL(req.url,'http://127.0.0.1');
 const file=path.resolve(root,'.'+(url.pathname==='/'?'/programs.html':decodeURIComponent(url.pathname)));
 if(!file.startsWith(root+path.sep)||!['GET','HEAD'].includes(req.method)||!fs.statSync(file,{throwIfNoEntry:false})?.isFile()){res.writeHead(404);res.end();return}
 const ext=path.extname(file).slice(1);
 res.writeHead(200,{'Content-Type':mime[ext]||'application/octet-stream','Cache-Control':'no-store','X-Robots-Tag':'noindex','Content-Security-Policy':"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; form-action 'none'; frame-src 'none'; base-uri 'none'"});
 let content=fs.readFileSync(file);
 if(ext==='html')content=content.toString().replace(/<script[^>]+src="https?:[^>]*><\/script>/g,'').replace('<head>','<head>'+mock).replace(/<main\b[^>]*>/i,tag=>tag+'<div style="grid-column:1/-1;background:#102c45;color:white;text-align:center;padding:6px;font:600 12px system-ui">January preview · No bookings or emails</div>');
 res.end(content);
}).listen(4371,'127.0.0.1',()=>console.log('January preview ready'));

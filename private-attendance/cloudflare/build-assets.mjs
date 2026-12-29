import {readFile,writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {dirname,join} from 'node:path';
import {build} from 'esbuild';
import {buildCoachFrontend,digest} from './build-coach-frontend.mjs';
import {validateClubConfig,clubConfigScript} from '../club-config.mjs';
// sql.js probes WorkerLocation even with an explicitly supplied WASM module.
// Workers have no location. Scope this replacement to the SQLite loader only.
await build({entryPoints:[createRequire(import.meta.url).resolve('sql.js/dist/sql-wasm-browser.js')],
 bundle:true,platform:'browser',format:'esm',minify:true,
 define:{'self.location.href':JSON.stringify('https://restore.invalid/')},
 outfile:fileURLToPath(new URL('sqlite.generated.mjs',import.meta.url))});
const files={assessmentsJS:'workspace-assessments.js',assessmentsCSS:'workspace-assessments.css',teamJS:'workspace-team.js',teamCSS:'workspace-team.css',navigationJS:'workspace-navigation.js',goalsJS:'workspace-goals.js',presetsJS:'workspace-presets.js',presetsCSS:'workspace-presets.css',startersJS:'workspace-starters.js',startersCSS:'workspace-starters.css',blocksJS:'workspace-blocks.js',blocksCSS:'workspace-blocks.css',statusJS:'workspace-status.js',statusCSS:'workspace-status.css',html:'respond.html',landing:'landing.html',css:'app.css',parentJS:'parent.js',logo:'logo.svg',coachDeskMark:'coach-desk-mark.svg',overview:'overview.html',overviewCSS:'overview.css',overviewJS:'overview.js',emailPreview:'email-preview.html',emailPreviewJS:'email-preview.js',workspace:'workspace.html',workspaceCSS:'workspace.css',workspaceJS:'workspace.js',groupsJS:'workspace-groups.js',viewsJS:'workspace-views.js',viewsCSS:'workspace-views.css',resourcesJS:'workspace-resources.js',resourcesCSS:'workspace-resources.css',profilesJS:'workspace-profiles.js',profilesCSS:'workspace-profiles.css',foldersJS:'workspace-folders.js',foldersCSS:'workspace-folders.css',dictationJS:'workspace-dictation.js',coachingJS:'workspace-coaching.js',coachingCSS:'workspace-coaching.css',sessionJS:'workspace-session.js',sessionCSS:'workspace-session.css',libraryJS:'workspace-library.js',libraryCSS:'workspace-library.css',plannerJS:'workspace-planner.js',tacticsJS:'workspace-tactics.js',tacticsCSS:'workspace-tactics.css'};
const values={coachRevision:null};
try{
 const git=(...args)=>execFileSync('git',args,{cwd:fileURLToPath(new URL('../../',import.meta.url)),encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();
 if(!git('status','--porcelain','--untracked-files=no'))values.coachRevision=git('rev-parse','HEAD');
}catch{/* Source archives may not include Git metadata. */}
const club=validateClubConfig(JSON.parse(await readFile(new URL('../club-config.json',import.meta.url),'utf8')));
values.clubConfig=club;values.clubJS=clubConfigScript(club,{showClubBrand:false});
for(const [name,file]of Object.entries(files))values[name]=await readFile(new URL('../web/'+file,import.meta.url),'utf8');
values.passkeysJS=await readFile(new URL('../../node_modules/@simplewebauthn/browser/dist/bundle/index.umd.min.js',import.meta.url),'utf8');
for(const [name,file]of Object.entries({workspaceManropeFont:'manrope-normal-latin.woff2',workspaceInstrumentSerifFont:'instrument-serif-italic-latin.woff2'}))values[name]=(await readFile(new URL('../../fonts/'+file,import.meta.url))).toString('base64');
for(const [name,file]of Object.entries({workspaceManropeLicense:'manrope-OFL.txt',workspaceInstrumentSerifLicense:'instrumentserif-OFL.txt'}))values[name]=await readFile(new URL('../../fonts/'+file,import.meta.url),'utf8');
const coachLogo = await readFile(new URL('../../site-photos/star-soccer-logo-768.webp',import.meta.url));
const coachLogoPath = '/workspace/assets/logo.' + digest(coachLogo) + '.webp';
values.coachLogo = coachLogo.toString('base64');
const entries=[['/assets/app.css','css','text/css; charset=utf-8'],['/assets/logo.svg','logo','image/svg+xml'],['/workspace/assets/coach-desk-mark.svg','coachDeskMark','image/svg+xml'],['/workspace/assets/club-config.js','clubJS','text/javascript; charset=utf-8'],['/workspace/assets/passkeys.js','passkeysJS','text/javascript; charset=utf-8'],['/workspace/assets/manrope.woff2','workspaceManropeFont','font/woff2'],['/workspace/assets/instrument-serif.woff2','workspaceInstrumentSerifFont','font/woff2'],['/workspace/assets/manrope-OFL.txt','workspaceManropeLicense','text/plain; charset=utf-8'],['/workspace/assets/instrument-serif-OFL.txt','workspaceInstrumentSerifLicense','text/plain; charset=utf-8']];
// Keep the preload and CSS on the same cacheable font URL.
for (const [path,key,type] of entries.filter(entry => entry[2] === 'font/woff2')) {
 const hash = digest(Buffer.from(values[key],'base64'));
 const versioned = path.replace('.woff2','.' + hash + '.woff2');
 entries.push([versioned,key,type]);
 values.workspaceCSS = values.workspaceCSS.replaceAll(path,versioned);
 values.workspace = values.workspace.replaceAll(path,versioned);
}
entries.push([coachLogoPath,'coachLogo','image/webp']);
// No report data goes through the Worker. This public module loads only when a coach downloads a PDF.
const pdfRequire = createRequire(import.meta.resolve('pdf-lib'));
const pdfLicenses = await Promise.all(Object.entries({
  'pdf-lib':'../LICENSE.md','@pdf-lib/standard-fonts':'../LICENSE.md','@pdf-lib/upng':'../LICENSE',pako:'LICENSE',tslib:'LICENSE.txt'
}).map(async ([name,file]) => name + '\n' + await readFile(join(dirname(pdfRequire.resolve(name)),file),'utf8')));
const pdfModule=await build({entryPoints:[fileURLToPath(new URL('../web/parent-report-pdf.mjs',import.meta.url))],
  bundle:true,write:false,platform:'browser',format:'esm',target:['chrome100','firefox100','safari15'],minify:true,legalComments:'inline',
  footer:{js:'/*!\n'+pdfLicenses.join('\n\n')+'\n*/'}});
values.parentReportPDF=pdfModule.outputFiles[0].text;
entries.push(['/workspace/assets/parent-report-pdf.js','parentReportPDF','text/javascript; charset=utf-8']);
for(const [key,file]of Object.entries(files))if(file.startsWith('workspace')&&/\.(js|css)$/.test(file))entries.push(['/workspace/assets/'+file.replace('workspace-',''),key,file.endsWith('.js')?'text/javascript; charset=utf-8':'text/css; charset=utf-8']);
const assets=Object.fromEntries(entries.map(([path,key,type])=>[path,{body:type==='image/webp'||type.startsWith('font/')?Buffer.from(values[key],'base64'):values[key],type}]));
const workspaceHTML = values.workspace.replaceAll('src="/assets/logo.svg"', 'src="' + coachLogoPath + '"');
const openingScript=await readFile(new URL('../web/overview-bootstrap.js',import.meta.url),'utf8');
const {builds,hashes,metrics}=await buildCoachFrontend({html:workspaceHTML,assets,openingScript});
values.coachAssetEntries=entries;values.publicCoachBuilds=builds;values.coachAssetHashes=hashes;values.coachBuildMetrics=metrics;
await writeFile(new URL('assets.generated.mjs',import.meta.url),'// Generated public UI assets; no private records or credentials.\n'+Object.entries(values).map(([name,value])=>'export const '+name+'='+JSON.stringify(value)+';').join('\n')+'\n');
console.log('Coach frontend: '+metrics.sourceRequests+' asset requests → '+metrics.bundleRequests+' bundles; '+metrics.sourceBytes+' → '+metrics.bundleBytes+' bytes ('+metrics.bundleGzipBytes+' gzip bytes).');

// Public workspace only. No deployment metadata, operations data or environment values.
import {readFile, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {dirname, join} from 'node:path';
import {build} from 'esbuild';
import {buildCoachFrontend, digest} from './build-coach-frontend.mjs';
import {validateClubConfig, clubConfigScript} from '../club-config.mjs';

const url = file => new URL(file, import.meta.url);
const web = file => readFile(url('../web/' + file), 'utf8');
const club = validateClubConfig(JSON.parse(await readFile(url('../club-config.json'), 'utf8')));
const sources = {
  '/assets/app.css': {body: await web('app.css')},
  '/workspace/assets/club-config.js': {body: clubConfigScript(club)},
  '/workspace/assets/passkeys.js': {body: await readFile(url('../../node_modules/@simplewebauthn/browser/dist/bundle/index.umd.min.js'), 'utf8')}
};

// Resolve only the workspace's own JS and CSS. The shared bundler rejects missing files.
let html = (await web('workspace.html')).replace('</head>',
  '<link rel="stylesheet" href="/workspace/assets/starter-recovery.css">\n' +
  '<script src="/workspace/assets/starter-recovery.js" defer></script>\n' +
  '<link rel="stylesheet" href="/workspace/assets/starter-programmes.css">\n' +
  '<script src="/workspace/assets/starter-programmes.js" defer></script>\n' +
  '<link rel="stylesheet" href="/workspace/assets/starter-roster.css">\n' +
  '<script src="/workspace/assets/starter-roster.js" defer></script>\n' +
  '<link rel="stylesheet" href="/workspace/assets/starter-sessions.css">\n' +
  '<script src="/workspace/assets/starter-sessions.js" defer></script>\n</head>');
for (const [, path, name] of html.matchAll(/(?:src|href)="(\/workspace\/assets\/([a-z-]+\.(?:js|css)))"/g)) {
  if (sources[path]) continue;
  const file = /^(workspace\.|starter-(?:sessions|programmes|roster|recovery)\.)/.test(name) ? name : 'workspace-' + name;
  sources[path] = {body: await web(file)};
}

const entries = [], values = {}, hashes = {};
function serve(path, name, type, body) {
  entries.push([path, name, type]);
  values[name] = Buffer.isBuffer(body) ? body.toString('base64') : body;
  hashes[path] = digest(body);
}
serve('/assets/logo.svg', 'logo', 'image/svg+xml', await web('logo.svg'));
serve('/workspace/assets/coach-desk-mark.svg', 'coachDeskMark', 'image/svg+xml', await web('coach-desk-mark.svg'));
let campCSS = ':root{--club:' + club.accent + '}\n' + await web('camp-page.css');
for (const [short, typeface, license] of [
  ['manrope', 'manrope-normal-latin.woff2', 'manrope-OFL.txt'],
  ['instrument-serif', 'instrument-serif-italic-latin.woff2', 'instrumentserif-OFL.txt']
]) {
  const font = await readFile(url('../../fonts/' + typeface));
  const path = '/workspace/assets/' + short, versioned = path + '.' + digest(font) + '.woff2';
  const name = short.replace('-', '');
  serve(versioned, name + 'Font', 'font/woff2', font);
  serve(path + '-OFL.txt', name + 'License', 'text/plain; charset=utf-8', await readFile(url('../../fonts/' + license), 'utf8'));
  html = html.replaceAll(path + '.woff2', versioned);
  const css = sources['/workspace/assets/workspace.css'];
  css.body = css.body.replaceAll(path + '.woff2', versioned);
  campCSS = campCSS.replaceAll(path + '.woff2', versioned);
}
serve('/assets/camp-page.css', 'campPageCSS', 'text/css; charset=utf-8', campCSS);

// The player profile loads this public library on demand. Its input stays in the browser.
const pdfRequire = createRequire(import.meta.resolve('pdf-lib'));
const licenses = await Promise.all(Object.entries({
  'pdf-lib': '../LICENSE.md', '@pdf-lib/standard-fonts': '../LICENSE.md',
  '@pdf-lib/upng': '../LICENSE', pako: 'LICENSE', tslib: 'LICENSE.txt'
}).map(async ([name, file]) => name + '\n' + await readFile(join(dirname(pdfRequire.resolve(name)), file), 'utf8')));
const pdf = await build({
  entryPoints: [fileURLToPath(url('../web/parent-report-pdf.mjs'))],
  bundle: true, write: false, platform: 'browser', format: 'esm',
  target: ['chrome100', 'firefox100', 'safari15'], minify: true, legalComments: 'inline',
  footer: {js: '/*!\n' + licenses.join('\n\n') + '\n*/'}
});
serve('/workspace/assets/parent-report-pdf.js', 'parentReportPDF', 'text/javascript; charset=utf-8', pdf.outputFiles[0].text);

const {builds, metrics} = await buildCoachFrontend({html, assets: sources, openingScript: await web('overview-bootstrap.js')});
// Keep one mounted workspace and its cacheable assets. No duplicate source bundles.
Object.assign(values, {coachAssetEntries: entries, publicCoachBuilds: {'/workspace': builds['/workspace']}, coachAssetHashes: hashes});
const output = Object.entries(values).map(([key, value]) => 'export const ' + key + '=' + JSON.stringify(value) + ';').join('\n');
await writeFile(url('assets.generated.mjs'), '// Generated public Coach Desk assets.\n' + output + '\n');
console.log('Coach Desk workspace built (' + metrics.bundleGzipBytes + ' gzip bytes).');

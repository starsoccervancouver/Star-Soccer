/* Same-origin assets for isolated Coach Desk browser fixtures. */
const fs = require('node:fs');
const path = require('node:path');
module.exports = function addCoachFixtureFonts(assets) {
  for (const [url, file] of [
    ['/workspace/assets/manrope.woff2', 'manrope-normal-latin.woff2'],
    ['/workspace/assets/instrument-serif.woff2', 'instrument-serif-italic-latin.woff2'],
  ]) assets[url] = { body: fs.readFileSync(path.join(__dirname, '..', 'fonts', file)), type: 'font/woff2' };
  for (const [url, file, type] of [
    ...['blocks','status','starters','presets','team','assessments'].flatMap(name=>['js','css'].map(ext=>['/workspace/assets/'+name+'.'+ext,'workspace-'+name+'.'+ext,ext==='js'?'text/javascript':'text/css'])),
    ['/workspace/assets/coach-desk-mark.svg', 'coach-desk-mark.svg', 'image/svg+xml'],
    ['/workspace/assets/resources.js', 'workspace-resources.js', 'text/javascript'],
    ['/workspace/assets/resources.css', 'workspace-resources.css', 'text/css'],
    ['/workspace/assets/navigation.js', 'workspace-navigation.js', 'text/javascript'],
    ['/workspace/assets/goals.js', 'workspace-goals.js', 'text/javascript'],
    ['/workspace/assets/profiles.js', 'workspace-profiles.js', 'text/javascript'],
    ['/workspace/assets/profiles.css', 'workspace-profiles.css', 'text/css'],
    ['/workspace/assets/folders.js', 'workspace-folders.js', 'text/javascript'],
    ['/workspace/assets/folders.css', 'workspace-folders.css', 'text/css'],
    ['/workspace/assets/views.js', 'workspace-views.js', 'text/javascript'],
    ['/workspace/assets/views.css', 'workspace-views.css', 'text/css'],
    ['/workspace/assets/groups.js', 'workspace-groups.js', 'text/javascript'],
    ['/workspace/assets/library.js', 'workspace-library.js', 'text/javascript'],
    ['/workspace/assets/library.css', 'workspace-library.css', 'text/css'],
    ['/workspace/assets/planner.js', 'workspace-planner.js', 'text/javascript'],
    ['/workspace/assets/dictation.js', 'workspace-dictation.js', 'text/javascript'],
    ['/workspace/assets/coaching.js', 'workspace-coaching.js', 'text/javascript'],
    ['/workspace/assets/coaching.css', 'workspace-coaching.css', 'text/css'],
    ['/workspace/assets/session.js', 'workspace-session.js', 'text/javascript'],
    ['/workspace/assets/session.css', 'workspace-session.css', 'text/css'],
    ['/workspace/assets/tactics.js', 'workspace-tactics.js', 'text/javascript'],
    ['/workspace/assets/tactics.css', 'workspace-tactics.css', 'text/css'],
  ]) {
    const location = path.join(__dirname, '..', 'private-attendance', 'web', file);
    if (fs.existsSync(location)) assets[url] = { body: fs.readFileSync(location, 'utf8'), type };
  }
  const config = require('../private-attendance/club-config.json');
  assets['/workspace/assets/club-config.js'] = { body: 'window.CoachClub=Object.freeze('+JSON.stringify(config)+');', type: 'text/javascript' };
  return assets;
};

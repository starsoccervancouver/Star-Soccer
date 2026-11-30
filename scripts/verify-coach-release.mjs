import { setTimeout as delay } from 'node:timers/promises';
import { publicCoachBuilds } from '../private-attendance/cloudflare/assets.generated.mjs';

const entries = [
  new URL('https://starsoccer.ca/coachdesk'),
  new URL('https://attendance.starsoccer.ca/workspace'),
];

async function readPublicAsset(url) {
  const response = await fetch(url, {
    headers: { 'User-Agent': 'Star-Soccer-Release-Check', 'Cache-Control': 'no-cache' },
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}`);
  return response.text();
}

async function verifyEntry(entry) {
  const build = publicCoachBuilds[entry.pathname];
  const html = await readPublicAsset(entry);
  if (!html.includes(`src="${build.jsPath}"`) || !html.includes(`href="${build.cssPath}"`)) {
    throw new Error(`${entry} is serving a different Coach Desk build`);
  }
  for (const [path, expected] of [[build.jsPath, build.js], [build.cssPath, build.css]]) {
    const url = new URL(path, entry);
    if (await readPublicAsset(url) !== expected) throw new Error(`${url} differs from the release build`);
  }
}

async function waitForRelease(entry) {
  for (let attempt = 1; ; attempt++) {
    try {
      await verifyEntry(entry);
      console.log(`Verified ${entry} and its JavaScript and CSS`);
      return;
    } catch (error) {
      if (attempt === 6) throw error;
      await delay(5000);
    }
  }
}

const results = await Promise.allSettled(entries.map(waitForRelease));
for (const result of results) {
  if (result.status === 'rejected') {
    console.error(result.reason.message);
    process.exitCode = 1;
  }
}

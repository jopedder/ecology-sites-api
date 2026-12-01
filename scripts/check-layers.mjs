// Weekly health check of every map layer Desk Search uses (run by .github/workflows/check-layers.yml).
// For each source: does it answer, does it hold data, does the name field we read still exist?
// Exits 1 if anything is wrong, so GitHub emails the repo owner. Run by hand: node scripts/check-layers.mjs
import fs from 'fs';
const FILES = ['api/sites.js', 'api/bbox.js'];
const WALES = "https://datamap.gov.wales/geoserver/inspire-nrw/ows";
const sleep = ms => new Promise(r => setTimeout(r, ms));
const problems = [];

async function checkSource(s) {
  if (s.wfs) {
    const d = await (await fetch(`${WALES}?service=WFS&version=2.0.0&request=GetFeature&typeNames=${s.typeName}&count=1&outputFormat=application/json`)).json();
    const p = d.features?.[0]?.properties || {};
    if (!d.features?.length) return 'no data returned';
    if (!(s.nameField in p)) return `name field "${s.nameField}" missing (has: ${Object.keys(p).filter(k => /name/i.test(k)).join(', ')})`;
    return null;
  }
  const d = await (await fetch(`${s.url}?where=1%3D1&outFields=*&returnGeometry=false&resultRecordCount=1&f=json`)).json();
  if (d.error) {
    // Most common failure: the agency renumbered the layer. Say what the current number is.
    let hint = '';
    try {
      const svc = await (await fetch(s.url.replace(/\/\d+\/query$/, '') + '?f=json')).json();
      if (svc.layers?.length) hint = ` - service now has layer id(s): ${svc.layers.map(l => l.id).join(', ')}`;
    } catch {}
    return `error ${d.error.code} ${d.error.message || ''}${hint}`;
  }
  const a = d.features?.[0]?.attributes || {};
  if (!d.features?.length) return 'no data returned';
  if (!(s.nameField in a)) return `name field "${s.nameField}" missing (has: ${Object.keys(a).filter(k => /nam|hab|txt/i.test(k)).join(', ')})`;
  return null;
}

for (const file of FILES) {
  const src = fs.readFileSync(file, 'utf8');
  const consts = src.match(/^const (NE|SC|SC_NP|NI|WALES) = "[^"]*";$/gm).join('\n');
  const SOURCES = new Function(consts + '\n' + src.match(/const SOURCES = \[[\s\S]*?\n\];/)[0] + '\nreturn SOURCES;')();
  for (const s of SOURCES) {
    let err = null;
    for (let attempt = 0; attempt < 2; attempt++) {   // one retry, so a momentary blip doesn't email
      try { err = await checkSource(s); } catch (e) { err = 'unreachable: ' + e.message; }
      if (!err) break;
      await sleep(5000);
    }
    console.log(`${file.padEnd(13)} ${s.id.padEnd(10)} ${err || 'ok'}`);
    if (err) problems.push(`${file} ${s.id}: ${err}`);
    await sleep(s.id.endsWith('_ni') ? 1500 : 200);   // NI server rate-limits bursts
  }
}

const summary = problems.length
  ? `## ${problems.length} map layer problem(s)\n\n${problems.map(p => '- ' + p).join('\n')}\n\nAsk Claude: "the weekly layer check failed" and paste this list.`
  : '## All map layers OK';
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + '\n');
console.log('\n' + summary);
process.exit(problems.length ? 1 : 0);

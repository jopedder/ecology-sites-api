// Planning lookup for AutoBat's Project Examples tool (admin only in the app).
// Searches a council's public Idox "Public Access" planning portal by postcode or address,
// picks the application closest after the survey date, and returns its reference, decision,
// ecology documents and decision notice. Read-only, public data, no keys.
//
// Only the councils listed below can be searched (this is not an open proxy).
// Requests are kept few and spaced out so the portals are not hammered.
//
// GET /api/planning?council=<key>&q=<postcode or address>&date=YYYY-MM-DD
//     -> { council, candidates:[...], best:{...details} | null }
// GET /api/planning?council=<key>&keyVal=<Idox key>
//     -> { council, best:{...details} }
// GET /api/planning?councils=1 -> the list of supported councils

// Council portals are slow (a busy postcode took 13 s on 2 Dec); the default 10 s limit cut it off.
export const config = { maxDuration: 60 };

export const COUNCILS = {
  // Newark and Sherwood first (Jo, 2 Dec), then Notts, then Derbyshire.
  'newark-sherwood': { name: 'Newark and Sherwood', districts: ['Newark and Sherwood'], base: 'https://publicaccess.newark-sherwooddc.gov.uk/online-applications' },
  'bassetlaw':       { name: 'Bassetlaw',           districts: ['Bassetlaw'],           base: 'https://publicaccess.bassetlaw.gov.uk/online-applications' },
  'broxtowe':        { name: 'Broxtowe',            districts: ['Broxtowe'],            base: 'https://publicaccess.broxtowe.gov.uk/online-applications' },
  'gedling':         { name: 'Gedling',             districts: ['Gedling'],             base: 'https://pawam.gedling.gov.uk/online-applications' },
  'mansfield':       { name: 'Mansfield',           districts: ['Mansfield'],           base: 'https://planning.mansfield.gov.uk/online-applications' },
  'nottingham':      { name: 'Nottingham City',     districts: ['Nottingham'],          base: 'https://publicaccess.nottinghamcity.gov.uk/online-applications' },
  'rushcliffe':      { name: 'Rushcliffe',          districts: ['Rushcliffe'],          base: 'https://planningon-line.rushcliffe.gov.uk/online-applications' },
  'chesterfield':    { name: 'Chesterfield',        districts: ['Chesterfield'],        base: 'https://publicaccess.chesterfield.gov.uk/online-applications' },
  'derby':           { name: 'Derby City',          districts: ['Derby'],               base: 'https://eplanning.derby.gov.uk/online-applications' },
};

const UA = 'Mozilla/5.0 (compatible; AutoBat planning lookup)';
const ECOLOGY_RE = /\b(bat|bats|ecolog\w*|roost\w*|protected species|wildlife|biodiversity|habitat|PRA|PEA|BNG|nesting|bird)\b/i;
const DECISION_NOTICE_RE = /decision notice|decision letter|^decision\b|notice of decision|approval notice|refusal notice/i;

const sleep = ms => new Promise(r => setTimeout(r, ms));
const decode = s => String(s || '')
  .replace(/<[^>]*>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&middot;/g, '·')
  .replace(/\s+/g, ' ').trim();

function cookieJar() {
  const jar = {};
  return {
    take(res) {
      const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
      list.forEach(c => { const [kv] = c.split(';'); const i = kv.indexOf('='); if (i > 0) jar[kv.slice(0, i).trim()] = kv.slice(i + 1).trim(); });
    },
    header() { return Object.entries(jar).map(([k, v]) => k + '=' + v).join('; '); },
  };
}

async function get(url, jar) {
  const res = await fetch(url, { headers: { 'User-Agent': UA, Cookie: jar.header() }, redirect: 'follow' });
  jar.take(res);
  if (!res.ok) throw new Error('Portal returned ' + res.status);
  return res.text();
}

// "Mon 26 Oct 2026" / "26 Oct 2026" -> "2026-10-26"
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
function isoDate(s) {
  const m = /(\d{1,2})\s+([A-Za-z]{3})[a-z]*\s+(\d{4})/.exec(String(s || ''));
  if (!m || !MONTHS[m[2].toLowerCase()]) return '';
  return `${m[3]}-${String(MONTHS[m[2].toLowerCase()]).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
}

function parseResults(html, base) {
  const origin = new URL(base).origin;
  const out = [];
  const items = html.split('<li class="searchresult">').slice(1);
  for (const raw of items) {
    const li = raw.split('</li>')[0];
    const link = /href="([^"]*applicationDetails\.do\?[^"]*)"/.exec(li);
    if (!link) continue;
    const href = link[1].replace(/&amp;/g, '&');
    const keyVal = (/keyVal=([^&]+)/.exec(href) || [])[1] || '';
    const meta = decode((/<p class="metaInfo">([\s\S]*?)<\/p>/.exec(li) || [])[1]);
    out.push({
      keyVal,
      url: origin + href,
      proposal: decode((/<a [^>]*class="summaryLink"[^>]*>([\s\S]*?)<\/a>/.exec(li) || [])[1]),
      address: decode((/<p class="address">([\s\S]*?)<\/p>/.exec(li) || [])[1]),
      ref: (/Ref\. No:\s*([^\s·]+)/.exec(meta) || [])[1] || '',
      received: isoDate((/Received:\s*([^·]+)/.exec(meta) || [])[1]),
      status: (/Status:\s*([^·]+)/.exec(meta) || [])[1]?.trim() || decode((/badge-status[\s\S]*?class="value">([\s\S]*?)<\/div>/.exec(li) || [])[1]),
    });
  }
  return out;
}

function tablePairs(html) {
  const pairs = {};
  const re = /<th[^>]*>([\s\S]*?)<\/th>\s*<td[^>]*>([\s\S]*?)<\/td>/g;
  let m;
  while ((m = re.exec(html))) pairs[decode(m[1])] = decode(m[2]);
  return pairs;
}

function parseDocuments(html, base) {
  const origin = new URL(base).origin;
  const table = (/<table id="Documents"[\s\S]*?<\/table>/.exec(html) || [])[0] || '';
  const docs = [];
  table.split('<tr').slice(2).forEach(row => {
    const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(c => c[1]);
    const a = /href="([^"]*\/files\/[^"]*)"/.exec(row);
    if (!a || cells.length < 5) return;
    docs.push({
      date: isoDate(decode(cells[1])),
      type: decode(cells[2]),
      description: decode(cells[4]),
      url: origin + a[1].replace(/&amp;/g, '&'),
    });
  });
  return docs;
}

async function details(council, keyVal, jar) {
  const base = council.base;
  const summaryUrl = `${base}/applicationDetails.do?keyVal=${encodeURIComponent(keyVal)}&activeTab=summary`;
  const summary = tablePairs(await get(summaryUrl, jar));
  await sleep(400);
  const docs = parseDocuments(await get(`${base}/applicationDetails.do?keyVal=${encodeURIComponent(keyVal)}&activeTab=documents`, jar), base);
  const text = d => d.type + ' ' + d.description;
  const ecologyDocs = docs.filter(d => ECOLOGY_RE.test(text(d)));
  // Several "Decision" documents can exist (later condition letters etc.); prefer the one
  // dated on the decision day, then one actually called a decision notice.
  const decisionDate = isoDate(summary['Decision Issued Date']);
  const decisionLike = docs.filter(d => DECISION_NOTICE_RE.test(d.type) || DECISION_NOTICE_RE.test(d.description));
  const decisionNotice = decisionLike.find(d => decisionDate && d.date === decisionDate)
    || decisionLike.find(d => /decision notice|notice of decision/i.test(d.description) && !/discharge|condition/i.test(d.description))
    || decisionLike.find(d => !/discharge|condition/i.test(d.description)) || null;
  return {
    keyVal,
    url: summaryUrl,
    ref: summary['Reference'] || '',
    address: summary['Address'] || '',
    proposal: summary['Proposal'] || '',
    received: isoDate(summary['Application Received']),
    validated: isoDate(summary['Application Validated']),
    status: summary['Status'] || '',
    decision: summary['Decision'] || '',
    decisionDate,
    documentCount: docs.length,
    ecologyDocs,
    decisionNotice,
  };
}

// Applications usually go in a few weeks to a year after the survey. Score candidates so the
// one received soonest after the survey wins; anything long before the survey sinks.
function rankByDate(cands, surveyDate) {
  const t0 = Date.parse(surveyDate);
  if (!isFinite(t0)) return cands;
  const day = 864e5;
  const score = c => {
    const t = Date.parse(c.received);
    if (!isFinite(t)) return 1e6;
    const d = (t - t0) / day;
    if (d >= -60 && d <= 540) return Math.abs(d - 30); // the expected window
    return 1e4 + Math.abs(d);
  };
  return cands.map(c => ({ ...c, _s: score(c) })).sort((a, b) => a._s - b._s).map(({ _s, ...c }) => ({ ...c, inWindow: _s < 1e4 }));
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).end();
  const q = req.query || {};
  if (q.councils) {
    return res.status(200).json(Object.entries(COUNCILS).map(([key, c]) => ({ key, name: c.name, districts: c.districts })));
  }
  const council = COUNCILS[q.council];
  if (!council) return res.status(400).json({ error: 'Unknown or unsupported council' });
  const jar = cookieJar();
  try {
    if (q.keyVal) {
      return res.status(200).json({ council: council.name, best: await details(council, String(q.keyVal), jar) });
    }
    const term = String(q.q || '').trim().slice(0, 120);
    if (!term) return res.status(400).json({ error: 'Missing search text' });
    const page = await get(`${council.base}/search.do?action=simple&searchType=Application`, jar);
    const csrf = (/name="_csrf" value="([^"]+)"/.exec(page) || [])[1] || '';
    await sleep(400);
    const body = new URLSearchParams({
      _csrf: csrf, searchType: 'Application',
      'searchCriteria.simpleSearchString': term, 'searchCriteria.simpleSearch': 'true',
    });
    const r = await fetch(`${council.base}/simpleSearchResults.do?action=firstPage`, {
      method: 'POST',
      headers: { 'User-Agent': UA, Cookie: jar.header(), 'Content-Type': 'application/x-www-form-urlencoded' },
      body, redirect: 'follow',
    });
    jar.take(r);
    if (!r.ok) throw new Error('Portal returned ' + r.status);
    const html = await r.text();
    let cands = parseResults(html, council.base);
    // A single match makes Idox jump straight to that application's page.
    if (!cands.length && /simpleDetailsTable/.test(html)) {
      const key = (/keyVal=([A-Z0-9]+)/.exec(html) || [])[1];
      if (key) cands = [{ keyVal: key, url: `${council.base}/applicationDetails.do?keyVal=${key}&activeTab=summary`, ...(() => { const p = tablePairs(html); return { ref: p['Reference'] || '', address: p['Address'] || '', proposal: p['Proposal'] || '', received: isoDate(p['Application Received']), status: p['Status'] || '' }; })() }];
    }
    cands = rankByDate(cands, q.date);
    // A search by application reference puts that exact application first.
    const exact = cands.findIndex(c => c.ref && c.ref.toUpperCase() === term.toUpperCase());
    if (exact > 0) cands.unshift(cands.splice(exact, 1)[0]);
    let best = null;
    // nodetails=1: the app ranks the candidates itself (by address match), then asks for one.
    if (cands.length && !q.nodetails) { await sleep(400); best = await details(council, cands[0].keyVal, jar); }
    return res.status(200).json({ council: council.name, candidates: cands.slice(0, 10), best });
  } catch (e) {
    console.error('[planning]', q.council, e && e.message);
    return res.status(502).json({ error: 'Could not reach the ' + council.name + ' planning portal: ' + (e && e.message) + (e && e.cause ? ' (' + (e.cause.code || e.cause.message) + ')' : '') });
  }
}

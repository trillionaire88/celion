// CELION website tests — zero dependencies, Node 18+.
// Run from the website directory:  node --test tests/site.test.mjs
//   (plain `node --test tests` also works; `node --test tests/` with a trailing
//    slash breaks on Node 22.23.1 — treated as a module path, MODULE_NOT_FOUND)
//
// Covers: page structure, local link/image/anchor resolution, form safety,
// mailto builder BEHAVIOUR (real DOM-shim execution, not just syntax),
// reconciliation of public copy against PRODUCT_FACTS.md, publication
// guardrails (no certification/capacity/model-spec claims), and netlify.toml.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// PRODUCT_FACTS.md is the single source of truth and lives at the CELION_Engine
// repo root (one level above the Netlify publish root). Read it from there; fall
// back to a local copy if one is ever made.
const factsPath = existsSync(join(ROOT, 'PRODUCT_FACTS.md'))
  ? join(ROOT, 'PRODUCT_FACTS.md')
  : join(ROOT, '..', 'PRODUCT_FACTS.md');
const PAGES = ['index.html', 'battery-enquiries.html', 'automation-enquiries.html'];
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const html = Object.fromEntries(PAGES.map((p) => [p, read(p)]));
const facts = readFileSync(factsPath, 'utf8');

const stripTags = (s) => s.replace(/<[^>]*>/g, ' ').replace(/&mdash;/g, '—').replace(/&middot;/g, '·').replace(/&amp;/g, '&').replace(/&reg;/g, '®').replace(/&ldquo;|&rdquo;/g, '"').replace(/\s+/g, ' ');

// ---------- structure ----------
for (const page of PAGES) {
  test(`${page}: document structure`, () => {
    const h = html[page];
    assert.match(h, /^<!doctype html>/i, 'doctype');
    assert.match(h, /<html lang="en">/, 'lang attribute');
    assert.match(h, /<meta charset="utf-8">/i, 'charset');
    assert.match(h, /name="viewport"/, 'viewport meta');
    assert.match(h, /<title>[^<]{10,}<\/title>/, 'descriptive title');
    assert.match(h, /name="description" content="[^"]{40,}"/, 'meta description');
    assert.match(h, /name="theme-color"/, 'theme-color');
    assert.match(h, /<main[\s>]/, 'main landmark');
    assert.ok(!/<script\s+src=/i.test(h), 'no external scripts');
    assert.ok(!/<iframe/i.test(h), 'no iframes');
    assert.ok(!/type="password"/i.test(h), 'no password fields');
    assert.ok(!/\bfetch\(|XMLHttpRequest|navigator\.sendBeacon/.test(h), 'no network calls in page code');
  });

  test(`${page}: local references resolve`, () => {
    const h = html[page];
    const ids = new Set([...h.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
    for (const m of h.matchAll(/href="#([^"]+)"/g)) {
      assert.ok(ids.has(m[1]), `anchor #${m[1]} has no target`);
    }
    for (const m of h.matchAll(/(?:href|src)="([^"]+)"/g)) {
      const url = m[1];
      if (/^(https?:|mailto:|tel:|data:|#)/.test(url)) continue;
      const path = url.split('#')[0];
      if (!path) continue;
      assert.ok(existsSync(join(ROOT, path)), `local reference missing: ${url}`);
    }
    for (const m of h.matchAll(/<img\b[^>]*>/g)) {
      assert.match(m[0], /alt="[^"]+"/, `img missing alt: ${m[0]}`);
    }
  });
}

// ---------- cross-linking ----------
test('venture pages cross-link', () => {
  assert.match(html['index.html'], /href="battery-enquiries\.html"/);
  assert.match(html['index.html'], /href="automation-enquiries\.html"/);
  assert.match(html['battery-enquiries.html'], /href="index\.html"/);
  assert.match(html['battery-enquiries.html'], /href="automation-enquiries\.html"/);
  assert.match(html['automation-enquiries.html'], /href="index\.html"/);
  assert.match(html['automation-enquiries.html'], /href="battery-enquiries\.html"/);
});

// ---------- wholesale form safety ----------
test('wholesale form is mailto-only and labelled', () => {
  const h = html['index.html'];
  const form = h.match(/<form[\s\S]*?<\/form>/)[0];
  assert.match(form, /action="mailto:everyvoicedirector@outlook\.com"/);
  assert.ok(!/action="https?:/.test(form), 'no server submission');
  for (const m of form.matchAll(/<(?:input|select|textarea)\b[^>]*id="([^"]+)"/g)) {
    assert.ok(new RegExp(`<label[^>]*for="${m[1]}"`).test(form), `field ${m[1]} has no label`);
  }
  for (const name of ['name', 'company', 'email', 'interest', 'message']) {
    assert.ok(new RegExp(`name="${name}"`).test(form), `missing field ${name}`);
  }
  assert.match(form, /role="status"/, 'live status region');
  assert.match(h, /does not create an account or submit data to a server/);
});

// ---------- mailto builder behaviour (executes the real inline script) ----------
function runWholesaleScript({ valid = true, values = {} } = {}) {
  const h = html['index.html'];
  const script = h.match(/<script>([\s\S]*?)<\/script>/)[1];
  const listeners = {};
  const el = (extra = {}) => ({
    classList: { toggle: () => false, remove: () => {}, add: () => {} },
    addEventListener: (ev, cb) => { (listeners[ev] ||= []).push(cb); },
    setAttribute: () => {},
    querySelectorAll: () => [],
    checkValidity: () => valid,
    reportValidity: () => { listeners.reportValidity = true; },
    textContent: '',
    ...extra,
  });
  const byId = { navToggle: el(), navLinks: el(), wholesaleForm: el(), formStatus: el() };
  let locationHref = null;
  const location = { set href(v) { locationHref = v; }, get href() { return locationHref; } };
  const sandbox = {
    document: {
      querySelector: () => el(),
      getElementById: (id) => byId[id],
      querySelectorAll: () => [],
    },
    window: { addEventListener: () => {}, location },
    FormData: class { constructor() { this.map = values; } get(k) { return this.map[k] ?? null; } },
    encodeURIComponent,
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(script, sandbox);
  const submit = (listeners.submit || [])[0];
  assert.ok(submit, 'submit handler registered');
  submit({ preventDefault: () => {} });
  return { locationHref, status: byId.formStatus.textContent, reported: !!listeners.reportValidity };
}

test('mailto enquiry body uses real newlines and carries every field', () => {
  const values = {
    name: 'Test Buyer', company: 'Test Store Pty Ltd', email: 'buyer@example.com',
    interest: 'Wholesale ranging', message: 'Two stores in Brisbane. Interested in the drink range.',
  };
  const { locationHref, status } = runWholesaleScript({ valid: true, values });
  assert.ok(locationHref, 'mailto navigation happened');
  assert.ok(locationHref.startsWith('mailto:everyvoicedirector@outlook.com?'), 'correct recipient');
  const url = new URL(locationHref);
  const subject = url.searchParams.get('subject');
  const body = url.searchParams.get('body');
  assert.match(subject, /CELION wholesale enquiry/);
  assert.ok(subject.includes(values.company), 'subject carries company');
  assert.ok(body.includes('\n'), 'body contains real newline characters');
  assert.ok(!body.includes('\\n'), 'body must not contain literal backslash-n sequences');
  for (const v of Object.values(values)) assert.ok(body.includes(v), `body missing value: ${v}`);
  assert.ok(body.indexOf('Name: Test Buyer') < body.indexOf('Company:'), 'field order preserved');
  assert.match(status, /email app should open/);
});

test('invalid form reports validity and does not navigate', () => {
  const { locationHref, reported } = runWholesaleScript({ valid: false, values: {} });
  assert.equal(locationHref, null, 'no navigation on invalid form');
  assert.ok(reported, 'reportValidity called');
});

test('regression: join separator is a newline escape, not a literal backslash-n', () => {
  const script = html['index.html'].match(/<script>([\s\S]*?)<\/script>/)[1];
  assert.ok(script.includes("].join('\\n');"), 'join uses \\n newline escape');
  assert.ok(!script.includes("].join('\\\\n');"), 'double-escaped separator must not return');
});

// ---------- battery quote form (structure + mailto builder behaviour) ----------
test('battery quote form is mailto-only, complete and labelled', () => {
  const h = html['battery-enquiries.html'];
  const form = h.match(/<form[\s\S]*?<\/form>/)[0];
  assert.match(form, /action="mailto:celiondistribution@outlook\.com"/);
  assert.ok(!/action="https?:/.test(form), 'no server submission');
  for (const m of form.matchAll(/<(?:input|select|textarea)\b[^>]*id="([^"]+)"/g)) {
    const id = m[1];
    const labelled = new RegExp(`<label[^>]*for="${id}"`).test(form)
      || new RegExp(`<label[^>]*>(?:(?!</label>)[\\s\\S])*?id="${id}"`).test(form);
    assert.ok(labelled, `field ${id} has no label (for= or wrapping)`);
  }
  for (const name of ['name', 'company', 'email', 'state', 'business_type', 'family', 'request_type', 'message']) {
    assert.ok(new RegExp(`name="${name}"`).test(form), `missing field ${name}`);
  }
  assert.match(form, /role="status"/, 'live status region');
  assert.match(h, /does not create an account or submit data to a server/);
  assert.match(h, /does not create an order or commitment/);
});

function runBatteryQuoteScript({ valid = true, values = {} } = {}) {
  const h = html['battery-enquiries.html'];
  const script = h.match(/<script>([\s\S]*?)<\/script>/)[1];
  const listeners = {};
  const el = (extra = {}) => ({
    classList: { toggle: () => false, remove: () => {}, add: () => {} },
    addEventListener: (ev, cb) => { (listeners[ev] ||= []).push(cb); },
    setAttribute: () => {},
    querySelectorAll: () => [],
    checkValidity: () => valid,
    reportValidity: () => { listeners.reportValidity = true; },
    textContent: '',
    ...extra,
  });
  const byId = { quoteForm: el(), quoteStatus: el() };
  let locationHref = null;
  const location = { set href(v) { locationHref = v; }, get href() { return locationHref; } };
  const sandbox = {
    document: { getElementById: (id) => byId[id] ?? null, querySelector: () => el(), querySelectorAll: () => [] },
    window: { location },
    FormData: class { constructor() { this.map = values; } get(k) { return this.map[k] ?? null; } getAll(k) { const v = this.map[k]; return Array.isArray(v) ? v : (v == null ? [] : [v]); } },
    encodeURIComponent,
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(script, sandbox);
  const submit = (listeners.submit || [])[0];
  assert.ok(submit, 'submit handler registered');
  submit({ preventDefault: () => {} });
  return { locationHref, status: byId.quoteStatus.textContent, reported: !!listeners.reportValidity };
}

test('battery quote mailto uses real newlines and carries every field', () => {
  const values = {
    name: 'Test Sparky', company: 'Test Auto Electrics Pty Ltd', email: 'trade@example.com',
    phone: '0400000000', state: 'QLD', business_type: 'Workshop / auto electrical',
    family: ['12V automotive start-stop — JIS case', 'Emergency start packs'],
    request_type: 'Application quote — landed quote for my mix',
    message: 'Two JIS cases weekly plus emergency packs.',
  };
  const { locationHref, status } = runBatteryQuoteScript({ valid: true, values });
  assert.ok(locationHref, 'mailto navigation happened');
  assert.ok(locationHref.startsWith('mailto:celiondistribution@outlook.com?'), 'correct battery desk recipient');
  const url = new URL(locationHref);
  const subject = url.searchParams.get('subject');
  const body = url.searchParams.get('body');
  assert.match(subject, /CELION battery wholesale enquiry/);
  assert.ok(subject.includes(values.company), 'subject carries company');
  assert.ok(body.includes('\n'), 'body contains real newline characters');
  assert.ok(!body.includes('\\n'), 'body must not contain literal backslash-n sequences');
  assert.ok(body.includes('JIS case') && body.includes('Emergency start packs'), 'both families carried');
  assert.ok(body.includes('Application quote'), 'request type carried');
  for (const v of ['Test Sparky', 'Test Auto Electrics Pty Ltd', 'trade@example.com', 'QLD', 'Two JIS cases weekly']) {
    assert.ok(body.includes(v), `body missing value: ${v}`);
  }
  assert.match(status, /email app should open/);
});

test('battery quote invalid form reports validity and does not navigate', () => {
  const { locationHref, reported } = runBatteryQuoteScript({ valid: false, values: {} });
  assert.equal(locationHref, null, 'no navigation on invalid form');
  assert.ok(reported, 'reportValidity called');
});

test('regression: battery quote join separator is a newline escape, not literal backslash-n', () => {
  const script = html['battery-enquiries.html'].match(/<script>([\s\S]*?)<\/script>/)[1];
  assert.ok(script.includes("].join('\\n');"), 'join uses \\n newline escape');
  assert.ok(!script.includes("].join('\\\\n');"), 'double-escaped separator must not return');
});

// ---------- reconciliation against PRODUCT_FACTS.md ----------
const doseOf = (item) => {
  const m = item.match(/(?:approximately\s+)?([\d,]+)\s*(mg|mcg|IU)/);
  return m ? `${m[1]} ${m[2]}` : null;
};
const section = (name) => facts.split(/^## /m).find((s) => s.startsWith(name)) || '';
const drinkBlock = html['index.html'].split('<!-- FORMAT 01 -->')[1].split('<!-- end format 01 -->')[0];
const softgelBlock = html['index.html'].split('<!-- FORMAT 02 -->')[1].split('<!-- end format 02 -->')[0];

const DRINK_ALIASES = {
  'citrulline malate': 'Citrulline Malate', 'essential amino acids': 'Essential Amino Acids',
  'hydrolysed collagen I & III': 'Collagen Peptides', 'creatine monohydrate': 'Creatine Monohydrate',
  'L-glutamine': 'L-Glutamine', glycine: 'Glycine', 'L-tyrosine': 'L-Tyrosine', taurine: 'Taurine',
  'vitamin C': 'Vitamin C', 'L-theanine': 'L-Theanine', 'L-carnitine L-tartrate': 'L-Carnitine L-Tartrate',
  'beetroot extract': 'Beetroot Extract',
};

test('drink actives on the page match the dated master facts', () => {
  const line = section('Drink').match(/Base actives: (.+)/)[1];
  const items = line.split(';').map((s) => s.trim()).filter(Boolean);
  assert.ok(items.length >= 12, 'facts list parsed');
  for (const item of items) {
    const dose = doseOf(item);
    assert.ok(dose, `dose parsed from: ${item}`);
    const name = item.replace(/(?:approximately\s+)?[\d,]+\s*(mg|mcg|IU).*$/, '').trim();
    const alias = DRINK_ALIASES[name];
    assert.ok(alias, `alias known for: ${name}`);
    assert.ok(drinkBlock.includes(dose), `drink grid missing dose ${dose} (${name})`);
    assert.ok(drinkBlock.includes(alias), `drink grid missing ingredient ${alias}`);
  }
});

test('drink mineral line matches the facts', () => {
  const line = section('Drink').match(/Mineral lines: (.+)/)[1];
  const text = stripTags(drinkBlock);
  for (const item of line.split(';').map((s) => s.trim())) {
    const dose = doseOf(item);
    const name = item.replace(/(?:approximately\s+)?[\d,]+\s*(mg|mcg|IU)/, '').replace(/from sea salt/, '').trim();
    const key = name.split(' ').pop(); // sodium, potassium, magnesium, calcium, zinc, selenium, iodine
    assert.ok(dose, `dose parsed from: ${item}`);
    const re = new RegExp(`${key}[^.]*?${dose.replace(/,/g, ',')}|${dose}[^.]*?${key}`, 'i');
    assert.ok(re.test(text), `mineral not reconciled: ${name} ${dose}`);
  }
});

const SOFTGEL_ALIASES = {
  'DHA-dominant omega-3': 'Omega-3, DHA-dominant', phosphatidylserine: 'Phosphatidylserine',
  'ubiquinol CoQ10': 'CoQ10 Ubiquinol', 'rosemary extract': 'Rosemary Extract',
  'vitamin E': 'Vitamin E', 'vitamin D3': 'Vitamin D3', 'vitamin K2 MK-7': 'Vitamin K2 MK-7',
  lutein: 'Lutein', 'natural astaxanthin': 'Natural Astaxanthin',
};

test('softgel brief on the page matches the dated master facts', () => {
  const line = section('Softgels').match(/Current brief: (.+)/)[1];
  for (const item of line.split(';').map((s) => s.trim()).filter(Boolean)) {
    const dose = doseOf(item);
    const name = item.replace(/[\d,]+\s*(mg|mcg|IU).*$/, '').trim();
    const alias = SOFTGEL_ALIASES[name];
    assert.ok(alias, `alias known for: ${name}`);
    assert.ok(softgelBlock.includes(dose), `softgel grid missing dose ${dose} (${name})`);
    assert.ok(softgelBlock.includes(alias), `softgel grid missing ingredient ${alias}`);
  }
  assert.match(softgelBlock, /60-count bottle, 30-day supply/);
  assert.match(softgelBlock, /2 softgels/);
});

test('flavours and caffeine options match the facts', () => {
  for (const f of ['Full Spectrum', 'Twilight Berry', 'Golden Tropic', 'Apricot Dawn']) {
    assert.ok(drinkBlock.includes(f), `flavour missing: ${f}`);
  }
  const caff = drinkBlock.split('Caffeine Options')[1];
  assert.match(caff, /Zero &mdash; 0 mg/);
  assert.match(caff, /Charged &mdash; 150 mg/);
  assert.match(caff, /Max Charge &mdash; 300 mg/);
});

test('battery page carries only the verified source-list facts', () => {
  const batterySection = section('Battery');
  const skuCount = batterySection.match(/contains (\d+) SKUs/)[1];
  const prices = [...batterySection.matchAll(/A\$([\d,]+)/g)].map((m) => `A$${m[1]}`);
  assert.equal(prices.length, 2, 'two range endpoints in facts');
  const page = html['battery-enquiries.html'];
  assert.ok(page.includes(`<strong>${skuCount}</strong>`), 'SKU count shown');
  for (const p of prices) assert.ok(page.includes(p), `price endpoint shown: ${p}`);
  assert.match(page, /AUD \(no GST added\)/);
  assert.doesNotMatch(page, /ex GST|exclusive of GST/i);
  assert.match(page, /confirmed at order/);
  assert.match(page, /<strong>Specifications on request<\/strong>/, "spec-withholding notice shown");
});

test('automation page families and protocols match the industrial facts', () => {
  const ind = section('Industrial');
  assert.ok(ind.length > 0, 'industrial facts section exists');
  const page = html['automation-enquiries.html'];
  for (const code of ['HM', 'PL', 'GW', 'PC', 'SV', 'SC']) {
    assert.ok(ind.includes(`${code} `), `facts mention family ${code}`);
    assert.ok(page.includes(`<span class="code">${code}</span>`), `page shows family ${code}`);
  }
  for (const proto of ['Modbus', 'MQTT', 'OPC UA', 'HTTP']) {
    assert.ok(page.includes(proto), `protocol stated: ${proto}`);
  }
  assert.match(page, /<strong>Specifications on request<\/strong>/, "spec-withholding notice shown");
  assert.match(page, /buyer brief \(July 2026\) and trade catalogue \(June 2026\)/);
  assert.match(page, /celiondistribution@outlook\.com/);
  assert.match(page, /does not create an order or commitment/);
});

// ---------- publication guardrails ----------
test('no certification, capacity or model-spec claims on public pages', () => {
  const banned = [
    /\bIP6[0-9]\b/, /\bISO\s?9001\b/, /\bFCC\b/, /\bRCM\b/, /\bEESS\b/, /\bUN\s?38\.3\b/,
    /\bARTG\b/, /\bAUST\s?L\b/, /\bCCA\b/, /\b\d{3,4}\s*(?:amps|A)\b/i, /\bcertified\b/i,
    /\bin stock\b/i, /\bavailable now\b/i, /\bMOQ[:\s]*\d+/i, /\blead time[:\s]*\d+/i,
    /\b\d+\s*mAh\b/, /\b\d{3,4}\s?A\b/, /\bunits per (month|week)\b/i,
    /haiwell/i, /owon/i, /stylecnc/i, /spiderway/i, /projoy/i,
  ];
  const modelCodes = /\b(?:SS|MC|TS|JS|PK|HM|PL|GW|PC|SV|SC)-[A-Z0-9]/;
  for (const page of PAGES) {
    const text = stripTags(html[page]);
    for (const re of banned) {
      assert.ok(!re.test(text), `${page}: banned claim pattern ${re}`);
    }
    if (page !== 'index.html') {
      assert.ok(!modelCodes.test(text), `${page}: model-level codes withheld until authoritative table`);
    }
  }
});

test('enquiry pages withhold pricing, stock and terms promises', () => {
  for (const page of ['battery-enquiries.html', 'automation-enquiries.html']) {
    const text = stripTags(html[page]);
    assert.ok(!/\$\d+(?:\.\d+)?\s*(?:per|\/)\s*(?:unit|kg|carton)/i.test(text), 'no unit pricing');
    assert.match(text, /enquir/i, 'enquiry-only positioning');
  }
  // battery page may show the verified source-list range only
  const batteryPrices = [...html['battery-enquiries.html'].matchAll(/A\$[\d,]+/g)].map((m) => m[0]);
  assert.deepEqual([...new Set(batteryPrices)].sort(), ['A$170', 'A$3,240'].sort());
});

// ---------- netlify config ----------
test('netlify.toml publishes root and sets security headers', () => {
  const toml = read('netlify.toml');
  assert.match(toml, /\[build\][\s\S]*?publish\s*=\s*"\."/);
  for (const header of ['X-Content-Type-Options', 'Referrer-Policy', 'Permissions-Policy']) {
    assert.ok(toml.includes(header), `header present: ${header}`);
  }
  assert.match(toml, /X-Content-Type-Options\s*=\s*"nosniff"/);
});

// ---------- wave 2 (2026-12-11): supplier-identity + evidence-gate regression ----------
// Minimal CSV reader (handles quoted fields with embedded commas/escaped quotes).
const parseCsv = (text) => {
  const rows = [];
  for (const line of text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n').filter((l) => l.trim() !== '')) {
    const fields = [];
    let cur = '', inQ = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (inQ) {
        if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else inQ = false; }
        else cur += c;
      } else if (c === '"') inQ = true;
      else if (c === ',') { fields.push(cur); cur = ''; }
      else cur += c;
    }
    fields.push(cur);
    rows.push(fields);
  }
  return rows;
};
const readRepo = (rel) => readFileSync(resolve(ROOT, '..', rel), 'utf8');

test('wave 2: no supplier, OEM or competitor identity leaks onto public pages', () => {
  // Verified-identity names from the 2026-12-11 route pass stay internal only:
  // SpiderWay Tech (Hefei), Aeson/Terrion StratoForse, PowerCap group, Solargone (dead lead).
  const wave2Banned = [
    /spider[\s-]?way/i, /\bekofil/i, /\baeson\b/i, /stratofor[cs]e/i, /\bterrion\b/i,
    /powercap/i, /solargone/i, /\bhefei\b/i, /\banhui\b/i, /\bpn60\b/i, /\bq85\b/i,
    /\bs95\b/i, /\bt115\b/i, /\bytx\d+/i, /\bln[2-6]\b/i,
  ];
  for (const page of PAGES) {
    const text = stripTags(html[page]);
    for (const re of wave2Banned) {
      assert.ok(!re.test(text), `${page}: wave-2 supplier identity pattern ${re} must not appear`);
    }
  }
});

test('wave 2: enquiry pages contain no external links (single-source site, mailto only)', () => {
  for (const page of ['battery-enquiries.html', 'automation-enquiries.html']) {
    const external = [...html[page].matchAll(/(?:href|src)="https?:\/\//g)];
    assert.equal(external.length, 0, `${page}: zero http(s) references`);
    const mailtos = [...new Set([...html[page].matchAll(/mailto:([^"?]+)/g)].map((m) => m[1]))];
    assert.deepEqual(mailtos, ['celiondistribution@outlook.com'], `${page}: single enquiry desk address`);
  }
});

test('wave 2: evidence checklist is exactly 21 SKUs and every compliance gate is still closed', () => {
  const rows = parseCsv(readRepo('12_CELION_BATTERY_SKU_EVIDENCE_CHECKLIST.csv'));
  const header = rows[0];
  const data = rows.slice(1);
  assert.equal(data.length, 21, '21-SKU boundary is hard — no SKU added or dropped');
  const idx = (name) => { const i = header.indexOf(name); assert.ok(i >= 0, `column ${name} exists`); return i; };
  const gateCols = [
    'datasheet_on_authoritative_table', 'un38_3_transport_evidence',
    'sa_ts_5398_or_applicable_standard_evidence', 'cec_listing_status',
    'eess_registration', 'moq_confirmed', 'lead_time_confirmed',
    'stock_confirmed', 'warranty_terms_confirmed',
  ].map(idx);
  const closedPrefix = /^(UNVERIFIED|NOT LISTED|NOT DONE|MISSING)\b/;
  for (const r of data) {
    for (const c of gateCols) {
      assert.ok(closedPrefix.test(r[c]), `gate open on ${r[0]}: "${r[c]}"`);
    }
    assert.match(r[idx('public_copy_allowed')], /^NO\b/, `${r[0]}: public copy stays withheld`);
  }
});

test('wave 2: public spec sources are dated and labelled on every checklist row', () => {
  const rows = parseCsv(readRepo('12_CELION_BATTERY_SKU_EVIDENCE_CHECKLIST.csv'));
  const src = rows[0].indexOf('public_spec_source_2026_12_11');
  const verdict = rows[0].indexOf('public_source_vs_list');
  assert.ok(src >= 0 && verdict >= 0, 'wave-2 columns present');
  for (const r of rows.slice(1)) {
    assert.ok(r[src].length > 0 && r[verdict].length > 0, `${r[0]}: both wave-2 cells filled`);
    assert.match(r[src], /2026-12-11/, `${r[0]}: source carries the check date`);
    // every row either found something or records the negative — no blank states
    if (/NONE/.test(r[verdict])) assert.match(r[verdict], /found|direct/i, `${r[0]}: negative labelled`);
  }
});

test('wave 2: quote intake ledger stays empty and RFQ queue has zero sent rows', () => {
  const ledger = parseCsv(readRepo('outbound/quotes_ledger.csv'));
  assert.equal(ledger.length, 1, 'quotes ledger is header-only while the gate is closed');
  const q = parseCsv(readRepo('06_CELION_RFQ_QUEUE.csv'));
  const sendIdx = q[0].indexOf('rfq_send_date');
  const statusIdx = q[0].indexOf('rfq_status');
  assert.ok(sendIdx >= 0 && statusIdx >= 0, 'queue columns exist');
  for (const r of q.slice(1)) {
    assert.ok(!/\d{4}-\d{2}-\d{2}/.test(r[sendIdx]), `${r[0]}: no real send date — nothing scheduled/sent`);
    assert.ok(!/^SENT/i.test(r[statusIdx]), `${r[0]}: status must not be SENT`);
  }
});

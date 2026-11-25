#!/usr/bin/env node
// How far a check reaches (coordinating document 0.3.0; docs/design-notes.md, "A connecting document is a view"):
// the checker must be able to fail at each reach, and only where that reach should see. examples/reach/ is six
// systems in two views, A -> B -> C -> D and C -> E -> F:
//
//   orders -> payments -> warehouse -> delivery
//                                   -> invoicing -> ledger
//
// Each case breaks one thing and checks delivery (D) at each reach, and the whole installation (nothing named).
// Each reach must refuse exactly where it should, with the check it names; and for D, a refusal at a shorter reach is
// one at every longer reach too (they nest).
//
//   node scripts/reach-check.test.js      (npm run test:reach)
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { check } = require('./architecture-check');

const EXAMPLE = path.join(__dirname, '..', 'examples', 'reach');
const D = 'shop-delivery';
const REACHES = ['short', 'full', 'complete'];
const edge = (arch, id) => arch.edges.find((e) => e.id === id);

function docs() {
  const d = {};
  for (const f of fs.readdirSync(EXAMPLE)) d[f] = JSON.parse(fs.readFileSync(path.join(EXAMPLE, f), 'utf8'));
  return d;
}

// each run: the views and documents written to a throwaway directory, then checked
function run(mutate, how) {
  const d = docs();
  if (mutate) mutate(d);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reach-check-'));
  try {
    for (const [f, doc] of Object.entries(d)) fs.writeFileSync(path.join(dir, f), JSON.stringify(doc, null, 2));
    const map = path.join(dir, 'installation.systems.json');
    if (how.file) return check(path.join(dir, how.file), how.withMap ? { systems: map } : {});
    return check(null, how.reach ? { systems: map, system: [D], reach: how.reach } : { systems: map });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const UP = 'upstream.architecture.json';
const DOWN = 'downstream.architecture.json';
const MAP = 'installation.systems.json';
const pass = null;

// a second command in a system that no link reaches: only judging that system sees it
function unsent(doc, command) {
  const key = doc.swimlanes[0].id;
  doc.commands[command] = { name: command, aggregate: key, public: { version: 1 },
    fields: [{ name: 'orderId', type: 'string' }] };
  doc.slices.push({ id: command, name: command, pattern: 'stateChange', swimlaneId: key, status: 'created',
    commandId: command, eventIds: [Object.keys(doc.events)[0]], scenarios: [] });
}

// each case: a name, the break, and per reach of D (then the whole installation) what must happen: pass, or
// [check, phrase] it must be refused with
const cases = [
  ['a link into D (C -> D) is broken', (d) => {
    edge(d[DOWN], 'picked-delivers').fields.parcels = 'boxes';
  }, { short: ['fields', 'has no field "boxes"'], full: ['fields', 'has no field "boxes"'],
    complete: ['fields', 'has no field "boxes"'], installation: ['fields', 'has no field "boxes"'] }],
  ['a link far upstream of D (A -> B) is broken', (d) => {
    edge(d[UP], 'order-pays').fields.amount = 'price';
  }, { short: pass, full: ['fields', 'has no field "price"'], complete: ['fields', 'has no field "price"'],
    installation: ['fields', 'has no field "price"'] }],
  ['a link beside D, from what feeds it (C -> E), is broken', (d) => {
    d['invoicing.eventmodel.json'].commands['raise-invoice'].fields.push({ name: 'customerId', type: 'string' });
  }, { short: pass, full: pass, complete: ['fields', 'needs "customerId"'],
    installation: ['fields', 'needs "customerId"'] }],
  ['a document far upstream of D (A) cannot be read', (d) => {
    delete d['orders.eventmodel.json'];
  }, { short: pass, full: ['document', 'orders.eventmodel.json does not exist'],
    complete: ['document', 'orders.eventmodel.json does not exist'],
    installation: ['document', 'orders.eventmodel.json does not exist'] }],
  ['a system beside D (E) has a command no link reaches', (d) => {
    unsent(d['invoicing.eventmodel.json'], 'void-invoice');
  }, { short: pass, full: pass, complete: ['received', 'command "void-invoice" has no screen or ingress'],
    installation: ['received', 'command "void-invoice" has no screen or ingress'] }],
  ['a system two steps to the side of D (F) has a command no link reaches', (d) => {
    unsent(d['ledger.eventmodel.json'], 'reverse-invoice');
  }, { short: pass, full: pass, complete: ['received', 'command "reverse-invoice" has no screen or ingress'],
    installation: ['received', 'command "reverse-invoice" has no screen or ingress'] }],
  ['a system upstream of D (B) is missing the link into it', (d) => {
    d[UP].edges = d[UP].edges.filter((e) => e.id !== 'order-pays');
    d[UP].flows = [];
  }, { short: pass, full: ['received', 'command "take-payment" has no screen or ingress'],
    complete: ['received', 'command "take-payment" has no screen or ingress'],
    installation: ['received', 'command "take-payment" has no screen or ingress'] }],
  ['a system no link reaches any more (E) is missing the link into it', (d) => {
    d[DOWN].edges = d[DOWN].edges.filter((e) => e.id !== 'picked-invoices');
  }, { short: pass, full: pass, complete: pass,
    installation: ['received', 'command "raise-invoice" has no screen or ingress'] }],
  ['the installation lists a system no view names', (d) => {
    d[MAP].systems['shop-returns'] = { checkout: 'returns', document: 'returns.eventmodel.json' };
  }, { short: pass, full: pass, complete: pass, installation: ['complete', 'the installation lists "shop-returns"'] }],
  ['two views give one system (C) two different documents', (d) => {
    const copy = JSON.parse(JSON.stringify(d['warehouse.eventmodel.json']));
    copy.description = 'An older copy of the warehouse.';
    d['warehouse-older.eventmodel.json'] = copy;
    d[DOWN].systems.warehouse.document.path = 'warehouse-older.eventmodel.json';
  }, { short: ['views', 'which differ'], full: ['views', 'which differ'], complete: ['views', 'which differ'],
    installation: ['views', 'which differ'] }],
  ['one edge id names two different links', (d) => {
    edge(d[DOWN], 'picked-delivers').id = 'order-pays';
  }, { short: ['views', 'names a different link'], full: ['views', 'names a different link'],
    complete: ['views', 'names a different link'], installation: ['views', 'names a different link'] }],
  ['two views translate one link upstream of D (B -> C) differently', (d) => {
    d['warehouse.eventmodel.json'].commands['pick-order'].fields.push(
      { name: 'amount', type: 'integer', optional: true });
    d[DOWN].systems.payments = { name: 'Payments', document: { path: 'payments.eventmodel.json' } };
    const again = JSON.parse(JSON.stringify(edge(d[UP], 'payment-picks')));
    again.fields.amount = 'amount';
    again.examples[0].then.fields.amount = 1200;
    d[DOWN].edges.push(again);
  }, { short: pass, full: ['views', 'translates the same link differently'],
    complete: ['views', 'translates the same link differently'],
    installation: ['views', 'translates the same link differently'] }],
];

let failed = 0;
let passed = 0;
const ok = (line) => { passed++; console.log(`ok   ${line}`); };
const fail = (line, problems) => {
  failed++;
  console.log(`FAIL ${line}`);
  for (const p of problems || []) console.log(`     [${p.rule}] ${p.at}: ${p.message}`);
  if (problems && !problems.length) console.log('     nothing refused');
};

function expect(label, problems, want) {
  if (want === pass) {
    if (problems.length) fail(`${label}: wanted it to pass, got:`, problems);
    else ok(`${label}: passes`);
    return;
  }
  const [rule, phrase] = want;
  const hit = problems.find((p) => p.rule === rule && p.message.includes(phrase));
  if (hit) ok(`${label}: [${rule}] ${hit.message}`);
  else fail(`${label}: wanted [${rule}] "${phrase}", got:`, problems);
}

// the worked example passes at every reach, and each reach judges the systems it should, each once
const judgedWanted = {
  short: [D],
  full: [D, 'shop-warehouse', 'shop-payments', 'shop-orders'],
  complete: [D, 'shop-warehouse', 'shop-payments', 'shop-invoicing', 'shop-orders', 'shop-ledger'],
};
for (const reach of REACHES) {
  const r = run(null, { reach });
  const same = JSON.stringify([...r.judged].sort()) === JSON.stringify([...judgedWanted[reach]].sort()) &&
    new Set(r.judged).size === r.judged.length;
  if (r.problems.length || r.notes.length) fail(`the worked example, ${reach} of D, is refused or noted:`, r.problems);
  else if (!same) fail(`${reach} of D judges ${r.judged.join(', ')}, not ${judgedWanted[reach].join(', ')}`);
  else ok(`the worked example passes, ${reach} of D, judging ${r.judged.join(', ')}, each once`);
}
{
  const r = run(null, {});
  if (r.problems.length || r.notes.length) fail('the worked example, the whole installation, is refused:', r.problems);
  else if (r.judged.length !== 6 || r.reach !== 'complete') fail(`the whole installation judges ${r.judged.join(', ')}`);
  else ok('the worked example passes, the whole installation (complete, nothing named), judging all six once');
}

for (const [name, mutate, want] of cases) {
  const refused = {};
  for (const reach of REACHES) {
    const { problems } = run(mutate, { reach });
    refused[reach] = problems.length > 0;
    expect(`${name}: ${reach} of D`, problems, want[reach]);
  }
  expect(`${name}: the whole installation`, run(mutate, {}).problems, want.installation);
  if ((refused.short && !refused.full) || (refused.full && !refused.complete)) {
    fail(`${name}: the reaches do not nest (short ${refused.short}, full ${refused.full}, complete ` +
      `${refused.complete})`);
  }
}

// a check answers about what it was given: downstream checked alone judges its own systems over its own links,
// so the warehouse's command looks unsent; with the installation's list of views it is reached from upstream
expect('downstream checked alone', run(null, { file: DOWN }).problems,
  ['received', 'command "pick-order" has no screen or ingress, so another system sends it, but no internal edge here']);
expect('downstream checked with the installation\'s list', run(null, { file: DOWN, withMap: true }).problems, pass);

console.log(`\n${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;

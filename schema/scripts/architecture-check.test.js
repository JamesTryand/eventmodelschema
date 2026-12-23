#!/usr/bin/env node
// The checker must be able to fail. The worked example (examples/architecture/) must pass; then each case
// below copies it, breaks one thing, and must be refused by the check it names, with its own message.
//
//   node scripts/architecture-check.test.js      (npm run test:architecture)
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { check } = require('./architecture-check');

const EXAMPLE = path.join(__dirname, '..', 'examples', 'architecture');
const ARCH = 'library.architecture.json';
const MEMBERS = 'members.eventmodel.json';
const LENDING = 'lending.eventmodel.json';

const read = (dir, f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
const edge = (arch, id) => arch.edges.find((e) => e.id === id);
const field = (fields, name) => fields.find((f) => f.name === name);

// 0.4.0: member-becomes-borrower with a target id of several fields, joined, and the two values an edge derives: the
// joined id into borrowerId, and the source event's position in its stream into a new field
const derivedEdge = (d) => {
  d[LENDING].commands['register-borrower'].fields.push({ name: 'joinedAt', type: 'integer', optional: true });
  const e = edge(d[ARCH], 'member-becomes-borrower');
  e.targetId = ['branchId', 'memberId'];
  delete e.fields.borrowerId;
  e.derived = { borrowerId: 'targetId', joinedAt: 'sequence' };
  e.examples[0].sequence = 4;
  e.examples[0].then = { targetId: 'north:m-1', fields: { borrowerId: 'north:m-1', branchId: 'north', joinedAt: 4 } };
  return e;
};

// variants that must pass, as the worked example does
const passes = [
  ['0.4.0: a target id of several fields, joined, and the fields an edge derives', derivedEdge],
  ['0.4.0: a value holding the separator or the escape is written so it cannot collide', (d) => {
    const e = derivedEdge(d);
    e.examples[0].given.memberId = 'm:1%';
    e.examples[0].then.targetId = 'north:m%3A1%25';
    e.examples[0].then.fields.borrowerId = 'north:m%3A1%25';
  }],
  ['0.5.0: a note on a system, an edge and a flow', (d) => {
    const on = (kind, id) => ({ note: 'On purpose.', target: { kind, id }, resolved: true, decided: '2026-12-23' });
    d[ARCH].hotspots = { a: on('system', 'lending'), b: on('edge', 'member-becomes-borrower'), c: on('flow', d[ARCH].flows[0].id) };
  }],
];

// each case: a name, the check that must refuse it, a phrase its message must hold, and the break
const cases = [
  ['a note pinned to an edge that is not there', 'reference', 'edge "nowhere" is not in this document', (d) => {
    d[ARCH].hotspots = { a: { note: 'On purpose.', target: { kind: 'edge', id: 'nowhere' } } };
  }],
  ['a carrier named on an edge (decision 0033)', 'structure', 'queue', (d) => {
    edge(d[ARCH], 'welcome-mail').queue = 'mail-out';
  }],
  ['an internal edge without targetId', 'structure', "must have required property 'targetId'", (d) => {
    delete edge(d[ARCH], 'member-becomes-borrower').targetId;
  }],
  ['an output edge with a command', 'structure', 'must NOT be valid', (d) => {
    edge(d[ARCH], 'welcome-mail').to = { system: 'lending', command: 'register-borrower' };
  }],
  ["a system's document missing", 'document', 'does not exist', (d) => {
    d[ARCH].systems.lending.document.path = 'nowhere.eventmodel.json';
  }],
  ["a system's document not valid", 'document', 'not a valid EventModel document', (d) => {
    d[LENDING].events['loan-overdue'].public = { version: 0 };
  }],
  ['an edge naming an unknown system', 'reference', 'not in this document', (d) => {
    edge(d[ARCH], 'join').to.system = 'catalogue';
  }],
  ['an edge naming an unknown event', 'reference', 'has no event "member-renamed"', (d) => {
    edge(d[ARCH], 'welcome-mail').from.event = 'member-renamed';
  }],
  ['a flow naming an unknown edge', 'reference', 'edge "renewal" is not in this document', (d) => {
    d[ARCH].flows[0].edges.push('renewal');
  }],
  ['an edge from a system to itself', 'reference', 'to itself', (d) => {
    const e = edge(d[ARCH], 'member-becomes-borrower');
    e.to = { system: 'members', command: 'join-member' };
  }],
  ['rule 3: a private event', 'public', 'is not public in "members"', (d) => {
    delete d[MEMBERS].events['member-joined'].public;
  }],
  ['rule 3: the wrong version', 'public', 'at version 1, not 2', (d) => {
    edge(d[ARCH], 'member-becomes-borrower').from.version = 2;
  }],
  ['rule 3: a private command', 'public', 'command "register-borrower" is not public', (d) => {
    delete d[LENDING].commands['register-borrower'].public;
  }],
  ["rule 3: a call's answer not public", 'public', 'command "record-reminder" is not public', (d) => {
    delete d[LENDING].commands['record-reminder'].public;
  }],
  ['rule 2: a target id not from the source event', 'target-id', '"borrowerId" is not a field of event', (d) => {
    edge(d[ARCH], 'member-becomes-borrower').targetId = 'borrowerId';
  }],
  ['rule 1: a field the command lacks', 'fields', 'command "register-borrower" has no field "shelf"', (d) => {
    edge(d[ARCH], 'member-becomes-borrower').fields.shelf = 'branchId';
  }],
  ['rule 1: a field the event lacks', 'fields', 'event "member-joined" has no field "homeBranch"', (d) => {
    edge(d[ARCH], 'member-becomes-borrower').fields.branchId = 'homeBranch';
  }],
  ['rule 1: types differ', 'fields', '"daysOverdue" is string but "days" is integer', (d) => {
    field(d[LENDING].events['loan-overdue'].fields, 'daysOverdue').type = 'string';
  }],
  ['rule 1: a required command field unmapped', 'fields', 'needs "branchId"', (d) => {
    delete edge(d[ARCH], 'member-becomes-borrower').fields.branchId;
  }],
  ['rule 4: personal data into a system without erasure', 'personal-data',
    'declares no governed erasure', (d) => {
      d[LENDING].commands['register-borrower'].fields.push(
        { name: 'email', type: 'string', pii: true, piiSubject: 'borrowerId' });
      edge(d[ARCH], 'member-becomes-borrower').fields.email = 'email';
    }],
  ['rule 4: personal data into a field not marked personal', 'personal-data', 'is not marked pii', (d) => {
    d[LENDING].dataSubjects = { erasure: { roles: ['librarian'] } };
    d[LENDING].commands['register-borrower'].fields.push({ name: 'email', type: 'string' });
    edge(d[ARCH], 'member-becomes-borrower').fields.email = 'email';
  }],
  ['rule 4: personal data into a placeholder', 'personal-data', 'is a placeholder', (d) => {
    d[LENDING].events['loan-overdue'].fields.push(
      { name: 'email', type: 'string', pii: true, piiSubject: 'borrowerId' });
    d[ARCH].systems.fines.placeholder.accepts[0].fields.push({ name: 'email', type: 'string', pii: true,
      piiSubject: 'borrowerId' });
    edge(d[ARCH], 'overdue-fine').fields.email = 'email';
  }],
  ['6.1.0: a received command no edge reaches', 'received', 'no internal edge here ends at it', (d) => {
    d[ARCH].edges = d[ARCH].edges.filter((e) => e.id !== 'member-becomes-borrower');
    d[ARCH].flows = d[ARCH].flows.filter((f) => f.id !== 'joining');
  }],
  ['6.1.0: a received command not public', 'received', 'but it is not public', (d) => {
    delete d[LENDING].commands['register-borrower'].public;
  }],
  ['0.2.0: an example expecting a field nothing maps', 'examples', 'the command\'s fields are', (d) => {
    edge(d[ARCH], 'member-becomes-borrower').examples[0].then.fields.email = 'reader@example.org';
  }],
  ['0.2.0: an example with the wrong target', 'examples', 'the target id is "m-1", not "m-2"', (d) => {
    edge(d[ARCH], 'member-becomes-borrower').examples[0].then.targetId = 'm-2';
  }],
  ['0.2.0: an example giving a field the event lacks', 'examples', 'not a field of event "member-joined"', (d) => {
    edge(d[ARCH], 'member-becomes-borrower').examples[0].given.shelf = 'a';
  }],
  ['0.2.0: an example whose target field is empty', 'examples', 'is empty, so the command has no target', (d) => {
    edge(d[ARCH], 'member-becomes-borrower').examples[0].given.memberId = '';
  }],
  ['0.2.0: examples on an external edge', 'structure', 'must NOT be valid', (d) => {
    edge(d[ARCH], 'join').examples = [{ name: 'x', given: {}, then: { targetId: 'a', fields: {} } }];
  }],
  ['a flow whose edges do not connect', 'flow', 'starts in "lending"', (d) => {
    d[ARCH].flows[0].edges = ['join', 'overdue-fine'];
  }],
  ['a flow continuing after an output', 'flow', 'is an output', (d) => {
    d[ARCH].flows[1].edges = ['join', 'welcome-mail', 'member-becomes-borrower'];
  }],
  // 6.2.0: an expectation stated by a system named by path is held to its origin too (the release-only rules are
  // in links-check.test.js)
  ['6.2.0: a stated expectation the sender does not meet, by path', 'expects', 'has no field "branch"', (d) => {
    d[LENDING].expects = { 'library-members': { writtenAgainst: 'v1.0.0', events: [
      { event: 'member-joined', version: 1, fields: [{ name: 'branch', type: 'string' }] }] } };
  }],
  // 6.2.0: a public event may list the fields it publishes, by path too
  ['6.2.0: a published field the event does not have', 'public', 'publishes "branch", which is not one of', (d) => {
    d[MEMBERS].events['member-joined'].public.fields = ['memberId', 'branch'];
  }],
  ['6.2.0: an edge reading a field the sender does not publish, by path', 'public',
    'the edge reads "branchId", which "members" does not publish', (d) => {
      d[MEMBERS].events['member-joined'].public.fields = ['memberId'];
    }],
  ['0.4.0: an example with no sequence, on an edge deriving one', 'examples', 'carries no sequence', (d) => {
    delete derivedEdge(d).examples[0].sequence;
  }],
  ['0.4.0: an example giving a sequence the edge does not derive', 'examples', 'does not derive', (d) => {
    edge(d[ARCH], 'member-becomes-borrower').examples[0].sequence = 2;
  }],
  ['0.4.0: a joined target id with an empty value', 'examples', '"branchId" is empty, so the command has no target',
    (d) => {
      derivedEdge(d).examples[0].given.branchId = '';
    }],
  ['0.4.0: a joined target id expected with its separator unescaped', 'examples',
    'the target id is "north:m%3A1", not "north:m:1"', (d) => {
      const ex = derivedEdge(d).examples[0];
      ex.given.memberId = 'm:1';
      ex.then.targetId = 'north:m:1';
      ex.then.fields.borrowerId = 'north:m:1';
    }],
  ['0.4.0: a derived field the command lacks', 'fields', 'has no field "position"', (d) => {
    derivedEdge(d).derived.position = 'sequence';
  }],
  ['0.4.0: a field both mapped and derived', 'fields', 'is both mapped from "memberId" and derived', (d) => {
    derivedEdge(d).fields.borrowerId = 'memberId';
  }],
  ['0.4.0: the sequence into a text field', 'fields', 'but the sequence is one integer', (d) => {
    const e = derivedEdge(d);
    delete e.fields.branchId;
    e.derived.branchId = 'sequence';
  }],
  ['0.4.0: the target id into a number field', 'fields', 'but the target id is one string', (d) => {
    derivedEdge(d).derived.joinedAt = 'targetId';
  }],
  ['0.4.0: a derived value that is neither', 'structure', 'must be equal to one of the allowed values', (d) => {
    derivedEdge(d).derived.borrowerId = 'position';
  }],
  ['0.4.0: derived fields on an external edge', 'structure', 'must NOT be valid', (d) => {
    edge(d[ARCH], 'join').derived = { memberId: 'sequence' };
  }],
];

function run(name, mutate) {
  const docs = { [ARCH]: read(EXAMPLE, ARCH), [MEMBERS]: read(EXAMPLE, MEMBERS), [LENDING]: read(EXAMPLE, LENDING) };
  if (mutate) mutate(docs);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'architecture-check-'));
  try {
    for (const [f, doc] of Object.entries(docs)) fs.writeFileSync(path.join(dir, f), JSON.stringify(doc, null, 2));
    return check(path.join(dir, ARCH)).problems;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

let failed = 0;
const base = run('the worked example', null);
if (base.length) {
  failed++;
  console.log('FAIL the worked example is refused:');
  for (const p of base) console.log(`     [${p.rule}] ${p.at}: ${p.message}`);
} else {
  console.log('ok   the worked example passes');
}
for (const [name, mutate] of passes) {
  const problems = run(name, mutate);
  if (problems.length) {
    failed++;
    console.log(`FAIL ${name}: refused`);
    for (const p of problems) console.log(`     [${p.rule}] ${p.at}: ${p.message}`);
  } else {
    console.log(`ok   ${name}: passes`);
  }
}
for (const [name, rule, phrase, mutate] of cases) {
  const problems = run(name, mutate);
  const hit = problems.find((p) => p.rule === rule && p.message.includes(phrase));
  if (hit) {
    console.log(`ok   ${name}: [${rule}] ${hit.message}`);
  } else {
    failed++;
    console.log(`FAIL ${name}: wanted [${rule}] "${phrase}", got:`);
    for (const p of problems) console.log(`     [${p.rule}] ${p.at}: ${p.message}`);
    if (!problems.length) console.log('     nothing refused');
  }
}
console.log(`\n${cases.length + passes.length + 1 - failed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;

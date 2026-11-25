#!/usr/bin/env node
// Coordinating document 0.3.0 and EventModel 6.2.0's expects: the checker must be able to fail. The worked example
// (examples/links/) is put into two throwaway git repositories, one per system, each tagged v1.0.0, and checked
// through its installation map; it must pass. Then each case breaks one thing and must be refused by the check it
// names, with its own message (or, for a note, pass with that note).
//
//   node scripts/links-check.test.js      (npm run test:links)
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { check } = require('./architecture-check');

const EXAMPLE = path.join(__dirname, '..', 'examples', 'links');
const read = (f) => JSON.parse(fs.readFileSync(path.join(EXAMPLE, f), 'utf8'));
const edge = (arch, id) => arch.edges.find((e) => e.id === id);
const expectation = (d) => d.lending.expects['library-members'];

function docs() {
  return {
    members: read('members/members.eventmodel.json'),
    lending: read('lending/lending.eventmodel.json'),
    links: read('links.architecture.json'),
    map: read('installation.systems.json'),
  };
}

function git(dir, ...args) {
  execFileSync('git', ['-C', dir, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
}

// one repository per system, its document committed and tagged
function repo(dir, file, doc, tag) {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q');
  fs.writeFileSync(path.join(dir, file), JSON.stringify(doc, null, 2) + '\n');
  git(dir, 'add', file);
  git(dir, '-c', 'user.name=links-check', '-c', 'user.email=links-check@example.test', 'commit', '-q', '-m', 'release');
  git(dir, 'tag', tag);
}

// The connecting document names both systems by release, so it owns neither: checked alone it is asked only whether
// each of its links is right. A case about what lending is missing names lending (`judge`), as lending's own check
// would (docs/design-notes.md, "A connecting document is a view").
const LENDING = { judge: 'library-lending' };

// `ownView`: members' repository also holds a view of its own naming members by path (`ownView` is the document's
// path), listed by the installation, as a repository's own coordinating document is beside a connecting one.
// `history(dir, d)` moves the repositories on after v1.0.0, before the check.
function run(mutate, { withMap = true, judge, ownView, history } = {}) {
  const d = docs();
  if (mutate) mutate(d);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'links-check-'));
  try {
    repo(path.join(dir, 'members'), 'members.eventmodel.json', d.members, 'v1.0.0');
    repo(path.join(dir, 'lending'), 'lending.eventmodel.json', d.lending, 'v1.0.0');
    d.map.views = [];
    if (ownView) {
      fs.writeFileSync(path.join(dir, 'members', 'members.architecture.json'), JSON.stringify({
        $schema: d.links.$schema, architectureSchemaVersion: '0.3.0', id: 'library-members-own', name: 'Members',
        systems: { members: { name: 'Members', document: { path: ownView } } } }, null, 2));
      d.map.views.push('members/members.architecture.json');
    }
    if (history) history(dir, d);
    fs.writeFileSync(path.join(dir, 'links.architecture.json'), JSON.stringify(d.links, null, 2));
    fs.writeFileSync(path.join(dir, 'installation.systems.json'), JSON.stringify(d.map, null, 2));
    const options = withMap ? { systems: path.join(dir, 'installation.systems.json') } : {};
    if (judge) options.system = [judge];
    return check(path.join(dir, 'links.architecture.json'), options);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// two things lending may be missing: an expectation no edge carries, and one of a system no view names
function uncarried(d) {
  d.members.events['member-left'].public = { version: 1 };
  expectation(d).events.push({ event: 'member-left', version: 1, fields: [{ name: 'memberId', type: 'string' }] });
}
function elsewhere(d) {
  d.lending.expects['library-fines'] = { writtenAgainst: 'v1.0.0', events: [
    { event: 'fine-paid', version: 1, fields: [{ name: 'fineId', type: 'string' }] }] };
}

// each case: a name, the check that must refuse it, a phrase its message must hold, the break, and run options
const cases = [
  ['a system named by release, checked without the map', 'release', "needs the installation's map",
    null, { withMap: false }],
  ['a map with no entry for a system', 'release', 'has no checkout and document for "library-lending"', (d) => {
    delete d.map.systems['library-lending'];
  }],
  ['a tag the repository does not have', 'release', 'cannot read lending.eventmodel.json at v9.9.9', (d) => {
    d.links.systems.lending.release.tag = 'v9.9.9';
  }],
  ['a release whose document is another system', 'release', 'is "library-lending", not "library-loans"', (d) => {
    d.links.systems.lending.release.system = 'library-loans';
    d.map.systems['library-loans'] = d.map.systems['library-lending'];
  }],
  ['a released document that is not valid', 'document', 'not a valid EventModel document', (d) => {
    d.lending.expects['library-members'].events[0].version = 0;
  }],
  ['an expected field the sender does not have', 'expects', 'has no field "branch"', (d) => {
    expectation(d).events[0].fields.push({ name: 'branch', type: 'string' });
  }],
  ['an expected field retyped by the sender', 'expects', '"branchId" is string in "members", not integer', (d) => {
    expectation(d).events[0].fields.find((f) => f.name === 'branchId').type = 'integer';
  }],
  ['an expected field of the wrong cardinality', 'expects', '"memberId" is single in "members", not list', (d) => {
    expectation(d).events[0].fields.find((f) => f.name === 'memberId').cardinality = 'list';
  }],
  ['an expectation of a version the sender does not publish', 'expects', 'at version 1, not 2', (d) => {
    expectation(d).events[0].version = 2;
  }, LENDING],
  ['an expectation of an event the sender keeps private', 'expects', 'is not public in "members"', (d) => {
    expectation(d).events.push({ event: 'member-left', version: 1, fields: [{ name: 'memberId', type: 'string' }] });
  }, LENDING],
  ['an expectation nothing here carries', 'expects', 'but no edge here carries it to "lending"', uncarried, LENDING],
  ['an expectation of a system not in the document', 'expects', 'relies on "library-fines", which is not in',
    elsewhere, LENDING],
  ['a system expecting from itself', 'expects', 'expects from itself', (d) => {
    d.lending.expects['library-lending'] = { writtenAgainst: 'v1.0.0', events: [
      { event: 'loan-overdue', version: 1, fields: [{ name: 'loanId', type: 'string' }] }] };
  }, LENDING],
  ['an edge into a system that states no expectation for it', 'expects', 'states no expectation of "members"', (d) => {
    delete d.lending.expects;
  }],
  ['an edge reading a field the expectation does not list', 'expects', 'the edge reads "joinedOn"', (d) => {
    d.members.events['member-joined'].public.fields.push('joinedOn');
    d.lending.commands['register-borrower'].fields.push({ name: 'since', type: 'date', optional: true });
    edge(d.links, 'member-becomes-borrower').fields.since = 'joinedOn';
  }],
  // 6.2.0: the sender's own document says what leaves it
  ['a sender named by release that does not say what it publishes', 'public',
    'without the fields it publishes', (d) => {
      delete d.members.events['member-joined'].public.fields;
    }],
  ['an edge reading a field the sender does not publish', 'public',
    'the edge reads "joinedOn", which "members" does not publish', (d) => {
      d.lending.commands['register-borrower'].fields.push({ name: 'since', type: 'date', optional: true });
      edge(d.links, 'member-becomes-borrower').fields.since = 'joinedOn';
      expectation(d).events[0].fields.push({ name: 'joinedOn', type: 'date' });
    }],
  ['an expectation of a field the sender does not publish', 'expects',
    '"members" does not publish "joinedOn" of "member-joined"', (d) => {
      expectation(d).events[0].fields.push({ name: 'joinedOn', type: 'date' });
    }],
];

let failed = 0;
const base = run(null);
if (base.problems.length || base.notes.length) {
  failed++;
  console.log('FAIL the worked example is refused or noted:');
  for (const p of base.problems.concat(base.notes)) console.log(`     [${p.rule}] ${p.at}: ${p.message}`);
} else {
  console.log('ok   the worked example passes');
}
for (const [name, rule, phrase, mutate, opts] of cases) {
  const { problems } = run(mutate, opts);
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

// 0.3.0: one system named at a release in one view and by path in another is one document when they agree
{
  const same = run(null, { ownView: 'members.eventmodel.json' });
  if (!same.problems.length && !same.notes.length) {
    console.log('ok   members by path in its own view and at v1.0.0 here, the same document: passes');
  } else {
    failed++;
    console.log('FAIL members by path and at v1.0.0, the same document, is refused or noted:');
    for (const p of same.problems.concat(same.notes)) console.log(`     [${p.rule}] ${p.at}: ${p.message}`);
  }
}

// 0.3.0: a stale view. When views give one system different documents, the newest by history is read and the older
// view is checked against it: ratified with a note when its links hold, refused when one does not, and the views
// refused when which is newer cannot be told. The fixtures come in pairs: one breaks the link only in the newer
// document, the other only in the older, so a run reading the wrong document fails a case.
function commitMembers(dir, message) {
  const m = path.join(dir, 'members');
  git(m, 'add', 'members.eventmodel.json');
  git(m, '-c', 'user.name=links-check', '-c', 'user.email=links-check@example.test', 'commit', '-q', '-m', message);
}
function writeMembers(dir, doc, file = 'members.eventmodel.json') {
  fs.writeFileSync(path.join(dir, 'members', file), JSON.stringify(doc, null, 2) + '\n');
}
// members' document after v1.0.0, with a change
function moved(d, change) {
  const m = JSON.parse(JSON.stringify(d.members));
  m.description = 'Members, as it is now, after v1.0.0.';
  if (change) change(m);
  return m;
}
// the edge reads branchId: members stops publishing it, or (at v1.0.0) has not started
const branchKept = (m) => { m.events['member-joined'].public.fields = ['memberId']; };
const branchPublished = (m) => { m.events['member-joined'].public.fields = ['memberId', 'branchId']; };
const branchNotYet = (d) => branchKept(d.members);
// a release after v1.0.0
function release(dir, d, tag, change) {
  writeMembers(dir, moved(d, change));
  commitMembers(dir, tag);
  git(path.join(dir, 'members'), 'tag', tag);
}
// a history that does not hold v1.0.0: a commit with no parent
function diverge(dir, d, change) {
  git(path.join(dir, 'members'), 'checkout', '-q', '--orphan', 'elsewhere');
  writeMembers(dir, moved(d, change));
  commitMembers(dir, 'elsewhere');
}
// a second view, listed by the installation, naming members at a release
function otherView(dir, d, tag) {
  fs.writeFileSync(path.join(dir, 'other.architecture.json'), JSON.stringify({
    $schema: d.links.$schema, architectureSchemaVersion: '0.3.0', id: 'library-members-elsewhere',
    name: 'Members, elsewhere', systems: { members: { name: 'Members', release: { system: 'library-members', tag } } },
  }, null, 2));
  d.map.views.push('other.architecture.json');
}
const OWN = 'members.eventmodel.json';
const HERE = 'systems.members'; // the connecting document's naming of members
const IN_OWN = 'members/members.architecture.json: systems.members';
const IN_OTHER = 'other.architecture.json: systems.members';
const NOT_RATIFIED = ['views', 'so the view is not ratified'];
const UNPUBLISHED = ['public', 'the edge reads "branchId", which "members" does not publish'];

// each: a name, a break before v1.0.0 is tagged, the run's options, and what must happen: a note [at, phrases...]
// with nothing refused, or the refusals [rule, phrase] that must all be among the problems
const staleCases = [
  // by path in members' own view, against v1.0.0 here (landing-pages' own view beside system-links)
  ['by path, ahead of v1.0.0 with changes not committed, the link holding', null,
    { ownView: OWN, history: (dir, d) => writeMembers(dir, moved(d)) },
    { note: [HERE, 'ratified, its 2 links to it judged here hold', 'not released yet'] }],
  ['by path, ahead of v1.0.0 and committed, the link holding', null,
    { ownView: OWN, history: (dir, d) => { writeMembers(dir, moved(d)); commitMembers(dir, 'after'); } },
    { note: [HERE, 'ratified'] }],
  ['by path, ahead of v1.0.0, the link broken only in the newer', null,
    { ownView: OWN, history: (dir, d) => writeMembers(dir, moved(d, branchKept)) },
    { refused: [UNPUBLISHED, NOT_RATIFIED] }],
  ['by path, ahead of v1.0.0, the link broken only in the older', branchNotYet,
    { ownView: OWN, history: (dir, d) => writeMembers(dir, moved(d, branchPublished)) },
    { note: [HERE, 'ratified'] }],
  ['by path, behind v1.1.0 named here, the link broken only in the older', branchNotYet,
    { ownView: OWN, history: (dir, d) => {
      release(dir, d, 'v1.1.0', branchPublished);
      git(path.join(dir, 'members'), 'checkout', '-q', 'v1.0.0');
      d.links.systems.members.release.tag = 'v1.1.0';
    } },
    { note: [IN_OWN, 'none of this view\'s links to it was judged here'] }],
  ['by path, behind v1.1.0 with changes not committed', null,
    { ownView: OWN, history: (dir, d) => {
      release(dir, d, 'v1.1.0');
      git(path.join(dir, 'members'), 'checkout', '-q', 'v1.0.0');
      writeMembers(dir, moved(d, (m) => { m.description = 'Members, changed on an old commit.'; }));
      d.links.systems.members.release.tag = 'v1.1.0';
    } },
    { refused: [['views', 'has changes not committed']] }],
  ['by path, on a history that does not hold v1.0.0', null,
    { ownView: OWN, history: (dir, d) => diverge(dir, d) },
    { refused: [['views', 'their histories have diverged']] }],
  ['by path, a copy beside the map\'s document', null,
    { ownView: 'members-copy.eventmodel.json', history: (dir, d) => writeMembers(dir, moved(d), 'members-copy.eventmodel.json') },
    { refused: [['views', 'is not members.eventmodel.json, the document the installation\'s map gives']] }],
  // two releases (two views naming members at different tags)
  ['v1.0.0 here and v1.1.0 in another view, the link holding', null,
    { history: (dir, d) => { release(dir, d, 'v1.1.0'); otherView(dir, d, 'v1.1.0'); } },
    { note: [HERE, 'ratified, its 2 links to it judged here hold', 'bring it up to v1.1.0'] }],
  ['v1.0.0 here and v1.1.0 in another view, the link broken only in the newer', null,
    { history: (dir, d) => { release(dir, d, 'v1.1.0', branchKept); otherView(dir, d, 'v1.1.0'); } },
    { refused: [UNPUBLISHED, NOT_RATIFIED] }],
  ['v1.0.0 here and v1.1.0 in another view, the link broken only in the older', branchNotYet,
    { history: (dir, d) => { release(dir, d, 'v1.1.0', branchPublished); otherView(dir, d, 'v1.1.0'); } },
    { note: [HERE, 'ratified'] }],
  ['v1.1.0 here and v1.0.0 in another view, the link broken only in the older', branchNotYet,
    { history: (dir, d) => {
      release(dir, d, 'v1.1.0', branchPublished);
      otherView(dir, d, 'v1.0.0');
      d.links.systems.members.release.tag = 'v1.1.0';
    } },
    { note: [IN_OTHER, 'none of this view\'s links to it was judged here'] }],
  ['v1.0.0 here and v1.1.0 in another view, on histories that have diverged', null,
    { history: (dir, d) => {
      diverge(dir, d);
      git(path.join(dir, 'members'), 'tag', 'v1.1.0');
      otherView(dir, d, 'v1.1.0');
    } },
    { refused: [['views', 'their histories have diverged']] }],
];
for (const [name, mutate, opts, want] of staleCases) {
  const { problems, notes } = run(mutate, opts);
  let shown = null;
  if (want.note) {
    const [at, ...phrases] = want.note;
    const hit = notes.find((n) => n.rule === 'views' && n.at === at && phrases.every((p) => n.message.includes(p)));
    if (hit && !problems.length) shown = `[views] ${hit.at}: ${hit.message}`;
  } else {
    const hits = want.refused.map(([rule, phrase]) => problems.find((p) => p.rule === rule && p.message.includes(phrase)));
    if (hits.every(Boolean)) shown = hits.map((h) => `[${h.rule}] ${h.message}`).join(' / ');
  }
  if (shown) {
    console.log(`ok   ${name}: ${shown}`);
  } else {
    failed++;
    console.log(`FAIL ${name}: wanted ${JSON.stringify(want)}, got:`);
    for (const p of problems) console.log(`     REFUSED [${p.rule}] ${p.at}: ${p.message}`);
    for (const n of notes) console.log(`     NOTE [${n.rule}] ${n.at}: ${n.message}`);
  }
}

// 0.3.0: the connecting document checked alone judges no system, so it is not refused for what lending is missing:
// a correct view need not be the whole picture. Lending's own check (the cases above) is.
for (const [name, mutate] of [['an expectation no edge carries', uncarried], ['one of a system no view names', elsewhere]]) {
  const { problems } = run(mutate);
  if (!problems.length) {
    console.log(`ok   checked alone, the connecting document is not refused for ${name}`);
  } else {
    failed++;
    console.log(`FAIL checked alone, the connecting document is refused for ${name}:`);
    for (const p of problems) console.log(`     [${p.rule}] ${p.at}: ${p.message}`);
  }
}

// a note, not a refusal: an expectation written against another tag than the one named here
{
  const { problems, notes } = run((d) => { expectation(d).writtenAgainst = 'v0.9.0'; });
  const hit = notes.find((n) => n.rule === 'expects' && n.message.includes('written against v0.9.0'));
  if (hit && !problems.length) {
    console.log(`ok   an expectation written against an older tag is a note: ${hit.message}`);
  } else {
    failed++;
    console.log('FAIL an expectation written against an older tag: wanted one note and no refusal, got:');
    for (const p of problems.concat(notes)) console.log(`     [${p.rule}] ${p.at}: ${p.message}`);
  }
}

console.log(`\n${cases.length + staleCases.length + 5 - failed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;

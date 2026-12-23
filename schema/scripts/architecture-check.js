#!/usr/bin/env node
// Checks connecting documents (architecture.schema.json; each is a view of how some systems work together) and
// the EventModel documents they name.
//
//   node scripts/architecture-check.js [<connecting-document.json>] [--systems <map.json>]
//        [--system <document id>]... [--reach short|full|complete] [--json]
//
// Exit 0 when nothing is refused, 1 when something is, 2 on a usage error. Each problem names the check it
// failed (in brackets) and where; a note (re-check something) does not fail. Then the systems judged, and a coupling
// report: per system, the edges into and out of it, and the systems it depends on.
//
// --systems is the installation's own map (0.3.0): the views (connecting documents) it holds, and where each
// system named by release is:
//   { "views": [ "<a connecting document, relative to the map>", ... ],
//     "systems": { "<document id>": { "checkout": "<a local clone, relative to the map>",
//                                     "document": "<the EventModel document's path in that repository>" } } }
// A system named by release is read as its document was at that tag (git show <tag>:<document>). Two views name
// the same system when they name the same document id.
//
// What is checked, and how far it reaches (docs/design-notes.md, "A connecting document is a view"). A check answers about what it was given: the document given, and the views the map lists.
//   - The document given: is each of its links right (every one), and do its flows connect. The systems it names by
//     path (its own) are judged, at the reach asked.
//   - --system <document id>: that system is judged instead, at the reach asked.
//   - Nothing named (no document, no --system): the whole installation, complete.
// Judging a system asks the "is anything missing?" rules of it (received, expects) over every link into it in every
// view read, and checks each of those links. The reach says which systems are judged:
//   short     (the default) the systems named;
//   full      and everything they depend on, upstream, all the way;
//   complete  and everything connected to them, following links either way until no link leaves the set, with every
//             link touching the set (outputs included) and the flows of the views holding them. With nothing named:
//             every system any view names, and every system the map lists must be named by some view.
// Each system is judged once, and read at one document per run.
//
// The checks (docs/design-notes.md, "Coordinating documents"):
//   structure      each view read against architecture.schema.json
//   document       (1) each system's EventModel document exists and is valid against eventmodeling.schema.json
//                  (one another view names: when a link judged needs it, or the whole installation is checked)
//   reference      every system, edge and flow id an edge or flow names exists in its view, once
//   public         (2, rule 3) an edge uses only events and commands its system marks public, at that version.
//                  (6.2.0) A public event that lists the fields it publishes lists only its own fields, and an edge
//                  from it reads only those; a system named by release lists them for each event an edge uses.
//   target-id      (3, rule 2) an internal edge's targetId names fields of the source event
//   fields         (4, rule 1) every mapped field exists on both sides with the same type, and every required
//                  field of the receiving command is mapped. (0.4.0) A derived field is a field of the command, of
//                  the type it takes (the target id a string, the sequence an integer), and is not mapped as well
//   personal-data  (5, rule 4) a personal field crosses only into a system that declares governed erasure,
//                  and into a field marked personal there too
//   flow           (7) each flow's edges connect in order
//   received       (6.1.0) a judged system's stateChange slice with neither a screen nor an ingress is started by
//                  another system: its command is public, and an internal edge in a view read ends at it
//   examples       (0.2.0) each internal edge's examples hold: the sender publishes only the fields its public marker
//                  lists (6.2.0), or else those some edge from that event maps (the edgeMessage), and the
//                  translation of what it publishes is exactly `then`. (0.4.0) An example gives a sequence exactly
//                  when its edge derives one
//   release        (0.3.0) a system named by release is found through the map, and its document at that tag is the
//                  system it claims to be (its id)
//   expects        (0.3.0, EventModel 6.2.0) an expectation matches its origin's document: that event at that version,
//                  each relied-on field of the same type, and published when the origin lists what it publishes. A
//                  judged system's expectations name a system in a view read, are carried to it by an edge, and are
//                  never of itself. An edge into a system its view names by release is one it states an expectation
//                  for, and reads only the fields listed. An expectation written against another tag than the one
//                  read is a note.
//   views          (0.3.0) the views read do not contradict: an edge id is one link (the same ends, the same
//                  translation) in every view, and each system is one document in a run. When views give one
//                  system different documents, the newest is read, found by history: a release is its tag's
//                  commit; a document by path is the map's document for that system in a checkout, at its HEAD,
//                  or newer than HEAD when it has changes not committed; the older is the ancestor. A view naming
//                  an older document is stale: its links judged here are checked against the newer, and it is
//                  ratified with a note when they hold (refused when one does not). When which is newer cannot be
//                  told (diverged histories, a copy that is not the map's document), the views are refused.
//   reach          (0.3.0) a system named with --system is named by some view read
//   complete       (0.3.0) with nothing named, every system the installation's map lists is named by some view
//
// Not yet (step 2): a document replacing a placeholder honours its contract (6). Split documents (a manifest)
// are not read yet: a system's document is one file.
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const Ajv2020 = require('ajv/dist/2020').default;
const addFormats = require('ajv-formats').default;

const SCHEMA_DIR = path.join(__dirname, '..');
const REACHES = ['short', 'full', 'complete'];

function loadJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function validator(schemaFile) {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  addFormats(ajv);
  return ajv.compile(loadJson(path.join(SCHEMA_DIR, schemaFile)));
}

let validateArchitecture;
let validateEventModel;

function ajvMessages(errors) {
  return (errors || []).map((e) => `${e.instancePath || '/'} ${e.message}` +
    (e.params && e.params.additionalProperty ? ` (${e.params.additionalProperty})` : ''));
}

// A system's contract: its events and commands, each with fields and its public marker, and whether it
// declares governed erasure.
function documentContract(doc) {
  const events = {};
  for (const [id, ev] of Object.entries(doc.events || {})) {
    events[id] = { fields: ev.fields, public: ev.public };
  }
  const commands = {};
  for (const [id, cmd] of Object.entries(doc.commands || {})) {
    commands[id] = { fields: cmd.fields, public: cmd.public };
  }
  // commands whose slice names neither a screen nor an ingress: another system sends them (6.1.0)
  const received = [];
  for (const s of doc.slices || []) {
    if (s.pattern === 'stateChange' && !s.screenId && !s.ingressId && !received.includes(s.commandId)) {
      received.push(s.commandId);
    }
  }
  return { id: doc.id, events, commands, received, erasure: !!(doc.dataSubjects && doc.dataSubjects.erasure),
    expects: doc.expects || {}, placeholder: false };
}

// (0.3.0) a system named by release: its document as it was at that tag, found through the installation's map
function releasedDocument(release, map, mapBase) {
  const entry = map[release.system];
  if (!entry || !entry.checkout || !entry.document) {
    return { problem: `the installation's map (--systems) has no checkout and document for "${release.system}"` };
  }
  const checkout = path.resolve(mapBase, entry.checkout);
  const where = `${release.tag}:${entry.document}`;
  let text;
  try {
    text = execFileSync('git', ['-C', checkout, 'show', where],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
  } catch (err) {
    const why = err.stderr ? String(err.stderr).trim().split('\n')[0] : err.message;
    return { problem: `cannot read ${entry.document} at ${release.tag} in its checkout: ${why}` };
  }
  try {
    return { doc: JSON.parse(text), where };
  } catch (err) {
    return { problem: `${entry.document} at ${release.tag} cannot be read as JSON: ${err.message}` };
  }
}

function gitOut(dir, args) {
  return execFileSync('git', ['-C', dir, ...args],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }).trim();
}

const shortSha = (sha) => sha.slice(0, 7);

// (0.3.0) is commit a an ancestor of commit b? Asked of each checkout until one can answer: git says no with exit 1,
// and anything else (a commit that checkout does not hold) is not an answer.
function isAncestor(a, b, repos) {
  let why = '';
  for (const r of repos) {
    try {
      execFileSync('git', ['-C', r, 'merge-base', '--is-ancestor', a, b], { stdio: ['ignore', 'ignore', 'pipe'] });
      return { yes: true };
    } catch (err) {
      if (err.status === 1) return { yes: false };
      why = err.stderr ? String(err.stderr).trim().split('\n')[0] : err.message;
    }
  }
  return { problem: `git cannot compare ${shortSha(a)} and ${shortSha(b)} in any checkout read (${why})` };
}

// (0.3.0) which of two places in a system's history is newer: { order: 1 } when a is, { order: -1 } when b is, or
// why it cannot be told. A place is { repo, sha, ahead }: ahead when a document by path has changes not committed.
function newer(a, b) {
  if (a.problem) return { problem: a.problem };
  if (b.problem) return { problem: b.problem };
  if (a.sha === b.sha) {
    if (a.ahead !== b.ahead) return { order: a.ahead ? 1 : -1 };
    return { problem: a.ahead ? `both have changes not committed on ${shortSha(a.sha)}`
      : `both are at ${shortSha(a.sha)}, so one commit holds two different documents for one system` };
  }
  const repos = [...new Set([a.repo, b.repo])];
  const up = isAncestor(a.sha, b.sha, repos);
  if (up.problem) return up;
  if (up.yes) {
    return a.ahead ? { problem: `the older, at ${shortSha(a.sha)}, has changes not committed` } : { order: -1 };
  }
  const down = isAncestor(b.sha, a.sha, repos);
  if (down.problem) return down;
  if (down.yes) {
    return b.ahead ? { problem: `the older, at ${shortSha(b.sha)}, has changes not committed` } : { order: 1 };
  }
  return { problem: `their histories have diverged: neither ${shortSha(a.sha)} nor ${shortSha(b.sha)} comes ` +
    'before the other' };
}

// a placeholder publishes exactly the fields it lists (6.2.0: as a public marker's fields)
function placeholderContract(ph) {
  const events = {};
  for (const ev of ph.publishes || []) {
    const names = (ev.fields || []).map((f) => f.name);
    events[ev.event] = { fields: ev.fields || [],
      public: names.length ? { version: ev.version, fields: names } : { version: ev.version } };
  }
  const commands = {};
  for (const cmd of ph.accepts || []) {
    commands[cmd.command] = { fields: cmd.fields || [], public: { version: cmd.version || 1 } };
  }
  return { events, commands, received: [], erasure: false, expects: {}, placeholder: true };
}

function fieldNamed(fields, name) {
  return (fields || []).find((f) => f.name === name);
}

// The fields an edge reads of its source event: those it maps, and its target id
function readsOf(edge) {
  return new Set([...Object.values(edge.fields || {}), ...[].concat(edge.targetId || [])]);
}

// The fields a sender publishes of one event (its edgeMessage's data). Since 6.2.0, those its public marker lists,
// when it lists them: the sender's own document says. Otherwise (6.1.0) those some internal edge from that event, at
// that version, maps. Nothing else of the event leaves. (`edges` are one document's; the checker itself reads them
// across every view it reads.)
function published(edges, from, ev) {
  if (ev && ev.public && Array.isArray(ev.public.fields)) return new Set(ev.public.fields);
  const names = new Set();
  for (const e of edges) {
    if (e.kind !== 'internal' || !e.from) continue;
    if (e.from.system !== from.system || e.from.event !== from.event || e.from.version !== from.version) continue;
    for (const n of readsOf(e)) names.add(n);
  }
  return names;
}

// (0.4.0) One value of a target id of several fields: a string as it is, a number written plainly; anything else,
// or an empty string, is none.
function targetPart(v) {
  if (typeof v === 'string') return v === '' ? null : v;
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return null;
}

// (0.4.0) A target id of several fields: each value with % written %25 and : written %3A, joined by : in the order
// the edge lists them, so two different sets of values never make one id.
function joinTarget(parts) {
  return parts.map((p) => p.replace(/%/g, '%25').replace(/:/g, '%3A')).join(':');
}

// One edge's translation of a source event's data, as a receiver makes it: only what the sender published reaches
// it. Generators implement exactly this; the examples hold them to it. `sequence` is the source event's position in
// its stream (0.4.0), which the message carries beside the data.
function translate(edge, publishedNames, given, sequence) {
  const sent = {};
  for (const [k, v] of Object.entries(given)) if (publishedNames.has(k)) sent[k] = v;
  const targets = [].concat(edge.targetId);
  let targetId;
  if (targets.length === 1) {
    const id = sent[targets[0]];
    if (id === undefined || id === null || id === '') {
      return { problem: `"${targets[0]}" is empty, so the command has no target and is dropped` };
    }
    targetId = String(id);
  } else {
    const parts = [];
    for (const t of targets) {
      const p = targetPart(sent[t]);
      if (p === null) return { problem: `"${t}" is empty, so the command has no target and is dropped` };
      parts.push(p);
    }
    targetId = joinTarget(parts);
  }
  const fields = {};
  for (const [cmdField, evField] of Object.entries(edge.fields)) {
    if (evField in sent) fields[cmdField] = sent[evField];
  }
  for (const [cmdField, what] of Object.entries(edge.derived || {})) {
    if (what === 'targetId') {
      fields[cmdField] = targetId;
    } else if (what === 'sequence') {
      if (!Number.isInteger(sequence) || sequence < 1) {
        return { problem: `the message carries no sequence, which "${cmdField}" takes: it is kept as a dead letter, ` +
          'never sent without it' };
      }
      fields[cmdField] = sequence;
    }
  }
  return { targetId, fields };
}

function sorted(obj) {
  return Object.fromEntries(Object.entries(obj || {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

function check(file, options = {}) {
  validateArchitecture = validateArchitecture || validator('architecture.schema.json');
  validateEventModel = validateEventModel || validator('eventmodeling.schema.json');
  const problems = [];
  const notes = [];
  const said = new Set();
  const once = (list, rule, at, message) => {
    const key = JSON.stringify([rule, at, message]);
    if (said.has(key)) return;
    said.add(key);
    list.push({ rule, at, message });
  };
  const refuse = (rule, at, message) => once(problems, rule, at, message);
  const note = (rule, at, message) => once(notes, rule, at, message);

  const named = [].concat(options.system || []);
  const nothingNamed = !file && !named.length;
  const reach = options.reach || (nothingNamed ? 'complete' : 'short');
  const result = (coupled, judged) => ({ problems, notes, reach, judged: judged || [], coupling: coupled || {} });
  if (!REACHES.includes(reach)) {
    refuse('reach', '--reach', `"${reach}" is not a reach: short, full or complete`);
    return result();
  }
  if (nothingNamed && reach !== 'complete') {
    refuse('reach', '--reach', 'with nothing named the check is the whole installation, which is complete');
    return result();
  }

  // (0.3.0) the installation's map: its views, and where each system named by release is
  let map = null;
  let mapBase = null;
  let mapViews = [];
  if (options.systems) {
    try {
      const m = loadJson(options.systems);
      map = m.systems || {};
      mapBase = path.dirname(path.resolve(options.systems));
      mapViews = (m.views || []).map((v) => path.resolve(mapBase, v));
    } catch (err) {
      refuse('release', options.systems, `the installation's map cannot be read: ${err.message}`);
      return result();
    }
  }
  if (!file && !map) {
    refuse('reach', '-', "nothing to check: give a connecting document, or the installation's map (--systems)");
    return result();
  }

  // the views read: the document given, then each the map lists
  const views = [];
  const atIn = (v, rest) => (v.given ? rest : `${v.label}: ${rest}`);
  const whereView = (v) => (v.given ? 'the document given' : `"${v.label}"`);
  function readView(f, given) {
    const label = given ? '' : path.relative(mapBase, f).split(path.sep).join('/');
    const where = given ? file : label;
    let arch;
    try {
      arch = loadJson(f);
    } catch (err) {
      refuse('structure', where, `cannot be read as JSON: ${err.message}`);
      return null;
    }
    if (!validateArchitecture(arch)) {
      for (const m of ajvMessages(validateArchitecture.errors)) refuse('structure', where, m);
      return null;
    }
    return { file: f, given, label, arch, keys: {}, unresolved: {} };
  }
  if (file) {
    const v = readView(path.resolve(file), true);
    if (!v) return result();
    views.push(v);
  }
  for (const f of mapViews) {
    if (views.some((v) => v.file === f)) continue;
    const v = readView(f, false);
    if (v) views.push(v);
  }
  const given = file ? views[0] : null;
  const many = views.length > 1;

  // each view's systems, by document id; a placeholder is its view's own
  const sources = {}; // document id -> [{ view, key, sys, at }]
  const parsed = {}; // a document's path -> { doc } or { problem }
  function parseFile(p) {
    if (!(p in parsed)) {
      if (!fs.existsSync(p) || !fs.statSync(p).isFile()) {
        parsed[p] = { problem: 'does not exist' };
      } else {
        try {
          parsed[p] = { doc: loadJson(p) };
        } catch (err) {
          parsed[p] = { problem: `cannot be read as JSON: ${err.message}` };
        }
      }
    }
    return parsed[p];
  }
  for (const v of views) {
    for (const [key, sys] of Object.entries(v.arch.systems)) {
      const at = atIn(v, `systems.${key}`);
      let id;
      if (sys.placeholder) {
        id = `${v.label || '(the document given)'}#${key}`;
      } else if (sys.release) {
        id = sys.release.system;
      } else {
        const got = parseFile(path.resolve(path.dirname(v.file), sys.document.path));
        if (got.problem) {
          // refused at once in the document given; in another view, only once a link judged here needs it
          const problem = { at, message: `its document ${sys.document.path} ${got.problem}` };
          if (v.given) refuse('document', problem.at, problem.message);
          else v.unresolved[key] = problem;
          continue;
        }
        id = got.doc.id;
      }
      v.keys[key] = id;
      (sources[id] = sources[id] || []).push({ view: v, key, sys, at });
    }
  }
  const isNamed = (id) => id in sources;
  const nameOf = (id) => {
    if (given) for (const [k, v] of Object.entries(given.keys)) if (v === id) return k;
    return sources[id] ? sources[id][0].key : id;
  };
  const atSys = (id) => {
    if (given) for (const [k, v] of Object.entries(given.keys)) if (v === id) return `systems.${k}`;
    return sources[id] ? sources[id][0].at : id;
  };

  // one document per system per run
  const loaded = new Map();
  const checked = {}; // a document's path -> its validation messages
  function loadSource(src) {
    if (loaded.has(src)) return loaded.get(src);
    let got = null;
    const { sys, at } = src;
    if (sys.placeholder) {
      got = { contract: Object.assign(placeholderContract(sys.placeholder), { id: src.view.keys[src.key] }),
        text: null, where: 'a placeholder' };
    } else if (sys.release) {
      if (!map) {
        refuse('release', at, 'is named by release, so the check needs the installation\'s map of where each ' +
          'system\'s repository is (--systems <file>)');
      } else {
        const r = releasedDocument(sys.release, map, mapBase);
        if (r.problem) {
          refuse('release', at, r.problem);
        } else if (!validateEventModel(r.doc)) {
          for (const m of ajvMessages(validateEventModel.errors)) {
            refuse('document', at, `its document at ${r.where} is not a valid EventModel document: ${m}`);
          }
        } else if (r.doc.id !== sys.release.system) {
          refuse('release', at, `its document at ${r.where} is "${r.doc.id}", not "${sys.release.system}"`);
        } else {
          got = { contract: Object.assign(documentContract(r.doc), { release: sys.release }),
            text: JSON.stringify(r.doc), where: `at ${sys.release.tag}` };
        }
      }
    } else {
      const p = path.resolve(path.dirname(src.view.file), sys.document.path);
      const doc = parsed[p].doc;
      if (!(p in checked)) checked[p] = validateEventModel(doc) ? [] : ajvMessages(validateEventModel.errors);
      if (checked[p].length) {
        for (const m of checked[p]) {
          refuse('document', at, `its document ${sys.document.path} is not a valid EventModel document: ${m}`);
        }
      } else {
        got = { contract: documentContract(doc), text: JSON.stringify(doc), where: sys.document.path };
      }
    }
    loaded.set(src, got);
    return got;
  }
  // (0.3.0) where a system's document stands in that system's history: a release, its tag's commit; a document by
  // path, its checkout's HEAD (ahead of it when the document has changes not committed), but only when it is the
  // document the installation's map gives for that system, so a copy saved elsewhere is never taken for the newest
  const places = new Map();
  function placeOf(src, id) {
    if (places.has(src)) return places.get(src);
    let place;
    const entry = map && map[id];
    if (src.sys.release) {
      const checkout = path.resolve(mapBase, entry.checkout);
      try {
        place = { repo: checkout, sha: gitOut(checkout, ['rev-parse', '--verify', '-q', `${src.sys.release.tag}^{commit}`]),
          ahead: false };
      } catch (err) {
        place = { problem: `${src.sys.release.tag} is not a commit in its checkout` };
      }
    } else {
      const p = path.resolve(path.dirname(src.view.file), src.sys.document.path);
      const shown = src.sys.document.path;
      const dir = path.dirname(p);
      if (!entry || !entry.checkout || !entry.document) {
        place = { problem: `${shown} is named by path, and the installation's map has no checkout and document for ` +
          `"${id}" to place it in that system's history` };
      } else {
        try {
          const repo = gitOut(dir, ['rev-parse', '--show-toplevel']);
          const sha = gitOut(dir, ['rev-parse', '--verify', '-q', 'HEAD^{commit}']);
          const rel = gitOut(dir, ['rev-parse', '--show-prefix']) + path.basename(p);
          const want = entry.document.replace(/\\/g, '/').replace(/^\.\//, '');
          if (rel !== want) {
            place = { problem: `${shown}${rel === shown ? '' : ` (${rel} in its repository)`} is not ${want}, the ` +
              `document the installation's map gives for "${id}", so where it stands in that system's history ` +
              'cannot be told' };
          } else {
            // compared as JSON, so line endings and spacing do not count as a change
            let atHead = null;
            try {
              atHead = JSON.stringify(JSON.parse(gitOut(dir, ['show', `HEAD:./${path.basename(p)}`])));
            } catch (err) {
              atHead = null;
            }
            place = { repo, sha, ahead: atHead !== JSON.stringify(parsed[p].doc) };
          }
        } catch (err) {
          place = { problem: `${shown} is not in a git repository with a commit, so where it stands in that ` +
            "system's history cannot be told" };
        }
      }
    }
    places.set(src, place);
    return place;
  }

  // one document per system per run: when views give it different documents, the newest; a view naming an older
  // one is stale, and is told at the end whether its links judged here held against the newer
  const contracts = new Map();
  const stale = [];
  function contractOf(id) {
    if (id === undefined || id === null) return null;
    if (contracts.has(id)) return contracts.get(id);
    contracts.set(id, null);
    const read = [];
    for (const src of sources[id] || []) {
      const got = loadSource(src);
      if (got) read.push({ got, src });
    }
    if (!read.length) return null;
    const firsts = []; // the first view read giving each different document
    for (const r of read) if (r.got.text === null || !firsts.some((f) => f.got.text === r.got.text)) firsts.push(r);
    let newest = firsts[0];
    let untold = false;
    const differ = (a, b, why) => {
      refuse('views', a.src.at, `"${a.src.key}" is ${a.got.where} here, and ${b.got.where} in ` +
        `${whereView(b.src.view)}, which differ, and which is newer cannot be told: ${why}. A run reads each ` +
        'system at one document');
      untold = true;
    };
    for (const f of firsts.slice(1)) {
      const n = newer(placeOf(f.src, id), placeOf(newest.src, id));
      if (n.problem) differ(f, newest, n.problem);
      else if (n.order > 0) newest = f;
    }
    if (!untold) {
      for (const f of firsts) {
        if (f === newest) continue;
        const n = newer(placeOf(newest.src, id), placeOf(f.src, id));
        if (n.problem || n.order < 0) differ(f, newest, n.problem || 'their order is not consistent');
      }
    }
    const c = newest.got.contract;
    for (const r of read) {
      // the release of the very document read; an older release is never taken for the one read
      if (r.got.text === newest.got.text) {
        if (!c.release && r.got.contract.release) c.release = r.got.contract.release;
      } else if (!untold) {
        stale.push({ id, src: r.src, older: r.got, newer: newest });
      }
    }
    contracts.set(id, c);
    return c;
  }

  // every link in every view read, its ends as document ids
  const links = [];
  for (const v of views) {
    v.edgeById = {};
    const known = (key, at) => {
      if (key in v.arch.systems) return v.keys[key];
      refuse('reference', at, `system "${key}" is not in this document`);
      return undefined;
    };
    for (const [i, edge] of (v.arch.edges || []).entries()) {
      if (v.edgeById[edge.id]) refuse('reference', atIn(v, `edges[${i}]`), `edge id "${edge.id}" is used twice`);
      v.edgeById[edge.id] = edge;
      const at = atIn(v, `edges.${edge.id}`);
      const keys = [edge.from && edge.from.system, edge.to && edge.to.system, ...(edge.answers || []).map((a) => a.system)];
      links.push({ view: v, edge,
        from: edge.from ? known(edge.from.system, `${at}.from`) : undefined,
        to: edge.to ? known(edge.to.system, `${at}.to`) : undefined,
        answers: (edge.answers || []).map((a, k) => known(a.system, `${at}.answers[${k}]`)),
        unresolved: keys.filter((k) => k && k in v.unresolved) });
    }
  }

  // who feeds whom: an internal edge, and a call whose answer comes back into another system
  const feeders = new Map();
  const fed = new Map();
  const join = (m, a, b) => {
    if (!m.has(a)) m.set(a, new Set());
    m.get(a).add(b);
  };
  for (const l of links) {
    const into = l.edge.kind === 'internal' ? [l.to] : (l.edge.shape === 'call' ? l.answers : []);
    for (const t of into) {
      if (l.from === undefined || t === undefined || t === l.from) continue;
      join(feeders, t, l.from);
      join(fed, l.from, t);
    }
  }

  // the systems judged: the ones named, and as far as the reach goes
  let seeds = [];
  if (named.length) {
    for (const id of named) {
      if (isNamed(id)) seeds.push(id);
      else refuse('reach', `--system ${id}`, `"${id}" is not named in any view read: give a system's document id`);
    }
  } else if (given) {
    seeds = Object.entries(given.arch.systems).filter(([, s]) => s.document).map(([k]) => given.keys[k])
      .filter((id) => id !== undefined);
  } else {
    seeds = Object.keys(sources);
    for (const id of Object.keys(map || {})) {
      if (!isNamed(id)) {
        refuse('complete', `installation map: systems.${id}`, `the installation lists "${id}", but no view names ` +
          'it, so nothing checks it: name it in a view, with its links, or take it out of the map');
      }
    }
  }
  const judged = [...new Set(seeds)];
  const inSet = new Set(judged);
  if (reach !== 'short') {
    for (let i = 0; i < judged.length; i++) {
      const next = [...(feeders.get(judged[i]) || [])];
      if (reach === 'complete') next.push(...(fed.get(judged[i]) || []));
      for (const n of next) {
        if (!inSet.has(n)) {
          inSet.add(n);
          judged.push(n);
        }
      }
    }
  }
  const judgedLinks = links.filter((l) => nothingNamed || (given && l.view === given) || inSet.has(l.to) ||
    l.answers.some((a) => inSet.has(a)) || (reach === 'complete' && inSet.has(l.from)));
  // a document another view could not resolve matters only to a link judged here; to the whole installation, always
  for (const l of judgedLinks) {
    for (const key of l.unresolved) refuse('document', l.view.unresolved[key].at, l.view.unresolved[key].message);
  }
  if (nothingNamed) {
    for (const v of views) for (const p of Object.values(v.unresolved)) refuse('document', p.at, p.message);
  }

  // the document given names its systems' documents whether or not a link uses them
  if (given) for (const id of Object.values(given.keys)) contractOf(id);

  // (6.2.0) a public event's published fields are its own fields
  for (const id of new Set([...judged, ...(given ? Object.values(given.keys) : [])])) {
    const c = contractOf(id);
    if (!c || c.placeholder) continue;
    for (const [evId, ev] of Object.entries(c.events)) {
      for (const name of (ev.public && ev.public.fields) || []) {
        if (!fieldNamed(ev.fields, name)) {
          refuse('public', `${atSys(id)}.events.${evId}`, `event "${evId}" publishes "${name}", which is not one ` +
            'of its fields');
        }
      }
    }
  }

  // what a sender publishes of one event, across every view read
  function publishedOf(fromId, event, version, ev) {
    if (ev && ev.public && Array.isArray(ev.public.fields)) return new Set(ev.public.fields);
    const names = new Set();
    for (const l of links) {
      if (l.edge.kind !== 'internal' || l.from !== fromId || l.edge.from.event !== event ||
        l.edge.from.version !== version) continue;
      for (const n of readsOf(l.edge)) names.add(n);
    }
    return names;
  }

  // (0.3.0) one stated expectation, against its origin's document; true when the event itself resolves
  function matchExpectation(rid, other, exp, i) {
    const origin = contractOf(other);
    if (!origin) return false;
    const oname = nameOf(other);
    if (origin.release && origin.release.tag !== exp.writtenAgainst) {
      note('expects', `${atSys(rid)}.expects.${other}`, `written against ${exp.writtenAgainst}, and this run reads ` +
        `${origin.release.tag}: re-check it`);
    }
    const want = exp.events[i];
    const eat = `${atSys(rid)}.expects.${other}.events[${i}]`;
    const ev = origin.events[want.event];
    if (!ev) {
      refuse('expects', eat, `"${oname}" has no event "${want.event}"`);
      return false;
    }
    if (!ev.public) {
      refuse('expects', eat, `event "${want.event}" is not public in "${oname}"`);
      return false;
    }
    if (ev.public.version !== want.version) {
      refuse('expects', eat, `event "${want.event}" is public in "${oname}" at version ${ev.public.version}, ` +
        `not ${want.version}`);
      return false;
    }
    for (const f of want.fields) {
      const fat = `${eat}.fields.${f.name}`;
      const have = fieldNamed(ev.fields, f.name);
      if (!have) {
        refuse('expects', fat, `"${oname}"'s "${want.event}" has no field "${f.name}"`);
        continue;
      }
      if (have.type !== f.type) refuse('expects', fat, `"${f.name}" is ${have.type} in "${oname}", not ${f.type}`);
      if (f.cardinality && (have.cardinality || 'single') !== f.cardinality) {
        refuse('expects', fat, `"${f.name}" is ${have.cardinality || 'single'} in "${oname}", not ${f.cardinality}`);
      }
      if (Array.isArray(ev.public.fields) && !ev.public.fields.includes(f.name)) {
        refuse('expects', fat, `"${oname}" does not publish "${f.name}" of "${want.event}" (its public marker ` +
          `lists ${ev.public.fields.map((n) => `"${n}"`).join(', ')})`);
      }
    }
    return true;
  }

  // (A) one link: is it right? Its view's names, its ends' documents
  function sourceEvent(l) {
    const at = atIn(l.view, `edges.${l.edge.id}.from`);
    const { system, event, version } = l.edge.from;
    const contract = contractOf(l.from);
    if (!contract) return null; // not in its view, or its document failed (1)
    const ev = contract.events[event];
    if (!ev) {
      refuse('reference', at, `system "${system}" has no event "${event}"`);
      return null;
    }
    if (!ev.public) {
      refuse('public', at, `event "${event}" is not public in "${system}": mark it public (with a version) ` +
        'in its document before another system uses it');
      return null;
    }
    if (ev.public.version !== version) {
      refuse('public', at, `event "${event}" is public in "${system}" at version ${ev.public.version}, ` +
        `not ${version}`);
      return null;
    }
    return ev;
  }

  function targetCommand(end, id, at) {
    const contract = contractOf(id);
    if (!contract) return null;
    const cmd = contract.commands[end.command];
    if (!cmd) {
      refuse('reference', at, `system "${end.system}" has no command "${end.command}"`);
      return null;
    }
    if (!cmd.public) {
      refuse('public', at, `command "${end.command}" is not public in "${end.system}": mark it public (with a ` +
        'version) in its document before another system sends it');
      return null;
    }
    return cmd;
  }

  function checkLink(l) {
    const { view: v, edge } = l;
    const ev = edge.from ? sourceEvent(l) : null;
    const cmd = edge.to ? targetCommand(edge.to, l.to, atIn(v, `edges.${edge.id}.to`)) : null;
    for (const [i, answer] of (edge.answers || []).entries()) {
      targetCommand(answer, l.answers[i], atIn(v, `edges.${edge.id}.answers[${i}]`));
    }
    if (edge.kind !== 'internal') return;
    const at = atIn(v, `edges.${edge.id}`);
    if (edge.from.system === edge.to.system) {
      refuse('reference', at, `an edge from "${edge.from.system}" to itself: that is the system's own ` +
        'automation, and belongs in its document');
      return;
    }
    const sender = contractOf(l.from);
    const receiver = contractOf(l.to);

    // (0.3.0) the receiver's stated expectation of this link, and, where its view names it by release, that there
    // is one and the edge reads only what it lists
    if (sender && receiver) {
      const key = sender.placeholder ? edge.from.system : l.from;
      const exp = (receiver.expects || {})[key];
      const i = exp ? exp.events.findIndex((x) => x.event === edge.from.event && x.version === edge.from.version) : -1;
      if (i >= 0) matchExpectation(l.to, key, exp, i);
      if (v.arch.systems[edge.to.system].release) {
        if (i < 0) {
          refuse('expects', at, `"${edge.to.system}" states no expectation of "${edge.from.system}"'s ` +
            `"${edge.from.event}" version ${edge.from.version}: write it in its document's expects`);
        } else {
          for (const name of readsOf(edge)) {
            if (!fieldNamed(exp.events[i].fields, name)) {
              refuse('expects', at, `the edge reads "${name}", which "${edge.to.system}"'s expectation of ` +
                `"${edge.from.event}" does not list`);
            }
          }
        }
      }
    }

    if (!ev || !cmd) return;
    if (!Array.isArray(ev.fields)) {
      refuse('fields', at, `event "${edge.from.event}" declares no fields, so the edge cannot be checked`);
      return;
    }
    if (!Array.isArray(cmd.fields)) {
      refuse('fields', at, `command "${edge.to.command}" declares no fields, so the edge cannot be checked`);
      return;
    }

    // (3, rule 2) target ids from the source event
    const targets = Array.isArray(edge.targetId) ? edge.targetId : [edge.targetId];
    for (const t of targets) {
      if (!fieldNamed(ev.fields, t)) {
        refuse('target-id', `${at}.targetId`, `"${t}" is not a field of event "${edge.from.event}": the ` +
          "command's target id must come from the source event, so a redelivery reaches the same target");
      }
    }

    // (6.2.0) an edge reads only what the sender publishes; a sender its view names by release says what that is
    if (Array.isArray(ev.public.fields)) {
      for (const name of readsOf(edge)) {
        if (fieldNamed(ev.fields, name) && !ev.public.fields.includes(name)) {
          refuse('public', at, `the edge reads "${name}", which "${edge.from.system}" does not publish of ` +
            `"${edge.from.event}" (its public marker lists ${ev.public.fields.map((n) => `"${n}"`).join(', ')})`);
        }
      }
    } else if (v.arch.systems[edge.from.system].release) {
      refuse('public', `${at}.from`, `event "${edge.from.event}" is public in "${edge.from.system}" without the ` +
        'fields it publishes: a system named by release lists them on its public marker, so its own build knows ' +
        'what leaves it');
    }

    // (4, rule 1) the receiver's translation
    for (const [cmdField, evField] of Object.entries(edge.fields)) {
      const into = fieldNamed(cmd.fields, cmdField);
      const from = fieldNamed(ev.fields, evField);
      const fat = `${at}.fields.${cmdField}`;
      if (!into) refuse('fields', fat, `command "${edge.to.command}" has no field "${cmdField}"`);
      if (!from) refuse('fields', fat, `event "${edge.from.event}" has no field "${evField}"`);
      if (!into || !from) continue;
      if (into.type !== from.type) {
        refuse('fields', fat, `"${evField}" is ${from.type} but "${cmdField}" is ${into.type}`);
      }
      if ((into.cardinality || 'single') !== (from.cardinality || 'single')) {
        refuse('fields', fat, `"${evField}" is ${from.cardinality || 'single'} but "${cmdField}" is ` +
          `${into.cardinality || 'single'}`);
      }
      // (5, rule 4) personal data
      if (from.pii) {
        if (!receiver.erasure) {
          refuse('personal-data', fat, `"${evField}" is personal data, and "${edge.to.system}" ` +
            (receiver.placeholder
              ? 'is a placeholder, which cannot declare erasure: write its document first'
              : 'declares no governed erasure (dataSubjects.erasure)'));
        }
        if (!into.pii) {
          refuse('personal-data', fat, `"${evField}" is personal data, but "${cmdField}" is not marked pii, ` +
            'so the receiver would keep it where erasure cannot reach');
        }
      }
    }
    // (0.4.0) the fields the edge derives: the target id it makes, the source event's position in its stream
    const derived = edge.derived || {};
    for (const [cmdField, what] of Object.entries(derived)) {
      const into = fieldNamed(cmd.fields, cmdField);
      const dat = `${at}.derived.${cmdField}`;
      const named = what === 'sequence' ? 'the sequence' : 'the target id';
      if (!into) {
        refuse('fields', dat, `command "${edge.to.command}" has no field "${cmdField}"`);
        continue;
      }
      if (cmdField in edge.fields) {
        refuse('fields', dat, `"${cmdField}" is both mapped from "${edge.fields[cmdField]}" and derived from ${named}`);
      }
      const type = what === 'sequence' ? 'integer' : 'string';
      if (into.type !== type || (into.cardinality || 'single') !== 'single') {
        refuse('fields', dat, `"${cmdField}" is ${into.cardinality && into.cardinality !== 'single' ? `${into.cardinality} ` : ''}` +
          `${into.type}, but ${named} is one ${type}`);
      }
    }
    for (const f of cmd.fields) {
      if (!f.optional && !(f.name in edge.fields) && !(f.name in derived)) {
        refuse('fields', `${at}.fields`, `command "${edge.to.command}" needs "${f.name}", which the edge ` +
          'does not map');
      }
    }

    // (0.2.0) the edge's examples: what the sender publishes, translated, is exactly `then`
    for (const [i, ex] of (edge.examples || []).entries()) {
      const eat = `${at}.examples[${i}]`;
      for (const name of Object.keys(ex.given)) {
        if (!fieldNamed(ev.fields, name)) refuse('examples', eat, `given has "${name}", which is not a field of ` +
          `event "${edge.from.event}"`);
      }
      const derivesSequence = Object.values(derived).includes('sequence');
      if (ex.sequence !== undefined && !derivesSequence) {
        refuse('examples', eat, 'gives a sequence, which the edge does not derive');
      }
      const r = translate(edge, publishedOf(l.from, edge.from.event, edge.from.version, ev), ex.given, ex.sequence);
      if (r.problem) {
        refuse('examples', eat, r.problem);
        continue;
      }
      if (r.targetId !== ex.then.targetId) {
        refuse('examples', eat, `the target id is "${r.targetId}", not "${ex.then.targetId}"`);
      }
      const want = JSON.stringify(sorted(ex.then.fields));
      const got = JSON.stringify(sorted(r.fields));
      if (want !== got) refuse('examples', eat, `the command's fields are ${got}, not ${want}`);
    }
  }
  for (const l of judgedLinks) checkLink(l);

  // (C) each judged system: is anything missing? Over every link into it in every view read
  const here = many ? 'in any view read' : 'here';
  for (const sid of judged) {
    const c = contractOf(sid);
    if (!c || c.placeholder) continue;
    const name = nameOf(sid);
    const at = atSys(sid);
    // (6.1.0) a command no screen or ingress starts is sent by another system: public, and reached by an edge
    for (const command of c.received) {
      const cmd = c.commands[command];
      if (cmd && !cmd.public) {
        refuse('received', at, `command "${command}" has no screen or ingress, so another system sends it, but ` +
          'it is not public: mark it public, or start it from a screen or an ingress');
        continue;
      }
      const reached = links.some((l) => l.edge.kind === 'internal' && l.to === sid && l.edge.to.command === command);
      if (!reached) {
        refuse('received', at, `command "${command}" has no screen or ingress, so another system sends it, but ` +
          `no internal edge ${here} ends at it`);
      }
    }
    // (0.3.0) what it states it relies on is published by the sender and carried to it by an edge
    for (const [other, exp] of Object.entries(c.expects || {})) {
      const eat = `${at}.expects.${other}`;
      if (other === c.id) {
        refuse('expects', eat, `"${name}" expects from itself: an expectation is of another system's events`);
        continue;
      }
      if (!isNamed(other)) {
        refuse('expects', eat, `"${name}" relies on "${other}", which is not in ` +
          (many ? 'any view read' : 'this document'));
        continue;
      }
      for (const i of exp.events.keys()) {
        if (!matchExpectation(sid, other, exp, i)) continue;
        const want = exp.events[i];
        const carried = links.some((l) => l.edge.kind === 'internal' && l.to === sid && l.from === other &&
          l.edge.from.event === want.event && l.edge.from.version === want.version);
        if (!carried) {
          refuse('expects', `${eat}.events[${i}]`, `"${name}" relies on "${nameOf(other)}"'s "${want.event}" ` +
            `version ${want.version}, but no edge ${here} carries it to "${name}"`);
        }
      }
    }
  }

  // (B) the views read do not contradict: an edge id is one link, with one translation, everywhere
  const endsOf = (l) => JSON.stringify({ kind: l.edge.kind, shape: l.edge.shape || null,
    from: l.edge.from ? [l.from, l.edge.from.event, l.edge.from.version] : null,
    to: l.edge.to ? [l.to, l.edge.to.command] : null,
    answers: (l.edge.answers || []).map((a, i) => [l.answers[i], a.command]) });
  const translationOf = (l) => JSON.stringify([[].concat(l.edge.targetId || []), sorted(l.edge.fields),
    sorted(l.edge.derived)]);
  for (const l of judgedLinks) {
    for (const m of links) {
      if (m.view === l.view || m.edge.id !== l.edge.id) continue;
      const at = atIn(l.view, `edges.${l.edge.id}`);
      if (endsOf(l) !== endsOf(m)) {
        refuse('views', at, `edge id "${l.edge.id}" names a different link in ${whereView(m.view)}: an edge id is ` +
          'one link everywhere in an installation');
      } else if (translationOf(l) !== translationOf(m)) {
        refuse('views', at, `${whereView(m.view)} translates the same link differently (its target id or fields)`);
      }
    }
  }

  // (7) flows connect in order: the document given's, and, complete, those of every view holding a judged link
  const flowViews = views.filter((v) => v === given || (reach === 'complete' && judgedLinks.some((l) => l.view === v)));
  for (const v of flowViews) {
    const flowIds = new Set();
    for (const [i, flow] of (v.arch.flows || []).entries()) {
      const at = atIn(v, `flows.${flow.id}`);
      if (flowIds.has(flow.id)) refuse('reference', atIn(v, `flows[${i}]`), `flow id "${flow.id}" is used twice`);
      flowIds.add(flow.id);
      const steps = flow.edges.map((id) => {
        if (!v.edgeById[id]) refuse('reference', at, `edge "${id}" is not in this document`);
        return v.edgeById[id];
      });
      if (steps.some((s) => !s)) continue;
      for (let k = 1; k < steps.length; k++) {
        const prev = steps[k - 1];
        const next = steps[k];
        const ends = prev.to ? [prev.to.system] : (prev.answers || []).map((a) => a.system);
        if (!ends.length) {
          refuse('flow', at, `"${prev.id}" is an output: nothing comes back, so no edge can follow it`);
          continue;
        }
        if (!next.from) {
          refuse('flow', at, `"${next.id}" is an input from outside, so it cannot follow "${prev.id}"`);
          continue;
        }
        if (!ends.includes(next.from.system)) {
          refuse('flow', at, `"${next.id}" starts in "${next.from.system}", but "${prev.id}" ends in ` +
            `"${ends.join('", "')}"`);
        }
      }
    }
  }

  // (0.5.0) a note is pinned to something in its own view: the same views as for flows
  for (const v of flowViews) {
    for (const [id, h] of Object.entries(v.arch.hotspots || {})) {
      const { kind, id: target } = h.target;
      const there = kind === 'system' ? !!v.arch.systems[target]
        : kind === 'edge' ? !!v.edgeById[target]
          : (v.arch.flows || []).some((f) => f.id === target);
      if (!there) refuse('reference', atIn(v, `hotspots.${id}`), `${kind} "${target}" is not in this document`);
    }
  }

  // (0.3.0) each stale view: ratified when its links to the system, judged here, hold against the newer document.
  // Ratifying never rewrites a view: bringing it up to date is a commit in the repository that holds it.
  for (const s of stale) {
    const v = s.src.view;
    const mine = judgedLinks.filter((l) => l.view === v && (l.from === s.id || l.to === s.id || l.answers.includes(s.id)));
    const ats = mine.map((l) => atIn(v, `edges.${l.edge.id}`));
    const failed = problems.some((p) => ats.some((a) => p.at === a || p.at.startsWith(`${a}.`)));
    const release = s.newer.src.sys.release;
    const than = `older than ${release ? release.tag : s.newer.got.where} in ${whereView(s.newer.src.view)}` +
      (release ? '' : ' (not released yet)');
    const head = `"${s.src.key}" is ${s.older.where} here, ${than}, and this run read the newer`;
    if (!mine.length) {
      note('views', s.src.at, `${head}: none of this view's links to it was judged here, so this check does not ` +
        'ratify the view');
    } else if (failed) {
      refuse('views', s.src.at, `${head}: ${mine.length === 1 ? 'its link' : 'a link of this view'} to it is ` +
        'refused here, so the view is not ratified');
    } else {
      note('views', s.src.at, `${head}: ratified, ${mine.length === 1 ? 'its one link to it judged here holds'
        : `its ${mine.length} links to it judged here hold`}. ` + (release
        ? `The repository holding this view should bring it up to ${release.tag}`
        : 'Once the newer is released, the repository holding this view should bring it up to that release'));
    }
  }

  // the coupling: the document given's, or, with none given, the judged systems' across the views read
  let coupled;
  if (given) {
    coupled = coupling(given.arch);
  } else {
    const systems = {};
    for (const id of judged) systems[nameOf(id)] = {};
    const byName = (id) => (id === undefined ? undefined : nameOf(id));
    coupled = coupling({ systems, edges: judgedLinks.map((l) => ({ id: l.edge.id, kind: l.edge.kind,
      from: l.edge.from && { system: byName(l.from) }, to: l.edge.to && { system: byName(l.to) },
      answers: l.answers.map((a) => ({ system: byName(a) })) })) });
  }
  return result(coupled, judged);
}

// (8) per system: edges in (afferent) and out (efferent), and the systems it depends on (whose public
// events it receives) and that depend on it
function coupling(arch) {
  const report = {};
  for (const sid of Object.keys(arch.systems)) {
    report[sid] = { in: [], out: [], dependsOn: [], usedBy: [] };
  }
  const add = (list, item) => { if (!list.includes(item)) list.push(item); };
  for (const edge of arch.edges || []) {
    if (edge.from && report[edge.from.system]) add(report[edge.from.system].out, edge.id);
    if (edge.to && report[edge.to.system]) add(report[edge.to.system].in, edge.id);
    for (const a of edge.answers || []) if (report[a.system]) add(report[a.system].in, edge.id);
    if (edge.kind === 'internal' && report[edge.from.system] && report[edge.to.system]) {
      add(report[edge.to.system].dependsOn, edge.from.system);
      add(report[edge.from.system].usedBy, edge.to.system);
    }
  }
  return report;
}

function main(argv) {
  const args = [];
  const opts = { system: [] };
  let bad = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') continue;
    if (a === '--systems' || a === '--system' || a === '--reach') {
      const value = argv[++i];
      if (value === undefined || value.startsWith('--')) bad = true;
      else if (a === '--systems') opts.systems = value;
      else if (a === '--system') opts.system.push(value);
      else opts.reach = value;
      continue;
    }
    args.push(a);
  }
  if (bad || args.length > 1 || (!args.length && !opts.systems) || (opts.reach && !REACHES.includes(opts.reach))) {
    process.stderr.write('usage: node scripts/architecture-check.js [<connecting-document.json>] ' +
      '[--systems <map.json>] [--system <document id>]... [--reach short|full|complete] [--json]\n' +
      '  with no document and no --system, the whole installation is checked (complete)\n');
    return 2;
  }
  const result = check(args[0], opts);
  if (argv.includes('--json')) {
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  } else {
    for (const p of result.problems) process.stdout.write(`REFUSED [${p.rule}] ${p.at}: ${p.message}\n`);
    for (const n of result.notes) process.stdout.write(`NOTE [${n.rule}] ${n.at}: ${n.message}\n`);
    if (!result.problems.length) process.stdout.write(`ok: ${args[0] || opts.systems}\n`);
    process.stdout.write(`\njudged (${result.reach}): ${result.judged.join(', ') || 'none'}\n`);
    process.stdout.write('\ncoupling (in = edges into it, out = edges out of it):\n');
    for (const [sid, c] of Object.entries(result.coupling)) {
      process.stdout.write(`  ${sid}: in ${c.in.length}, out ${c.out.length}` +
        (c.dependsOn.length ? `; depends on ${c.dependsOn.join(', ')}` : '') +
        (c.usedBy.length ? `; used by ${c.usedBy.join(', ')}` : '') + '\n');
    }
  }
  return result.problems.length ? 1 : 0;
}

module.exports = { check, translate, published, joinTarget };

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}

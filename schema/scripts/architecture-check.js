#!/usr/bin/env node
// Checks a coordinating document (architecture.schema.json) and the EventModel documents it names.
//
//   node scripts/architecture-check.js <coordinating-document.json> [--systems <map.json>] [--json]
//
// Exit 0 when nothing is refused, 1 when something is, 2 on a usage error. Each problem names the check it
// failed (in brackets) and where; a note (re-check something) does not fail. Then a coupling report: per system,
// the edges into and out of it, and the systems it depends on.
//
// --systems is the installation's own map of where each system named by release is (0.3.0):
//   { "systems": { "<document id>": { "checkout": "<a local clone, relative to the map>",
//                                     "document": "<the EventModel document's path in that repository>" } } }
// A system named by release is read as its document was at that tag (git show <tag>:<document>).
//
// The checks (docs/design-notes.md, "Coordinating documents"):
//   structure      the coordinating document against architecture.schema.json
//   document       (1) each system's EventModel document exists and is valid against eventmodeling.schema.json
//   reference      every system, edge and flow id an edge or flow names exists, once
//   public         (2, rule 3) an edge uses only events and commands its system marks public, at that version.
//                  (6.2.0) A public event that lists the fields it publishes lists only its own fields, and an edge
//                  from it reads only those; a system named by release lists them for each event an edge uses.
//   target-id      (3, rule 2) an internal edge's targetId names fields of the source event
//   fields         (4, rule 1) every mapped field exists on both sides with the same type, and every required
//                  field of the receiving command is mapped
//   personal-data  (5, rule 4) a personal field crosses only into a system that declares governed erasure,
//                  and into a field marked personal there too
//   flow           (7) each flow's edges connect in order
//   received       (6.1.0) a stateChange slice with neither a screen nor an ingress is started by another system:
//                  its command is public, and an internal edge here ends at it
//   examples       (0.2.0) each internal edge's examples hold: the sender publishes only the fields its public marker
//                  lists (6.2.0), or else those some edge from that event maps (the edgeMessage), and the
//                  translation of what it publishes is exactly `then`
//   release        (0.3.0) a system named by release is found through the map, and its document at that tag is the
//                  system it claims to be (its id)
//   expects        (0.3.0, EventModel 6.2.0) each expectation a system states names a system here, whose document
//                  publishes that event at that version with each relied-on field of the same type, and an edge here
//                  carries it to the system; a system never expects from itself. A relied-on field is one the sender
//                  publishes, when its public marker lists them. An edge into a system named by
//                  release is one it states an expectation for, and reads only the fields that expectation lists.
//                  An expectation written against another tag than the one named here is a note.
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
  return { events, commands, received: [], erasure: false, placeholder: true };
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
// that version, maps. Nothing else of the event leaves.
function published(edges, from, ev) {
  if (ev && ev.public && Array.isArray(ev.public.fields)) return new Set(ev.public.fields);
  const names = new Set();
  for (const e of edges) {
    if (e.kind !== 'internal' || !e.from) continue;
    if (e.from.system !== from.system || e.from.event !== from.event || e.from.version !== from.version) continue;
    for (const evField of Object.values(e.fields || {})) names.add(evField);
    for (const t of [].concat(e.targetId || [])) names.add(t);
  }
  return names;
}

// One edge's translation of a source event's data, as a receiver makes it: only what the sender published reaches
// it. Generators implement exactly this; the examples hold them to it.
function translate(edge, publishedNames, given) {
  const sent = {};
  for (const [k, v] of Object.entries(given)) if (publishedNames.has(k)) sent[k] = v;
  const targets = [].concat(edge.targetId);
  if (targets.length !== 1) {
    return { problem: 'a target id made of several fields is not translated yet: name one field' };
  }
  const id = sent[targets[0]];
  if (id === undefined || id === null || id === '') {
    return { problem: `"${targets[0]}" is empty, so the command has no target and is dropped` };
  }
  const fields = {};
  for (const [cmdField, evField] of Object.entries(edge.fields)) {
    if (evField in sent) fields[cmdField] = sent[evField];
  }
  return { targetId: String(id), fields };
}

function sorted(obj) {
  return Object.fromEntries(Object.entries(obj || {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

function check(file, options = {}) {
  validateArchitecture = validateArchitecture || validator('architecture.schema.json');
  validateEventModel = validateEventModel || validator('eventmodeling.schema.json');
  const problems = [];
  const notes = [];
  const refuse = (rule, at, message) => problems.push({ rule, at, message });
  const note = (rule, at, message) => notes.push({ rule, at, message });

  let arch;
  try {
    arch = loadJson(file);
  } catch (err) {
    refuse('structure', file, `cannot be read as JSON: ${err.message}`);
    return { problems, notes, coupling: {} };
  }
  if (!validateArchitecture(arch)) {
    for (const m of ajvMessages(validateArchitecture.errors)) refuse('structure', file, m);
    return { problems, notes, coupling: {} };
  }

  // (0.3.0) the installation's map of where each system named by release is, read only when one is
  let map = null;
  let mapBase = null;
  if (options.systems) {
    try {
      map = loadJson(options.systems).systems || {};
      mapBase = path.dirname(options.systems);
    } catch (err) {
      refuse('release', options.systems, `the installation's map cannot be read: ${err.message}`);
      return { problems, notes, coupling: {} };
    }
  }

  // (1) each system's document, or its placeholder
  const base = path.dirname(file);
  const systems = {};
  for (const [sid, sys] of Object.entries(arch.systems)) {
    if (sys.placeholder) {
      systems[sid] = placeholderContract(sys.placeholder);
      continue;
    }
    if (sys.release) {
      const at = `systems.${sid}`;
      if (!map) {
        refuse('release', at, 'is named by release, so the check needs the installation\'s map of where each ' +
          'system\'s repository is (--systems <file>)');
        continue;
      }
      const got = releasedDocument(sys.release, map, mapBase);
      if (got.problem) {
        refuse('release', at, got.problem);
        continue;
      }
      if (!validateEventModel(got.doc)) {
        for (const m of ajvMessages(validateEventModel.errors)) {
          refuse('document', at, `its document at ${got.where} is not a valid EventModel document: ${m}`);
        }
        continue;
      }
      if (got.doc.id !== sys.release.system) {
        refuse('release', at, `its document at ${got.where} is "${got.doc.id}", not "${sys.release.system}"`);
        continue;
      }
      systems[sid] = Object.assign(documentContract(got.doc), { release: sys.release });
      continue;
    }
    const docPath = path.resolve(base, sys.document.path);
    const at = `systems.${sid}`;
    if (!fs.existsSync(docPath) || !fs.statSync(docPath).isFile()) {
      refuse('document', at, `its document ${sys.document.path} does not exist`);
      continue;
    }
    let doc;
    try {
      doc = loadJson(docPath);
    } catch (err) {
      refuse('document', at, `its document ${sys.document.path} cannot be read as JSON: ${err.message}`);
      continue;
    }
    if (!validateEventModel(doc)) {
      for (const m of ajvMessages(validateEventModel.errors)) {
        refuse('document', at, `its document ${sys.document.path} is not a valid EventModel document: ${m}`);
      }
      continue;
    }
    systems[sid] = documentContract(doc);
  }

  // (6.2.0) a public event's published fields are its own fields
  for (const [sid, c] of Object.entries(systems)) {
    if (c.placeholder) continue;
    for (const [id, ev] of Object.entries(c.events)) {
      for (const name of (ev.public && ev.public.fields) || []) {
        if (!fieldNamed(ev.fields, name)) {
          refuse('public', `systems.${sid}.events.${id}`, `event "${id}" publishes "${name}", which is not one of ` +
            'its fields');
        }
      }
    }
  }

  const edges = arch.edges || [];
  const edgeById = {};
  for (const [i, edge] of edges.entries()) {
    if (edgeById[edge.id]) refuse('reference', `edges[${i}]`, `edge id "${edge.id}" is used twice`);
    edgeById[edge.id] = edge;
  }

  // the event at an edge's start; null when it cannot be resolved (and the reason has been reported)
  function sourceEvent(edge) {
    const at = `edges.${edge.id}.from`;
    const { system, event, version } = edge.from;
    if (!(system in arch.systems)) {
      refuse('reference', at, `system "${system}" is not in this document`);
      return null;
    }
    const contract = systems[system];
    if (!contract) return null; // its document failed (1)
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

  function targetCommand(end, at) {
    const { system, command } = end;
    if (!(system in arch.systems)) {
      refuse('reference', at, `system "${system}" is not in this document`);
      return null;
    }
    const contract = systems[system];
    if (!contract) return null;
    const cmd = contract.commands[command];
    if (!cmd) {
      refuse('reference', at, `system "${system}" has no command "${command}"`);
      return null;
    }
    if (!cmd.public) {
      refuse('public', at, `command "${command}" is not public in "${system}": mark it public (with a ` +
        'version) in its document before another system sends it');
      return null;
    }
    return cmd;
  }

  for (const edge of edges) {
    const ev = edge.from ? sourceEvent(edge) : null;
    const cmd = edge.to ? targetCommand(edge.to, `edges.${edge.id}.to`) : null;
    for (const [i, answer] of (edge.answers || []).entries()) {
      targetCommand(answer, `edges.${edge.id}.answers[${i}]`);
    }
    if (edge.kind !== 'internal') continue;
    const at = `edges.${edge.id}`;
    if (edge.from.system === edge.to.system) {
      refuse('reference', at, `an edge from "${edge.from.system}" to itself: that is the system's own ` +
        'automation, and belongs in its document');
      continue;
    }
    if (!ev || !cmd) continue;
    if (!Array.isArray(ev.fields)) {
      refuse('fields', at, `event "${edge.from.event}" declares no fields, so the edge cannot be checked`);
      continue;
    }
    if (!Array.isArray(cmd.fields)) {
      refuse('fields', at, `command "${edge.to.command}" declares no fields, so the edge cannot be checked`);
      continue;
    }

    // (3, rule 2) target ids from the source event
    const targets = Array.isArray(edge.targetId) ? edge.targetId : [edge.targetId];
    for (const t of targets) {
      if (!fieldNamed(ev.fields, t)) {
        refuse('target-id', `${at}.targetId`, `"${t}" is not a field of event "${edge.from.event}": the ` +
          "command's target id must come from the source event, so a redelivery reaches the same target");
      }
    }

    // (6.2.0) an edge reads only what the sender publishes; a sender named by release says what that is
    const sender = systems[edge.from.system];
    if (Array.isArray(ev.public.fields)) {
      for (const name of readsOf(edge)) {
        if (fieldNamed(ev.fields, name) && !ev.public.fields.includes(name)) {
          refuse('public', at, `the edge reads "${name}", which "${edge.from.system}" does not publish of ` +
            `"${edge.from.event}" (its public marker lists ${ev.public.fields.map((n) => `"${n}"`).join(', ')})`);
        }
      }
    } else if (sender.release) {
      refuse('public', `${at}.from`, `event "${edge.from.event}" is public in "${edge.from.system}" without the ` +
        'fields it publishes: a system named by release lists them on its public marker, so its own build knows ' +
        'what leaves it');
    }

    // (4, rule 1) the receiver's translation
    const receiver = systems[edge.to.system];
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
    for (const f of cmd.fields) {
      if (!f.optional && !(f.name in edge.fields)) {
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
      const result = translate(edge, published(edges, edge.from, ev), ex.given);
      if (result.problem) {
        refuse('examples', eat, result.problem);
        continue;
      }
      if (result.targetId !== ex.then.targetId) {
        refuse('examples', eat, `the target id is "${result.targetId}", not "${ex.then.targetId}"`);
      }
      const want = JSON.stringify(sorted(ex.then.fields));
      const got = JSON.stringify(sorted(result.fields));
      if (want !== got) refuse('examples', eat, `the command's fields are ${got}, not ${want}`);
    }
  }

  // (6.1.0) a command no screen or ingress starts is sent by another system: public, and reached by an edge
  for (const [sid, contract] of Object.entries(systems)) {
    for (const command of contract.received) {
      const at = `systems.${sid}`;
      const cmd = contract.commands[command];
      if (cmd && !cmd.public) {
        refuse('received', at, `command "${command}" has no screen or ingress, so another system sends it, but ` +
          'it is not public: mark it public, or start it from a screen or an ingress');
        continue;
      }
      const reached = edges.some((e) => e.kind === 'internal' && e.to.system === sid && e.to.command === command);
      if (!reached) {
        refuse('received', at, `command "${command}" has no screen or ingress, so another system sends it, but ` +
          'no internal edge here ends at it');
      }
    }
  }

  // (0.3.0) expectations: what a system states it relies on is published by the sender and carried by an edge here
  const keyOf = {}; // a document's id (a placeholder's key) -> its key in this document
  for (const [sid, c] of Object.entries(systems)) keyOf[c.id || sid] = sid;
  for (const [sid, c] of Object.entries(systems)) {
    for (const [other, exp] of Object.entries(c.expects || {})) {
      const at = `systems.${sid}.expects.${other}`;
      if (other === c.id) {
        refuse('expects', at, `"${sid}" expects from itself: an expectation is of another system's events`);
        continue;
      }
      const okey = keyOf[other];
      if (!okey) {
        refuse('expects', at, `"${sid}" relies on "${other}", which is not in this document`);
        continue;
      }
      const origin = systems[okey];
      if (origin.release && origin.release.tag !== exp.writtenAgainst) {
        note('expects', at, `written against ${exp.writtenAgainst}, and this document names ${origin.release.tag}: ` +
          're-check it');
      }
      for (const [i, want] of exp.events.entries()) {
        const eat = `${at}.events[${i}]`;
        const ev = origin.events[want.event];
        if (!ev) {
          refuse('expects', eat, `"${okey}" has no event "${want.event}"`);
          continue;
        }
        if (!ev.public) {
          refuse('expects', eat, `event "${want.event}" is not public in "${okey}"`);
          continue;
        }
        if (ev.public.version !== want.version) {
          refuse('expects', eat, `event "${want.event}" is public in "${okey}" at version ${ev.public.version}, ` +
            `not ${want.version}`);
          continue;
        }
        for (const f of want.fields) {
          const fat = `${eat}.fields.${f.name}`;
          const have = fieldNamed(ev.fields, f.name);
          if (!have) {
            refuse('expects', fat, `"${okey}"'s "${want.event}" has no field "${f.name}"`);
            continue;
          }
          if (have.type !== f.type) refuse('expects', fat, `"${f.name}" is ${have.type} in "${okey}", not ${f.type}`);
          if (f.cardinality && (have.cardinality || 'single') !== f.cardinality) {
            refuse('expects', fat, `"${f.name}" is ${have.cardinality || 'single'} in "${okey}", not ${f.cardinality}`);
          }
          if (Array.isArray(ev.public.fields) && !ev.public.fields.includes(f.name)) {
            refuse('expects', fat, `"${okey}" does not publish "${f.name}" of "${want.event}" (its public marker ` +
              `lists ${ev.public.fields.map((n) => `"${n}"`).join(', ')})`);
          }
        }
        const carried = edges.some((e) => e.kind === 'internal' && e.to && e.to.system === sid &&
          e.from.system === okey && e.from.event === want.event && e.from.version === want.version);
        if (!carried) {
          refuse('expects', eat, `"${sid}" relies on "${okey}"'s "${want.event}" version ${want.version}, but no ` +
            `edge here carries it to "${sid}"`);
        }
      }
    }
  }
  // ...and every edge into a system named by release is one it states (its assumption written down)
  for (const edge of edges) {
    if (edge.kind !== 'internal' || !edge.to) continue;
    const receiver = systems[edge.to.system];
    const sender = systems[edge.from.system];
    if (!receiver || !receiver.release || !sender) continue;
    const at = `edges.${edge.id}`;
    const exp = (receiver.expects || {})[sender.id || edge.from.system];
    const want = exp && exp.events.find((x) => x.event === edge.from.event && x.version === edge.from.version);
    if (!want) {
      refuse('expects', at, `"${edge.to.system}" states no expectation of "${edge.from.system}"'s ` +
        `"${edge.from.event}" version ${edge.from.version}: write it in its document's expects`);
      continue;
    }
    for (const name of readsOf(edge)) {
      if (!fieldNamed(want.fields, name)) {
        refuse('expects', at, `the edge reads "${name}", which "${edge.to.system}"'s expectation of ` +
          `"${edge.from.event}" does not list`);
      }
    }
  }

  // (7) flows connect in order
  const flowIds = new Set();
  for (const [i, flow] of (arch.flows || []).entries()) {
    const at = `flows.${flow.id}`;
    if (flowIds.has(flow.id)) refuse('reference', `flows[${i}]`, `flow id "${flow.id}" is used twice`);
    flowIds.add(flow.id);
    const steps = flow.edges.map((id) => {
      if (!edgeById[id]) refuse('reference', at, `edge "${id}" is not in this document`);
      return edgeById[id];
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

  return { problems, notes, coupling: coupling(arch) };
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
  let systemsMap;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--json') continue;
    if (argv[i] === '--systems') {
      systemsMap = argv[++i];
      continue;
    }
    args.push(argv[i]);
  }
  if (args.length !== 1 || (argv.includes('--systems') && !systemsMap)) {
    process.stderr.write('usage: node scripts/architecture-check.js <coordinating-document.json> ' +
      '[--systems <map.json>] [--json]\n');
    return 2;
  }
  const result = check(args[0], { systems: systemsMap });
  if (argv.includes('--json')) {
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  } else {
    for (const p of result.problems) process.stdout.write(`REFUSED [${p.rule}] ${p.at}: ${p.message}\n`);
    for (const n of result.notes) process.stdout.write(`NOTE [${n.rule}] ${n.at}: ${n.message}\n`);
    if (!result.problems.length) process.stdout.write(`ok: ${args[0]}\n`);
    process.stdout.write('\ncoupling (in = edges into it, out = edges out of it):\n');
    for (const [sid, c] of Object.entries(result.coupling)) {
      process.stdout.write(`  ${sid}: in ${c.in.length}, out ${c.out.length}` +
        (c.dependsOn.length ? `; depends on ${c.dependsOn.join(', ')}` : '') +
        (c.usedBy.length ? `; used by ${c.usedBy.join(', ')}` : '') + '\n');
    }
  }
  return result.problems.length ? 1 : 0;
}

module.exports = { check, translate, published };

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}

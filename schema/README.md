# eventmodeling.schema.json

JSON Schema (draft 2020-12) for documents describing an [EventModeling](https://eventmodeling.org)
model: swimlanes, the 5 elements (Event / Command / Read Model / Screen / Automation),
the 3 slice patterns (State Change / State View / Automation), scenarios, and the
optional notation layer (hotspots, chapters, actor lanes, slice status).
Since 3.4.0 a State Change can also start at an ingress, where a third party (a
payment processor, say) calls the command instead of a person using a screen.

A Read Model can be consulted for context but never originates an Event — Events are
only ever produced by a Command. This schema has no "translation" pattern; see
`docs/design-notes.md` for why an earlier draft's `Event → Read Model → Event` shape
was removed as inconsistent with EventModeling's own canonical cycle.

## Validating

```sh
npm install
npm run validate   # validates schema/examples/*.json against the schema
```

Uses [ajv-cli](https://github.com/ajv-validator/ajv-cli) with `--spec=draft2020` and
`ajv-formats` (for the `"$schema"` property's `uri` format). To validate a document of
your own:

```sh
npx ajv validate -s eventmodeling.schema.json -d path/to/your-document.json --spec=draft2020 -c ajv-formats
```

## What this schema does and does not check

**Structural validity only.** A document that passes this schema is well-formed —
every slice has the fields its declared `pattern` requires, every scenario's `kind`
matches what its slice's pattern allows, ids look like ids. It is **not** a check that
the model is *finished* or *methodologically sound*. In particular, this schema
deliberately does **not** enforce:

- That a `Command.reason` or `ReadModel.question` is filled in (both fields are
  optional here) — see `docs/design-notes.md` for why.
- Any of the "20 Rules" (e.g. "every command has a reason," "no question, no read
  model") beyond what's listed above.
- The 4 anti-patterns (one Command/one Read Model fanning to many Events, one Screen
  driving many Commands, a slice with no scenarios while its siblings have some) —
  these are about *cardinality*, which this schema leaves deliberately unconstrained
  (no `maxItems`) so the anti-patterns stay observable rather than becoming
  unrepresentable.
- Referential integrity — that an id referenced by `swimlaneId`, `eventIds`,
  `readModelId`, etc. actually exists in the corresponding registry. JSON Schema has
  no cross-property lookup keyword; this needs a small companion linter.

These are all intentionally left to a **separate lint/review layer**, run at a later
gate (e.g. merge or publish) rather than at parse time — see `docs/design-notes.md`.

## Splitting across multiple files

A document can be split into a manifest (`manifest.schema.json`) plus one file per
registry plus one file per slice, and joined back losslessly — see
`docs/design-notes.md` ("v2 M3") for the design. Reference tooling:

```sh
node scripts/split.js examples/order-fulfillment.json examples/order-fulfillment-split
node scripts/join.js examples/order-fulfillment-split output.json
npm run roundtrip   # split -> join -> deep-compare against the original, for both examples
```

`examples/order-fulfillment-split/` is a committed worked example of the layout.
Slice/registry files are referenced by explicit path in the manifest, not
discovered by naming convention — so they can be organized however's useful (flat,
by swimlane, by pattern-role) without any tooling changes.

## Coordinating documents

`architecture.schema.json` describes several systems working together: each system's EventModel document (or a
placeholder for one not written yet), the edges between them and across the edge of the whole, and named flows. It
has its own version, `architectureSchemaVersion` (0.5.0 since 6.5.0). The schema checks structure; the checker checks the rest:

```sh
node scripts/architecture-check.js examples/architecture/library.architecture.json        # or --json
npm run test:architecture   # the worked example passes; each broken copy is refused by its own check
npm run test:links          # 0.3.0: systems in their own repositories, named by release (examples/links/)
```

It refuses a system document that is missing or invalid, an id that names nothing, an event or command that is not
`public` (4.2.0) at the version the edge names, a target id not taken from the source event, a field mapping that
does not line up (or leaves a required command field unmapped), personal data crossing into a system without
governed erasure, a flow whose edges do not connect, a command no screen or ingress starts that no edge reaches
(6.1.0), and an edge example that does not hold (0.2.0). Then it prints each system's coupling. An internal edge's
`examples` are its test; `edgeMessage` is the message that crosses, the same for every runtime. See
`docs/design-notes.md` ("Coordinating documents").

**Systems in their own repositories (0.3.0, EventModel 6.2.0).** A system may be named by release
(`"release": { "system": "<document id>", "tag": "<release tag>" }`) instead of by path. Where its repository is
stays out of the document: give the checker the installation's own map, and it reads each document as it was at its
tag:

```sh
node scripts/architecture-check.js links.architecture.json --systems installation.systems.json
```

A system's document may state what it relies on from others in `expects`. Wherever one is stated, the checker
refuses an expectation the sender's document does not meet (the event, its version, each field and type) and one no
edge carries. For a system named by release it also refuses an edge into it that it states no expectation for, and
an edge reading a field its expectation does not list. An expectation written against another tag is a note. A
repository's own coordinating document, whose systems are named by path and state no expectations, checks as
before.

A public event may list the fields it publishes (`"public": { "version": 1, "fields": [...] }`, 6.2.0), so that the
system's own document says what leaves it. An edge may then read only those. A system named by release lists them
for every event an edge uses, since its build reads only its own document.

**Several views, and how far a check reaches (0.3.0).** A connecting document is a view: correct without being the
whole picture. The installation's map may list the views it holds (`"views": [...]`). A check answers about what it
was given, and judges some systems: the ones a document names by path, or the one named with `--system`:

```sh
node scripts/architecture-check.js --systems map.json --system shop-delivery                  # short: that system
node scripts/architecture-check.js --systems map.json --system shop-delivery --reach full     # and all it depends on
node scripts/architecture-check.js --systems map.json --system shop-delivery --reach complete # and all connected
node scripts/architecture-check.js --systems map.json                                         # the whole installation
npm run test:reach   # examples/reach/: each reach refuses exactly what it should see
```

Judging a system asks of it whether anything is missing (a command another system sends is reached; what it expects
is carried) over every link into it in every view, and checks those links. Each system is judged once, at one
document per run; two views that give one edge id two different links or translations are refused.

## Versioning

`eventModelingSchemaVersion` in each document is a semver string; current is
`"6.10.0"`. Bump the major for a breaking change (one that could invalidate
existing documents), the minor for an additive one — see `../CHANGELOG.md` for
what changed at each version.

## Known gaps / deliberately deferred

- Event/Command/ReadModel definitions can declare an optional `fields` array (typed
  name/type/cardinality/`idAttribute`/`pii`, see `docs/design-notes.md`), but nothing
  cross-checks a scenario's actual `data`/`queryParams`/`result` example values
  against those declared fields — those stay free-form objects. Declaring fields is
  optional throughout, so this is additive and doesn't invalidate v1 documents.
- The `$id` (`https://raw.githubusercontent.com/jamestryand/eventmodelschema/main/schema/eventmodeling.schema.json`)
  points at this repo's raw content on the `main` branch. Note `$id` is an
  identifier, not a resolvability guarantee — it doesn't need to be fetchable to be
  valid — but this one happens to be, since it's a real public repo.
- The cheat sheet's "show one screen after another" UI-only walkthrough notation is
  excluded — it has no events/commands/read-models, so it's out of scope for a
  *document* schema (see `docs/design-notes.md`).

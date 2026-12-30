# eventmodelschema

A JSON Schema for [EventModeling](https://eventmodeling.org) documents — the
reference point bridging EventModeling design tooling and an implementation layer
that generates code/infrastructure from documents conforming to the schema.

## Contents

- `schema/eventmodeling.schema.json` — the schema itself (JSON Schema draft
  2020-12). See `schema/README.md` for how to validate a document against it, and
  what it deliberately does and doesn't enforce.
- `schema/examples/` — a minimal valid document and a worked example exercising
  every notation (all 3 slice patterns, all 3 scenario kinds, a hotspot, a chapter,
  an actor lane), plus `order-fulfillment-split/`, the same document laid out as a
  manifest + one file per registry/slice.
- `schema/architecture.schema.json` + `schema/scripts/architecture-check.js` — the coordinating document:
  several systems' documents, the edges between them and across the edge of the whole, and flows; the checker
  enforces its four rules and reports coupling. `schema/examples/architecture/` is a worked example, and
  `schema/examples/links/` one with each system in its own repository, named by release (0.3.0). See
  `schema/README.md`.
- `schema/manifest.schema.json` + `schema/scripts/{split,join,roundtrip-check}.js` —
  the multi-file composition layer: split a document into a manifest + files, join
  it back losslessly. See `schema/README.md`.
- `docs/design-notes.md` — design decisions and rationale for anyone extending the
  schema.
- `docs/methodology-notes.md` — EventModeling methodology reference (workshop
  steps, facilitation rules, the 20 Rules, anti-patterns) kept for context; doesn't
  map to schema fields directly.
- `resources/README.md` — points to the third-party reference document the schema
  was drafted from (Nebulit's "Event Modeling Cheat Sheet", not redistributed here)
  and to `docs/methodology-notes.md` for its extracted conceptual content.
- `CHANGELOG.md` — what changed at each `eventModelingSchemaVersion`.

## Status

`eventModelingSchemaVersion` `6.10.0`. `CHANGELOG.md` lists every change since 1.0.0; the
main additions are:

- **2.x:** typed fields; `translation` removed; `aggregate` tagging; a multi-file
  composition layer; the `sliceStatus` value `accepted`; derived read-model fields,
  stream-ending events and scoped queries; a grouped-rollup `groupBy` derivation;
  date-range filters (`readModel.filters`); command authorization (`requiredRole`,
  `fieldGatedRole`, `requiredOwnership`, `scope`) and `readModel.requiredRole`.
- **3.0.0** (the one breaking change): a required `field.piiSubject`, naming whose key a
  PII value is encrypted under.
- **3.1.0–3.1.1:** `match` filters for searchable fields, PII included, with normalizers
  pinned exactly.
- **3.2.0:** `readModel.selfAccess`, letting a caller read their own rows, and
  `dataSubjects.erasure`, saying who may erase a data subject.
- **3.3.0:** `outcomes`, saying which events a command emits together and which are
  alternatives.
- **3.4.0:** `ingresses`, letting a third party such as a payment processor call a command.
- **3.5.0:** timers and schedules, automations started by time.
- **3.6.0:** `effect`, an automation that calls the outside world.
- **3.7.0:** `partitioning`, putting every stream and read-model row in a partition (such
  as a tenant) by default.
- **3.7.1:** clarifications: an erasure declaration authorises a *request* for erasure,
  and a data subject belongs to one partition.
- **3.8.0:** read access for callers without `requiredRole`: a scope can grant access
  (`grantsAccess`), `selfAccess` can take a param, and a stateView scenario can name its
  caller.
- **3.9.0:** `readModel.removedByEventIds`, events that remove the row they target.
- **3.10.0:** `command.refuseWhen`, refusals declared on a command over the aggregate's
  own state and the command's fields.
- **3.11.0:** numeric comparisons in a refusal condition (`lessThan`, `atMost`,
  `greaterThan`, `atLeast`).
- **3.12.0:** conditional outcomes: an alternative in `outcomes` can say when it applies
  (`when`, a declared condition or `"hand"`) and fix values on its events (`set`).
- **3.13.0:** repeated events in an outcome (`repeated`): one decision can emit an event once per
  item, such as a payment per person paid.
- **3.14.0:** `readModel.rowKeyField`: rows keyed by a field the events carry rather than by
  their stream.
- **3.15.0:** `requiredOwnership.stateField`: ownership decided by the aggregate from its own
  state, never from a read model.
- **3.16.0:** `readModel.rowsPerListItem`: a row per group of a stream's list items (with
  `sumOfItems`), and `byEvent`, a field's literal chosen by which event fired.
- **3.17.0:** `readModel.projection: "hand"`: a read model built by a hand-written projection, whose
  view scenarios a host check proves against the host's own code.
- **4.0.0 (breaking):** `scope.memberOfVia.actorField`: the document names the field holding a member's
  actor id, rather than leaving it to a generator's convention. `scope.message`: a scope refusal's own
  message.
- **4.1.0:** `when.role` on a command scenario: the role its actor holds, so a scenario can show a
  role's bypass, or a role being refused.
- **4.2.0:** `public` on an event or command, at a version: what another system may use. With it, a second
  schema, `architecture.schema.json` (0.1.0): the **coordinating document** for systems that work together,
  and its checker (below).
- **5.0.0 (breaking):** `targetIdField` on every automation started by an event: the trigger's field whose
  value is the stream its command acts on. Before, each generator derived the stream, and could not reach an
  existing one named by a field.
- **6.0.0 (breaking):** the document names messages, never their sources: an ingress loses its verification and
  delivery id, `schedule`, delay cancellation and scenario `elapsed` are gone, and `outputs` names a message that
  leaves with nothing coming back. Sources are configured by surface tooling, which refers to the model by id.
- **6.7.0:** `readModel.rowKeyField` may list several fields that name a row together, the read model's `idAttribute`
  field holding their values joined.

A companion lint tool remains future work. Validation here is structural only — see
`schema/README.md` for exactly what that means and what's deliberately left to a
separate lint/review layer.

## Related projects

Documents in this format are generated and checked by two CQRS platforms, each of which vendors a copy of the
schema and refuses a document it doesn't satisfy:

- **[pocketcqrs](https://github.com/jamestryand/pocketcqrs)** — `pocketcqrs schema import | verify` generates
  JS functions or a Go program from a document and runs its scenarios against the generated code
  (schema 6.0.0 from v0.25.0).
- **[dotnetcqrs](https://github.com/jamestryand/dotnetcqrs)** — `dotnetcqrs-codegen generate | verify`
  generates C# deciders, projections, reactors and an optional host, and runs the scenarios the same way
  (schema 6.0.0 from 0.42.0).

Documents are authored with the `eventmodeling` skill in
**[cqrs-skills](https://github.com/jamestryand/cqrs-skills)**, which runs the method with a person and ends in a
document of this schema. There is no separate authoring GUI.

## License

MIT (see `LICENSE`).

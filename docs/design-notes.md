# Design notes — eventmodeling.schema.json v1

Decisions made while drafting the schema, and why, for whoever touches this next.

## Structural validation vs. methodology validation are two separate gates

The schema enforces only that a document is *well-formed*: every slice has the
fields its `pattern` requires, every scenario's `kind` matches what its slice allows,
ids look like ids. It deliberately does **not** enforce the EventModeling "20 Rules"
— e.g. "every command has a reason," "every read model answers a question," or the 4
anti-pattern cardinality checks (one Command/Read Model fanning to too many Events,
one Screen driving too many Commands, a slice with no scenarios while its siblings
have some).

Why: those rules describe a *finished*, reviewed model — not a well-formed document.
A command without a reason isn't malformed, it's incomplete, and an authoring tool
needs to be able to save incomplete/in-progress models (that's exactly when
structural validation matters most — a draft still needs to parse). Making `reason`/
`question` schema-required would also train people to write `reason: "TODO"` just to
pass validation, which satisfies the schema while defeating the entire point of the
rule — the design conversation the rule exists to force never happens.

Instead: keep methodology checks as a **separate lint, run at a later gate** (e.g.
merge/publish, not parse) where the review is meaningful because it happens at a
moment someone actually cares (shipping/merging), while drafting stays fluid. This
schema does not implement that lint — it's a future companion tool's job.

Concretely, in this schema: `Command.reason` and `ReadModel.question` are optional;
no `maxItems` appears anywhere an anti-pattern needs to stay observable
(`Slice.eventIds`, `ReadModel.builtFromEventIds`, `Slice.scenarios`); and there is no
attempt to verify that ids referenced by `swimlaneId`/`eventIds`/`readModelId`/etc.
actually resolve to an entry in the corresponding registry (JSON Schema has no
cross-property lookup keyword for this anyway).

## Flat, id-keyed registries instead of nesting

Events, Commands, Read Models, Screens, and Automations are each a top-level object
keyed by id (`events: {"order-placed": {...}}`), not embedded inside the slices that
use them. Slices reference them by id string.

Why: the same event legitimately appears in multiple slices — that's exactly what
the fan-in/fan-out anti-patterns are measuring. Nesting would force either duplicate
definitions (which drift) or picking one "owning" slice arbitrarily. Using the id as
the *object key* (rather than an `id` field inside array items) gets uniqueness
enforcement for free via `propertyNames` + `additionalProperties`, and keeps the
identifier in exactly one place — which also directly serves a future
`eventmodeling-change-sync` consumer: renaming is just changing `name`, the id/key
never moves.

`slices` and `swimlanes` are the two exceptions that stay as ordered arrays — their
position is part of the model's meaning (time flows left→right for slices; swimlane
stacking order is part of the diagram), unlike events/commands/etc. which have no
intrinsic order.

Cross-references always point child→parent (`Event.swimlaneId`, `Slice.chapterId`,
etc.), never the reverse — one source of truth, no membership lists to keep in sync.

## `allOf` + `if`/`then`, not `oneOf`, for pattern-specific shapes

Both `Slice` (3 patterns) and `Scenario` (3 kinds) have a base shape plus fields that
depend on a discriminator (`pattern` / `kind`). This is implemented as `allOf` of the
base schema plus one `if`/`then` block per discriminator value, with a single
top-level `unevaluatedProperties: false`.

**Do not** rewrite this as `oneOf` with per-branch `additionalProperties: false` —
each `oneOf` branch is evaluated independently and can't see the shared base
schema's properties, so a valid document (which legitimately has both the base
fields and the pattern-specific ones) fails every branch and the whole `oneOf`
fails unpredictably. `allOf`/`if`/`then` + `unevaluatedProperties` is the correct
2020-12 idiom for "shared base + discriminated extension."

## Slice status has a conventional default, not a schema default

`status` is required on every slice (no schema-omittable), but `"created"` is
documented as the value an authoring tool should pre-fill for a brand-new slice —
that's a UX convention, not something JSON Schema's `default` keyword can enforce
(it only affects generation/documentation tooling, not validation).

The value set is a design-session board vocabulary, not part of the structural
contract a code generator reads — but it is a closed `enum`, so a value outside it
is a hard validation failure, and because `status` is defined on `sliceBase`
(referenced from `slice`'s `allOf`), that failure drops `sliceBase`'s evaluated
properties and the sibling `unevaluatedProperties: false` on `slice` then reports
`id`/`name`/`swimlaneId`/`chapterId`/`businessCapability`/`status` as unevaluated —
a cascade that looks like a defect in the `allOf` + `if`/`then` shape but is only
ever an out-of-enum `status` (or any other `sliceBase` keyword failing). `2.1.0`
added `"accepted"` after real authoring hit exactly this: a `planned → accepted`
sign-off step with no enum value to land on. When extending the set, prefer adding
a value over leaving authors to overload an ill-fitting one.

## Deliberately excluded from v1

- **The UI-only "screen after screen" walkthrough notation** from the cheat sheet
  ("show UI-only interaction by just showing one screen after the other — no
  commands, events"). It touches none of the 5 elements this schema models — it's
  arguably a prototyping tool's concern, not a *document*
  schema concept. A deliberate exclusion, not an oversight.
- **Referential-integrity checking and anti-pattern detection tooling.** Both need a
  companion script/linter operating on a parsed document, not schema keywords.
- **Multi-file `$ref` splitting.** Single file is plenty at this size; revisit if
  `$defs` grows substantially — revisited in v2, see below.

## v2: typed fields (M1)

v1 deliberately left Event/Command/ReadModel payloads untyped (`data`/`queryParams`/
`result` in scenarios were free-form objects). Comparing against Nebulit's official
`event-modeling-spec` (the schema behind their actual tooling product) showed this
was the single biggest completeness gap for real codegen use — their `Field` type
(name/type/optional/cardinality/subfields/`idAttribute`/`pii`) lets a generator emit
real typed DTOs, flag PII for redaction, and identify the key/id field. A separate
architecture reference doc's framing of "Contracts (Events/Commands/DTOs) shared
between services as independently-versioned packages" reinforced that payload
typing is a first-order concern for the code these documents are meant to generate.

Added a `field` `$def` (name/type/description/optional/cardinality/`idAttribute`/
`pii`/recursive `subfields`) and an optional `fields` array on `event`, `command`,
and `readModel` definitions only (not `screen`/`automation` — those aren't
data-bearing per the methodology). Deliberately narrower than Nebulit's `Field`:
skipped their `example`, `mapping`, `technicalAttribute`, `generated`, `schema`
properties for now — nothing currently consuming this schema needs them, and they
can be added later without breaking anything, since `fields` is optional throughout
(a v1 document with no `fields` anywhere stays valid unchanged).

Type enum values are lowerCamelCase (`string`, `boolean`, `integer`, `long`,
`decimal`, `double`, `date`, `dateTime`, `uuid`, `custom`) rather than Nebulit's
PascalCase, to match this schema's existing casing convention throughout — a
deliberate style divergence, not an inconsistency.

## v2: `translation` removed; `automation`'s `readModelId` made optional

v1 had a 4th slice pattern and scenario kind, `translation` (`Event(s) → Read Model
→ Event(s)`, no command), taken from the cheat sheet's "4 Patterns." It's removed in
v2. Reasoning, worked out over several rounds of checking against primary sources
rather than the cheat sheet alone:

- **The cheat sheet is not the canonical source and contains an error here.** The
  user supplied two more authoritative materials: `architecture.drawio.pdf` (a CQRS/
  event-sourcing reference deck) and `eventmodeling_blueprint_large.jpg` (a worked
  example blueprint attributed to Adam Dymitruk, EventModeling's originator), plus
  Dymitruk's own article (<https://eventmodeling.org/posts/what-is-event-modeling/>).
  None of these support `Event → Read Model → Event` as a real shape.
- **Dymitruk's cycle has no ViewModel→Event edge.** The canonical cycle is
  Command→State (applied), State→Event (decide/evolve), Event→ViewModel
  (projection), ViewModel→Command (a new decision informed by state). A View/Read
  Model is only ever a sink for events and a source for *commands* — never a source
  of events directly. The article states outright: "the views are passive and cannot
  reject an event after it's been stored in the system" — and, more tellingly, no
  worked example anywhere in the article or the blueprint shows a View producing an
  Event without an intervening Command.
- **The article's own "Translation" pattern has no stated mechanism**, just a
  motivating example (translate GPS coordinates into "Guest left hotel"/"Guest
  returned to hotel room") — it never specifies Event→ReadModel→Event. The
  blueprint's own worked version of that *exact* example ("Hotel Proximity
  Translator") shows an explicit **Command** ("Translate To Location") mediating
  between the input GPS events and the resulting events — i.e. `Event(s) → Command →
  Event(s)`, the same shape as `stateChange`, just automated and boundary-crossing.
- **The architecture deck's independent "Commands & Events differentiation"
  principle agrees**: Commands are rejectable (not yet historical); Events are
  historical facts and cannot be rejected. A pattern that skips the Command step
  removes the one thing that made the resulting Event's production a *decision*
  rather than an unconditional pass-through.
- Given that, `translation` never had a distinct GWT shape at all — it's exactly
  `automation` (`Event(s) → [Read Model] → Command → Event(s)`), differing only in
  *why* it exists (adapting an external/foreign vocabulary) rather than *how* it's
  structured. "Translation," "Bridge" (the architecture deck's term for the same
  thing — "similar to the denormalizer, however its purpose is to bridge events from
  other services and map them to commands within this service"), and "Reactor" (an
  informal general label) are three names for the same shape from three different
  vocabularies, not three different patterns.
- Also, comparing Nebulit's *official, shipped* `event-modeling-spec` (as opposed to
  their cheat sheet) — it has no `TRANSLATION` sliceType either. What was originally
  read as a gap in their product turned out to be evidence the pattern doesn't hold
  up in practice, not an oversight.

**Concretely**: `translation` removed from `slicePattern` and `scenarioKind`; the
`sourceEventIds`/`targetEventIds`/`readModelId`-required slice shape and the
`when: eventRef` scenario shape are gone. `automation`'s `readModelId` changed from
required to optional — the fix that actually keeps `automation` itself honest: many
real automations (particularly boundary-crossing "Bridge" ones) are stateless,
straight `Event(s) → Command → Event(s)`, and forcing a Read Model onto them was the
same mistake `translation` made, just softer (an unnecessary field rather than a
missing Command). `automationId`/`triggerEventIds`/`commandId`/`resultEventIds`
stay required — an automation always needs a Command mediating its output.

"Bridge" (boundary-crossing: an automation's `triggerEventIds` are owned by a
different `swimlaneId` than the slice's own) stays a **derived, documented
classification** of `automation`, not a stored field or a separate pattern — same
reasoning as not storing Nebulit-style `INBOUND`/`OUTBOUND` dependency records:
it's mechanically computable from data already in the document.

## v2: `aggregate` on Event/Command (not `streamId`)

Originally planned as a `streamId` hook (rest of M2), renamed after clarifying what
was actually needed. Two distinct concepts were being conflated:

- **Instance identity** — e.g. `order-123`. In event-sourcing systems this is
  usually the same value under two names: "aggregate ID" (domain-modeling
  vocabulary) and "stream ID" (storage vocabulary, since one stream commonly *is*
  one aggregate instance's event log). This is runtime **data**, not schema
  metadata — and it's already covered: M1's `idAttribute: true` flag on a `Field`
  marks exactly this.
- **Type classification** — "this Command/Event definition targets aggregate-type
  `Order`," independent of any one instance. This is genuinely a static property of
  the *definition*, comparable to Nebulit's `aggregate` (string) field.

`streamId` was the wrong name for the second concept: it implies instance-level
data (already handled by `idAttribute`), and it imports an ESDB-flavored assumption
("stream" as a first-class primitive) that doesn't fit Kafka, which has no "stream"
entity at all — just topics and partition keys. A storage-agnostic type-level tag
lets a codegen tool decide independently whether that becomes one Kafka topic, one
ESDB stream category, or something else; the instance-level partition
key/stream name still comes from the `idAttribute`-flagged field, not this tag.

Added optional `aggregate` (string) to `event` and `command` definitions only —
not `readModel` (typically cross-cutting, spans multiple aggregates by nature) or
`screen`/`automation` (not domain concepts in this sense). Not every
Command/Event needs one: a boundary notification like `Notify Shipping Partner` /
`Shipment Notified` isn't targeting a domain aggregate at all, and the worked
example leaves those untagged deliberately.

## v2 M3: multi-file composition layer

A single document is fine at example scale but doesn't stay so as a working model
grows — and Nebulit's per-slice-file approach (each slice a standalone file) was
the direct comparison point that started this. Their approach duplicates full
element definitions into every slice that uses them, because they split by slice
*without* first solving element identity; we didn't make that mistake in v1 (flat
id-keyed registries, single definition per id), so splitting and rejoining our
documents can be lossless where theirs can't.

**Key decision: this needed no change to the document schema's logical shape at
all.** `eventmodeling.schema.json` still validates exactly the same single-document
shape it always has. What's new is a **manifest** (`manifest.schema.json`) plus a
**pure, mechanical split/join transform** (`scripts/split.js`, `scripts/join.js`)
layered on top:

- The manifest owns `swimlanes`, top-level metadata, which file holds each
  non-empty registry, and — critically — the **ordered list of slice file paths**.
  Order lives in exactly one place. It is *not* reintroduced as a per-slice `index`
  field, which would recreate the dual-source-of-truth flaw already identified in
  Nebulit's schema (`Slice.index` *and* array position, able to disagree).
- Slice files and registry files are referenced by **explicit path**, not
  discovered by filename convention. This is what makes arbitrary reorganization
  free: someone can lay slice files out flat, grouped by swimlane, grouped by
  pattern-role (`slices/bridge/`, `slices/denormalizer/`, etc. — a real idea raised
  during design, folding automations by whether their `triggerEventIds` cross a
  swimlane boundary), or any other scheme, and the manifest just points at wherever
  they ended up. No classification logic needed in the tooling itself for this.
- `join.js` reassembles a manifest + its referenced files into exactly the shape
  `eventmodeling.schema.json` validates, including re-stamping the top-level
  `$schema` pointer (read from the canonical schema's own `$id`, not duplicated) —
  a joined document is always meant to validate against that schema, regardless of
  whether the manifest itself declares one. `split.js` is the exact inverse.
- `scripts/roundtrip-check.js` proves the two are true inverses: split a known-good
  document, join it back, deep-compare (`assert.deepStrictEqual` — order-independent
  for objects, order-preserving for arrays, which is what's wanted for `slices`/
  `swimlanes`) against the original. Both worked examples pass (`npm run roundtrip`).
- `manifest.schema.json` validates only the manifest's own skeleton (paths,
  swimlanes, metadata) — it deliberately duplicates the tiny `id`/`swimlane` shapes
  from the main schema rather than fighting cross-file `$ref` resolution for two
  defs that rarely change; real structural correctness is re-checked against
  `eventmodeling.schema.json` once joined, so this duplication is low-risk.
- `examples/order-fulfillment-split/` is a committed, permanent worked example of
  the layout (generated from `examples/order-fulfillment.json` via `npm run
  split`), not just an ephemeral test artifact.

**Deliberately not done**: a Nebulit-format import/export converter, built on this
same join/split seam. Scoped as a separate follow-on (M5), not core v2 — exporting
would need to duplicate elements per-slice per their model (lossy in guarantees,
not data), and importing needs a reconciliation pass for any inconsistent
duplicates found in a real Nebulit document.

## v2.2.0: derived read-model fields, stream-ending events, scoped queries

Came from using code generators (`dotnetcqrs`/`pocketcqrs`) on an application's
model, not from re-reading the methodology cold. A generic single-event field-merge —
copy whichever payload keys share a name with a read-model column, fold every event
as "this stream now exists" — covers most of a model but breaks on three shapes that recur
often enough to be worth naming rather than hand-writing every time:

- **A boolean that toggles between two named events** (e.g. an SSO-enabled flag
  set by one event, cleared by another) — the generic copy never fires, because
  neither event's payload literally carries that field.
- **A per-row count/sum rolled up from a *different* stream** (e.g. how many
  agents are currently assigned to a team — the assignment events live on the
  assignment stream, not the team's) — a single-stream field-merge has no
  `GROUP BY` concept at all.
- **A stream that can be "created" more than once across its lifetime** (assign,
  unassign, re-assign) — the generic fold only ever sets a stream's existence to
  true; nothing ever tells it an event should retract that. This is the same root
  cause as the two above (fold-only-sets), just showing up in the write-side
  decider's existence guard rather than a read-side projection.
- **A query scoped through a relationship the read model doesn't itself carry**
  (a team lead's view of escalated tickets, scoped to the teams they lead — a
  fact that lives in a *different* read model). Not a fold problem,
  but the same underlying gap: nothing in the document states the relationship a
  correct query needs.

**Why schema-level and not "just hand-write it every time":** the whole point of
generating code from a document is that a *class* of recurring shape gets solved
once, in the generator, driven by a declaration — the same reasoning that already
motivated `field`'s typed shape in v2. Leaving these four as permanent hand-write
gaps means re-solving the same problem in every generated backend, which is
exactly the kind of drift risk regeneration is supposed to eliminate.

**Deliberately explicit, not inferred.** An earlier candidate for the third case
was inferring "this event ends the stream" from a scenario proving a create
succeeds after some prior history on the same stream. Rejected: this schema's own
rule from the start ("no attempt to verify that ids resolve... deriving one from
the swimlane would silently merge unrelated stream families") already argues
against silently deriving structural facts from data shape, and a document
author may not have written the very scenario the inference needs yet — the
declaration should not depend on how thoroughly the model happens to be tested.

**Concretely:**
- `field` gains an optional `derivation` (`$def` `fieldDerivation`), a `kind`-discriminated
  shape mirroring `scenario`/`slice`'s existing `if`/`then` pattern: `toggle`
  (`onEventIds`/`offEventIds`/`initial`), `count`
  (`incrementOnEventIds`/`decrementOnEventIds`/`rowKeyField`), `sum`
  (`addOnEventIds`/`subtractOnEventIds`/`amountField`/`rowKeyField`). `rowKeyField`
  names the payload field on the counted/summed events that identifies the target
  row when the events aren't on the read model's own stream; a generator may
  default it to the read model's own key-field name when omitted.
- `event` gains an optional `endsStream` (boolean) — the write-side analogue of a
  read-model `toggle`'s "off" event, for the one piece of state every generator
  already synthesizes itself (a stream's existence) rather than a value declared
  anywhere in the document.
- `readModel` gains an optional `scopes` (array of `$def` `readModelScope`):
  `{ param, via: { readModelId, matchParamTo, selectField, filterLocalField } }`,
  declaring that a query param resolves to a filtering set via a different read
  model, rather than naming one of this read model's own columns. Placed on the
  read model rather than the querying slice — the scoping *capability* is a
  property of the data, and one declaration then serves every slice that queries
  it (a scope-free query just never supplies the param).
- All three are optional and additive; a 2.1.0 document validates unchanged
  against 2.2.0. As with `builtFromEventIds` today, this schema does not verify
  that an `onEventIds`/`via.readModelId` reference actually resolves to a real
  element — that stays the future methodology-lint's job (see "Structural
  validation vs. methodology validation," above), not a JSON Schema concern
  (no cross-property lookup keyword exists for it anyway).
- Deliberately NOT added: a formal aggregate-state object. `endsStream` is the
  one flag needed to make the synthesized `Exists` correct across a full
  create/end/re-create lifecycle; a general aggregate-state schema is a bigger
  change with no second use case yet.

## v2.3.0: grouped-rollup derivation (`groupBy`)

Came from the same pressure as v2.2.0: `field.derivation`'s three v2.2.0 kinds
(`toggle`/`count`/`sum`) only ever produce a single scalar value per read-model row. A
grouped rollup needs a genuinely different shape. For example, a `sales-periods` read
model whose `customerTotals` field is a *list* of `{customerId, discountedUnits,
discountAmount}` rows nested inside each sales-period row, one row per distinct customer
who placed discounted orders in that period. This is the second time a grouped-rollup shape has
come up (the first, `count`/`sum`'s own `rowKeyField`, only covers "many independent
top-level read-model rows keyed by X," not "one nested list inside a single row").

**Design question this needed to resolve first** (flagged open since 2026-09-02):
does the nested list-of-objects shape need a new `Field`-level concept, or
does a single generalized `derivation.kind` value suffice? Resolved as the latter, for
one reason: `field` already has everything the *shape* needs — `cardinality: "list"` +
recursive `subfields` (added in v2, for typed nested objects generally) already
describes "a field whose value is a list of `{customerId, discountedUnits, discountAmount}`
records." What was missing was only the *derivation* — how those rows and their values
get computed — not the shape itself. So `groupBy` is a `fieldDerivation` kind like the
other three, requiring only one new property (`groupByField`, the payload field whose
distinct values become the list's rows), and each **subfield** carries its own ordinary
`derivation` (`sum`/`count`/`toggle`, recursively — `field.subfields` items are already
full `field` objects) computed *within* that subfield's group rather than across the
whole read model. No new recursion or `$def` was needed for this — `field`'s existing
recursive shape already gives it for free. The field named by `groupByField` itself
needs no `derivation` — its value is just the grouping key's own value, copied straight
from the matching event payload, the same way an un-derived field already copies a
same-named payload key today.

**Enforced structurally, unlike id-reference fields:** `field` gains a same-object
`allOf`/`if`/`then` (mirroring `scenario`/`slice`'s existing pattern) requiring
`cardinality: "list"` and a non-empty `subfields` whenever `derivation.kind` is
`groupBy` — this is a same-object property relationship (not a cross-document id
reference like `onEventIds`/`via.readModelId`), so unlike those, it's cheap and
worthwhile to enforce at the JSON Schema level rather than deferring to the future
methodology-lint. Still NOT enforced (same reasoning as every other `*EventIds`/
`*Field` reference in this schema): that `groupByField` actually names one of the
declared `subfields`, or that a nested subfield's own `addOnEventIds`/etc. actually
resolve to real events — those stay structural-validity gaps by design, same as
`onEventIds` always has been.

**Deliberately narrow scope — what this does NOT solve.** A field like
`sales-periods.customerTotals` typically also needs each contributing event correlated to the specific
sales-period row it belongs to (`order-placed`'s `orderDate` falling within that
row's own `periodStart`/`periodEnd`) and filtered to only orders where
`discountedUnits` is non-zero. Both are deliberately **out of scope here** — the former
is the still-undecided `dateRange` capability (at the time, the bigger of two open
design questions), and folding it into `groupBy` now would have pre-committed part of
that separate decision. A document
using `groupBy` alone gets the grouping/fold mechanism generated; row-scoping by date
range and value-filtering the contributing events still need either a small hand-written
wrapper or the future `dateRange` capability landing on top. Chosen deliberately (over
bundling both in one change) to keep this addition shippable and independently useful
for grouped-rollup shapes that don't need date scoping at all.

**Concretely:**
- `fieldDerivationKind` gains `"groupBy"`. Its `fieldDerivation` branch requires one
  property: `groupByField` (string) — the source event payload field whose distinct
  values become one row each in the parent field's list.
- `field` gains a cross-property `allOf`/`if`/`then`: `derivation.kind: "groupBy"`
  requires `cardinality: "list"` and non-empty `subfields`.
- No changes to `event`, `command`, `readModel`, or any other `$def`.
- Additive; a 2.2.0 document validates unchanged against 2.3.0. Verified: `npm run
  validate`/`roundtrip`/`validate:manifest` all green unchanged; a smoketest document
  modeling `sales-periods.customerTotals` with `groupBy` + nested `sum` subfields
  validates; two malformed variants (missing `groupByField`; `groupBy` on a field
  missing `cardinality`/`subfields`) are each rejected with a single clean error.

## v2.4.0: `readModel.filters` — single-field date-range query filtering

The other half of the same `dateRange` gap `groupBy` (2.3.0) deliberately left out.
Consider an export scenario (say `export-warehouse-slice`, against an `orders` read
model) that needs its `orderDate` field range-tested against `last7Days`/
`lastCalendarMonth`/a `custom` `from`/`to` pair; sibling export/report scenarios in the
same model (`export-admin-slice`, `export-customer-slice`) need the identical shape.
Checked against the `dotnetcqrs` codebase before designing, not assumed: `readModel.scopes` (2.2.0) has no production consumer today —
only the verify harness's `SelectRowsAsync` reads it, to *simulate* what a real query
gateway would do (`HarnessProgram.txt:206`'s own comment says so) — and that same harness
currently skips any object-shaped `queryParams` value outright
(`HarnessProgram.txt:190-195`), which is exactly the shape a `dateRange` param takes, so
such a scenario fails today on unfiltered rows, not close-but-wrong filtering.

**Deliberately narrow, same move as `groupBy`.** A single-field WHERE-range filter with
named presets only — explicitly NOT `customerTotals`-style cross-row/cross-stream
correlation (`orderDate` falling inside a *different row's* `periodStart`/`periodEnd`).
Building `groupBy` had already shown that shape doesn't generalize under a schema-level
derivation; it had to be hand-written as a query of its own — an export like this one
actually needs a plain
single-field range filter against one of the read model's own columns, a much smaller
and more clearly reusable capability than the original "comparable to `groupBy`"
estimate assumed.

**Design question this needed to resolve: presets closed or extensible?** Resolved as a
closed `enum` (`$def` `dateRangePreset`: `last7Days`/`lastCalendarMonth`/`custom`), same
precedent as `sliceStatus`/`fieldDerivationKind` elsewhere in this schema — every named
preset is date math a generator must actually implement, so an open-ended string here
would let a document declare a preset no generator could ever honor. Extending the set
later is a minor, additive version bump (exactly how `sliceStatus` gained `"accepted"`
in 2.1.0 and `fieldDerivationKind` gained `"groupBy"` in 2.3.0), not a design change.

**Runtime value shape is a documented convention, not a schema constraint** — consistent
with this schema's existing boundary (`data`/`queryParams`/`result` in scenarios stay
untyped `object`, see "Structural validation vs. methodology validation," above).
The model that prompted this already used this exact shape in its export scenarios,
before this schema change: a `queryParams` value for a `dateRange`-filtered param is
`{ "kind": "<preset>" }` for a named preset, or `{ "kind": "custom", "from": "<ISO
date>", "to": "<ISO date>" }` for the custom bound — `from`/`to` are fixed property
names, not configurable per-filter, since there is exactly one bounded-range shape to
express. `kind` (not e.g. `preset`) as the discriminator property name inside that value
was chosen to match the schema's own established discriminator-naming convention
(`scenario.kind`, `fieldDerivation.kind`) — and it was already the name that model's
author had independently picked before this schema change existed, which is taken as
confirmation the convention reads naturally to someone authoring a document by hand, not
just to the schema's own internal consistency.

**Concretely:**
- `filterKind` (new `$def`, currently one value: `"dateRange"`) and `dateRangePreset`
  (new `$def`: `last7Days`/`lastCalendarMonth`/`custom`).
- `readModelFilter` (new `$def`): `{ param, field, kind }` always required, plus a
  `kind`-discriminated `allOf`/`if`/`then` (mirroring `fieldDerivation`/`scenario`/
  `slice`'s existing pattern) requiring `presets` (non-empty, unique, `dateRangePreset`
  values) whenever `kind` is `"dateRange"` — the only kind today, but shaped so a future
  second `kind` (e.g. a numeric range) doesn't need restructuring. `param` names the
  query param (mirrors `readModelScope.param`); `field` names the local read-model
  column being range-tested (mirrors `readModelScope.via.filterLocalField`, but no `via`
  indirection is needed here since the target field is always this read model's own).
- `readModel` gains an optional `filters` (array of `readModelFilter`), sibling to
  `scopes`.
- No changes to `event`, `command`, `scenario`, or any other `$def` — `queryParams` stays
  an untyped `object`, per the convention above.
- Additive; a 2.3.0 document validates unchanged against 2.4.0. Verified: `npm run
  validate`/`roundtrip`/`validate:manifest` all green unchanged; a smoketest document
  modeling a date-range export like the one above (`last7Days` and `custom` scenarios
  against `orders.orderDate`, alongside a `warehouseManagerId` scope) validates;
  two malformed variants (a `dateRange` filter missing `presets`; a `presets` entry
  outside the closed enum) are each rejected with a single clean error.

## v2.5.0: command authorization

Came from authorization work on an application's model: every command in it was
either ungated or hand-gated by an ad-hoc check written directly in a literal host
route (one hand-written host class per area) — the same class of recurring
hand-write this schema has repeatedly chosen to invest in generating instead
(`endsStream`/`derivation`/`scopes`/`groupBy`/`filters` all followed this same
path). That model surfaced four distinct shapes, not one: a plain role
requirement; a role requirement conditional on a payload field's value; an
ownership requirement (actor must own the target row); and a role-bypass-else-
scoped-membership requirement. All four are additive, all four are grounded in
real commands and, notably, in real *already-hand-written* code this addition
replaces rather than merely supplements.

**Why `requiredOwnership` needed a `via` lookup, not a bare field name.**
An early sketch used a bare `targetField`. Checked against the actual dispatch
architecture before finalizing: authorization has to be decided *before* a
command's decider runs (no earlier hook exists to inspect current aggregate
state), off a read model, the same way the hand-written flagging host already
did its own team-membership check. So `via` reuses
`readModelScope`'s vocabulary (`readModelId`, plus `keyField`/`ownerField`
naming the lookup and the compared field) rather than inventing new names for
the same idea.

**Why `requiredOwnership` and `scope` stayed two declarations instead of one.**
They share a first step (resolve a value from the target's own read-model row)
but diverge on the second: `requiredOwnership` compares that value to the
actor's own id directly (equality); `scope` checks the actor's own id is a
*member of a set* resolved through a second read model (membership) — the same
semi-join shape `readModelScope` already uses for query-time filtering, just
triggered at authorization time instead. A single declaration covering both
would need an optional second stage whose mere presence or absence silently
switches the check's meaning — exactly the kind of implicit derivation this
schema has consistently rejected elsewhere (see `endsStream`, deliberately
explicit rather than inferred from scenario shape). Two named declarations,
sharing a generator-side evaluator for the bypass-then-resolve order, keep the
meaning of each visible from its own name.

**Why `fieldGatedRole` got a real shape instead of staying a hand-write
exception.** That model had two commands needing it, not one (in a model like this,
think of inviting a user and changing a user's role), with an identical `{field, value, requiredRole}`
shape — clearing the same "recurs, don't hand-write it a second time" bar
`groupBy`/`filters` each used before being built.

**What this addition does NOT need to solve: where a role claim like
"administrator" actually comes from.** `requiredRole` is a plain
`commandRole` (kebab-case id, or an array of them) — not an enum closed over
any particular aggregate's role field, the same "doesn't verify a reference
resolves" boundary every `*EventIds`/`via.readModelId` field in this schema
already has. A role value sourced from outside any `user`-shaped aggregate
entirely (an "administrator" role the design kept as a separate concept, not a
`user.role` value) is exactly as well-formed under
`requiredRole` as one sourced from it. This schema is deliberately indifferent
to how an actor's role claim gets populated at runtime — that's a host-layer/
authentication-enrichment concern, same "auth is deliberately not built into
this library" split `dotnetcqrs`'s `CqrsGatewayEndpoints` already states for
authentication itself, now extended to authorization.

**Concretely:**
- `command` gains four optional properties: `requiredRole` (new `$def`
  `commandRole`), `fieldGatedRole` (new `$def` `commandFieldGatedRole`),
  `requiredOwnership` (new `$def` `commandOwnership`), `scope` (new `$def`
  `commandScope`) — see `CHANGELOG.md`'s 2.5.0 entry for each `$def`'s full
  shape.
- No changes to `event`, `readModel`, `scenario`, or any other `$def`.
- Additive; a 2.4.0 document validates unchanged against 2.5.0. Verified:
  `npm run validate`/`roundtrip`/`validate:manifest` all green unchanged; a
  smoketest document exercising all four new keywords (`requiredRole` in both
  single-value and array form, `fieldGatedRole`, `requiredOwnership`, and
  `scope` with a `bypassRoles` entry) validates; three malformed variants
  (`requiredOwnership` missing `via`; `scope` missing `memberOfVia`;
  `fieldGatedRole` missing `requiredRole`) are each rejected with a single
  clean error.
- One implementation-level refinement beyond the design proposal's literal
  text: `commandFieldGatedRole.value` uses `oneOf` over `string`/`boolean`/
  `number` rather than a `type` array — ajv's strict mode flags bare
  `"type": [...]` union arrays (`strictTypes`), and this schema had no prior
  precedent for that form anyway; `oneOf` is the idiom already used elsewhere
  here (`hotspotTarget`, `commandRole`).

## v2.6.0: `readModelQuery.asOf` — scenario-level clock pin

The other half of the gap `filters` (2.4.0) left open: a `dateRangePreset`-filtered
scenario pins its `given` event data to a fixed date, but has no way to pin what "today"
means when a verify runner resolves `last7Days`/`lastCalendarMonth` against it. Every
such scenario therefore silently drifts out of its own window on a rolling cadence
(`last7Days`: roughly every 7 days from whenever `given` was last grounded) and starts
failing verification for no real code reason. It happened in practice: a `last7Days`
scenario flipped from passing to failing purely from calendar drift, exactly as
predicted when `filters` shipped.

**Why a clock pin on the query rather than on the scenario as a whole.** `asOf` is only
ever meaningful next to a `filters`-declared preset — a scenario with no such filter has
nothing for it to pin. Rather than a scenario-level field that's vacuous most of the
time, it lives on `readModelQuery` itself (sibling to `queryParams`), the same object
that already carries the one thing it's pinning a clock for.

**Why a bare date rather than a full timestamp.** Every existing consumer of a
`dateRangePreset` (`last7Days`/`lastCalendarMonth`) reasons in whole calendar days, not
times of day — matching `given`'s own `orderDate`-shaped event data, which is already
date-only across every scenario that uses this preset. A full ISO 8601 timestamp would
invite a precision this schema has no present use for, and no generator has asked for.

**Why this schema stops at declaring the shape.** Exactly the same split `filters`
itself drew: this schema only says a scenario's query can carry a fixed date. Making a
verify runner actually treat that date as "now" instead of reading the live clock is
a generator's job (`dotnetcqrs`'s, for one) — this schema has no runtime of its own to
patch a clock in.

**Concretely:**
- `readModelQuery` gains an optional `asOf` (`{"type": "string", "format": "date"}`),
  sibling to `queryParams`. No new `$def` needed — a plain formatted string, like
  `command.data`'s siblings elsewhere in this schema stay untyped where the schema has
  no opinion, this one gets a real type because, unlike `queryParams`'s free-form
  contents, its meaning (a calendar date) is fully specified by this schema alone.
- No changes to `event`, `command`, `readModel`, or any other `$def`.
- Additive; a 2.5.0 document validates unchanged against 2.6.0. Verified: `npm run
  validate`/`roundtrip`/`validate:manifest` all green unchanged; a smoketest scenario
  adding `asOf: "2026-09-06"` alongside an existing `dateRangePreset` `queryParams` value
  validates; a malformed variant (`asOf` not matching the `date` format, e.g.
  `"2026-13-40"`) is rejected.

## v2.7.0: `readModel.requiredRole` — the read-side mirror of command authorization

Raised 2026-09-08. 2.5.0 gave `command` a full authorization vocabulary
(`requiredRole`/`fieldGatedRole`/`requiredOwnership`/`scope`), and `dotnetcqrs`'s
`CommandAuthorizationGenerator` now enforces it in every generated command route. The
read side never got the equivalent: every generated `GET /api/query/{collection}`
route requires only *an* authenticated actor, never a role. A host can force its
`scopes`-declared read models to the caller's own identity on their scope param by
hand, but every read model *without* a `scopes` declaration still returns its full
tenant-wide contents to any signed-in user regardless of role. In a shop's model, for
example, the `scopes`-declared `orders`, `returns` and `shipments` would be safe, while
`customers` (including `credit_limit`), `products`, `suppliers` and the price lists
would not: a basic-role account reading `/customers` would get the entire customer
list back, credit limits included, not a 403. This was seen in practice in a browser,
not only predicted.

**Why a generated capability rather than a hand-written guard.** This is exactly the
progression `command.requiredRole` itself already went through: `[HAND]`-flagged
per-command guards in hand-written host classes were built first, then replaced
wholesale once the shape
repeated across enough commands to clear the "recurs, don't hand-write it a second
time" bar `groupBy`/`filters`/`fieldGatedRole` each used before being built (see the
2.5.0 entry above). The read side is the direct mirror of a shape that's already
cleared that bar once — there's no reason to make it re-clear it via a second round of
hand-written guards in a host's `Program.cs` first.

**Why the exact same value shape as `command.requiredRole`, not a new one.**
The request asked specifically whether a read model could require *any one of
several* roles, not just one. It already can, for commands: `requiredRole` was
never a single role id — it's "a role id, or a non-empty array of role ids," checked
by membership, not equality (`CommandAuthorization.AuthorizeAsync`'s
`requiredRole.Contains(ownRole)`). `readModel.requiredRole` reuses that exact shape
rather than inventing a narrower one, so e.g. `returns` can declare
`["admin", "warehouse-manager"]` directly.

**Why the backing `$def` is renamed `commandRole` → `roleRequirement`.** Purely
internal — `$def` names never appear in an authored document, only in `$ref`
resolution, so this changes nothing a document author writes. But `commandRole` was
already imprecise before this release (`commandFieldGatedRole.requiredRole` reuses it
too, and that property lives on a command-authorization *sub*-object, not `command`
itself), and stays imprecise if a `readModel` property references a `$def` named
after a different top-level concept. Renamed rather than left as-is or duplicated
into a second identical `$def` — this schema has no precedent for two `$defs` with
identical shape and meaning, and reusing the name without renaming would read as
`readModel.requiredRole` borrowing from `command`'s vocabulary rather than both
sharing a genuinely concept-neutral one.

**What this addition does NOT solve.** Two things, both flagged explicitly for
whoever builds the generator side, not resolved here:
- *Consuming* `requiredRole` — a `ReadModelAuthorization` policy table + evaluator in
  every generated query route, structurally parallel to `CommandAuthorization.cs` — is
  a generator's job. This schema only declares the shape.
- The interaction between a `scopes`-forced param and a coarser `requiredRole` gate on
  the same read model (e.g. does an admin's tenant-wide `returns` view hit the same
  query route as a `warehouse-manager`'s `warehouseManagerId`-scoped one, with the
  param simply omitted, or a separate path?) isn't a schema question — it depends on
  how `dotnetcqrs`'s existing scope-forcing is actually wired today. It is an open
  nuance for the generator work, not something this addition needs to answer.

**Concretely:**
- `readModel` gains one optional property, `requiredRole` (`$ref`
  `#/$defs/roleRequirement`).
- The `$def` previously named `commandRole` is renamed `roleRequirement`; its shape is
  unchanged (`anyOf(id, non-empty array of id)`). `command.requiredRole` and
  `commandFieldGatedRole.requiredRole` now reference the renamed `$def` — no behavior
  change for either.
- No changes to `event`, `command`'s own property list, `scenario`, or any other
  `$def` beyond the rename.
- Additive; a 2.6.0 document validates unchanged against 2.7.0. Verified: `npm run
  validate`/`roundtrip`/`validate:manifest` all green unchanged; a smoketest document
  declaring `requiredRole` on two read models, one as a single role id and one as a
  two-element array, validates; a malformed variant (`requiredRole: []`, violating
  `minItems: 1` on the array branch) is rejected with a clean `anyOf` failure.

## v3.0.0: `field.piiSubject` — whose key a PII value is encrypted under

Raised 2026-09-18 by generator work that is making `pii` do
something: encrypt each PII value under a per-subject key held by a key-management
service, and erase a person by destroying their key (crypto-shredding). The event
log itself is never rewritten. Since 2.0, `pii` had been a bare boolean. That was
enough to *flag* a value, but not to say *whose* it is, and crypto-shredding cannot
work without that.

**Why no default.** The obvious candidate, the aggregate id, is wrong whenever a
stream holds someone else's data. The worked example is the counter-example:
`order-placed.customerEmail` lives on an Order stream but belongs to the customer.
Encrypt it under the order's key and the customer's erasure leaves it readable. That
failure is silent (nothing errors, the data just survives), so the schema makes the
author say it rather than guess.

**Why a sibling field name.** The subject only has to be resolved once, when the
value is first encrypted. After that, a generator stores the subject id alongside
the ciphertext, and reading, replaying and erasing never look it up again. So what
the document must say is only "at write time, whose id is this?", and the most
direct answer is a field on the same element. It is visible in the payload,
checkable in scenarios, and needs no new concept.

**Why no sentinels.** Two were considered and rejected:
- *Aggregate id* adds nothing. Where the aggregate's own data is PII, the element
  can carry its `idAttribute` field and `piiSubject` names it. The subject stays
  visible in the payload rather than implied.
- *Acting user* is a trap. It is right when a person edits their own data and
  silently wrong when anyone else does. A support agent correcting a customer's
  email would encrypt it under the *agent's* key, and it would survive the
  customer's erasure. The explicit equivalent is a subject field plus
  `command.requiredOwnership` (2.5.0) proving the actor owns it, with `bypassRoles`
  for support agents. In the support case the field still names the data subject,
  not the person typing. This matches how the schema already treats the actor elsewhere:
  looked up and checked, never assumed.

**Why one subject per field, not per event.** An event can legitimately carry two
people's PII (a referral: referrer's email and referee's email). A per-event subject
couldn't express that; a per-field one can, at the cost of a little repetition.

**Why breaking.** Making `piiSubject` optional would leave `pii: true` without a
subject meaning "encrypt under… something", the exact silent default this change
exists to remove. The only 2.x documents using `pii` are this repository's own
examples (and copies of them vendored into the generators), so the real cost of the
break is small.

**What this does NOT solve.**
- Reference integrity (the named field exists on the same element and isn't itself
  `pii`) is a generator/lint check, not structural: the same split as
  `rowKeyField`/`amountField`, which also name fields JSON Schema can't resolve.
- Subfields resolve against their own `subfields` array. A PII subfield whose
  subject lives on the parent element isn't expressible. No real document needs
  that yet.
- Lookup by a PII value (e.g. "find the customer with this email") needs a blind
  index. That is out of scope here, as it is in the codegen design.

**Concretely:**
- `field` gains `piiSubject` (`string`, `minLength: 1`).
- `allOf` gains `if pii === true then required: [piiSubject]`, and a
  `dependentSchemas` entry makes `piiSubject` require `pii: true`.
- Examples: `order-placed` gains a `customerId` field (its scenario already emitted
  one) and `customerEmail` declares `piiSubject: "customerId"`. Both order-fulfillment
  examples are bumped to `3.0.0`.
- Verified: `npm run validate`/`validate:manifest`/`roundtrip` all pass. Five
  negative variants are each rejected: a bare `pii: true`, `piiSubject` without
  `pii`, `piiSubject` with `pii: false`, an empty `piiSubject`, and a bare
  `pii: true` on a nested subfield.

## v3.1.0: `match` filters — searching a field, PII included

Raised 2026-09-22 by generator work, while building the read side
of `pii`. Finding a record by email or by name is an ordinary need, and a PII field
could not be searched at all. Its stored value is ciphertext, and the same value
encrypts differently every time, so column equality never matches. 3.0.0 listed
lookup by a PII value as out of scope; this version addresses it.

**Why a filter kind, not a field flag.** Search is a query capability, and
`readModel.filters` (2.4.0) is where the schema already declares those. A `match`
filter names a param and a field, exactly like `dateRange`. The same declaration
works for a non-PII field (plain SQL) and a PII one, so PII gets no special
construct. The generator sees `pii: true` on the named field and changes strategy.

**Why the document states semantics, not a technique.** `mode` says what the
query must do: `exact`, `prefix` or `contains`. It never says "store a hash". This
keeps the schema implementation-neutral, the same split as `field.derivation`
(which says "count these events" and leaves the SQL to each generator). For a PII
field the rule generators follow is *data minimisation*: use the least-revealing
index that satisfies the mode.

| `mode` | Non-PII field | PII field: index stores | Readable at rest? |
|---|---|---|---|
| `exact` | `=` on the normalized value | keyed hash (HMAC) of the normalized value | no |
| `prefix` | `LIKE 'x%'` | keyed hash of each prefix of `minPrefixLength` or more characters | no |
| `contains` | `LIKE '%x%'` | normalized plaintext | yes: the only such mode |

**Why deleting is allowed.** The event log is immutable, which is why PII in it is
encrypted and erased by destroying a key. A search index is a projection, and a
projection can forget. When a data subject is erased, their index entries are
deleted, and "no match" is then the correct answer. That is what makes a
readable-at-rest `contains` index acceptable at all. It must also stay out of
backups and be rebuilt from the log. A hit returns row keys only: displayed values
still come through the normal (encrypted) read path.

**Why normalization is part of the contract.** A hashed index only matches if the
stored value and the query term normalize identically. Two implementations that
disagree would silently miss matches. So `normalize` is declared, with defined
meanings:
- `caseFold`: Unicode case-fold + trim (the default);
- `email`: case-fold + trim;
- `phone`: formatting stripped to E.164 digits;
- `personName`: case-fold, diacritics stripped, whitespace collapsed;
- `none`: exact bytes.

(These loose definitions are pinned exactly, with test vectors, in v3.1.1 below.)

**Known leakage, accepted.**
- Hashed prefixes reveal roughly how long a value is.
- Every hashed mode reveals which rows share a value, which is inherent to equality
  search.
- The hash key is shared across subjects (it has to be, to search across them).
  Erasure therefore works by deleting index entries, not by destroying that key.

**What this deliberately leaves out.**
- *Phonetic matching* ("Smith" finds "Smyth"). It would be a keyed hash of a
  phonetic code, so nothing readable at rest. But the algorithm has to be pinned
  identically across implementations, and no real document needs it yet. It is
  planned for a later minor version.
- *The data subject's lifecycle.* Erasure is a runtime event (a subject is erased,
  their key destroyed, their index entries deleted). This version does not model it
  in the schema. That is a working assumption rather than a settled position: if
  documents start needing to say something about erasure itself, it gets revisited.
- *Reference checks.* That `field` names a field of the same read model, and that
  `prefix`/`contains` target a `string` field, are generator/lint checks. JSON
  Schema can't resolve them, the same as `piiSubject`.

**Concretely:**
- `filterKind` gains `match`. New `matchMode` (`exact`, `prefix`, `contains`) and
  `matchNormalize` (`none`, `caseFold`, `email`, `phone`, `personName`).
- `readModelFilter.allOf` gains a `match` branch: `mode` is required, and
  `normalize` and `minPrefixLength` (integer, at least 2) are optional.
  `minPrefixLength` is only allowed with `mode: "prefix"`. The existing
  `unevaluatedProperties: false` keeps each kind's properties off the other kind.
- Examples: `pending-shipments` gains `orderId`, `customerId`, a PII
  `customerEmail` (`piiSubject: "customerId"`) and an `exact`/`email` match filter.
- Verified: `npm run validate`/`validate:manifest`/`roundtrip` all pass. Of ten
  filter variants, the three valid ones are accepted, and seven are each rejected: a
  match without `mode`; a match with `presets`; a dateRange with `mode`;
  `minPrefixLength` on `exact`; `minPrefixLength: 1`; `mode: "phonetic"`; and an
  unknown `normalize`.

## v3.1.1: `match` normalizers pinned exactly

A clarification of v3.1.0. **No schema shape change.** The meaning of each `normalize`
value is now defined precisely enough that two implementations produce the same bytes.

**Why this was needed.** v3.1.0 defined the normalizers loosely ("Unicode case-fold",
"E.164 digits"), and two gaps showed up in the first implementation:
- *Case folding differs by runtime.* .NET has only a per-character lowercase mapping,
  while Go's `cases.Fold` does full case folding (`ß` becomes `ss`). Both are
  "Unicode case-fold" in loose terms, and they disagree.
- *E.164 needs a country.* Turning `020 7946 0958` into `+442079460958` means knowing the
  number is British. A normalizer that sees one value has no way to know that.

For `contains` on a PII field and for non-PII fields this barely matters, because one
implementation both writes and queries an index. For a **hashed** index (`exact` and
`prefix` on a PII field) it matters a lot. A keyed hash only matches when every writer
and every reader normalize byte-identically, and a mismatch shows up as silently missing
results, not as an error. So the rules below are the contract, and each implementation
must reproduce them, not its platform's nearest equivalent.

**The pinned rules.** Code points are written `U+XXXX`.
- `none`: the value unchanged.
- `caseFold` (the default) and `email` (identical):
  1. Unicode normalization form **NFKC**.
  2. **Lowercase each code point with the invariant (culture-neutral) simple mapping.**
     This is Unicode's one-to-one lowercase mapping, never a one-to-many one, so `ß`
     stays `ß`, and final sigma is not special (`Σ` always becomes `σ`). One
     exception, following .NET's invariant casing: `U+0130` (capital I with dot) is left
     unchanged rather than becoming `i`. Supplementary-plane letters are lowercased too.
  3. **Trim** leading and trailing Unicode `White_Space`. NFKC has already turned `U+00A0`
     and `U+3000` into ordinary spaces, so they are trimmed.
- `personName`: `caseFold` first, then NFD, then remove every code point of general
  category `Mn` (non-spacing marks), then collapse each run of `White_Space` to a single
  `U+0020` and drop leading and trailing whitespace, then NFC. The final NFC puts scripts
  that decompose without marks (Hangul, for example) back into their usual form.
  Punctuation such as `'` and `-` is kept.
- `phone`: trim `White_Space`; if the result starts with an ASCII `+` (`U+002B`), output `+`;
  then append every ASCII digit `0`-`9` in order, and drop everything else. There is **no
  NFKC** step, so fullwidth or other-script digits and a fullwidth plus are dropped, not
  converted. No country is inferred: `020 7946 0958`, `+44 20 7946 0958` and
  `+44 (0)20 7946 0958` normalize to three different values and do not match each other.

**Test vectors.** Every implementation must reproduce these. They were produced by
running the reference implementation (dotnetcqrs's `MatchNormalizer`), not written by
hand. Adjacent code-point tokens in a cell are concatenated with no space between them;
spaces inside a backticked run are real.

| `normalize` | Input | Output |
|---|---|---|
| `caseFold` | `  Ada@Example.COM  ` | `ada@example.com` |
| `caseFold` | `Stra` `U+00DF` `e` | `stra` `U+00DF` `e` |
| `caseFold` | `U+FF21` `U+FF22` `c` (fullwidth `AB`) | `abc` |
| `caseFold` | `U+0130` `stanbul` | `U+0130` `stanbul` (unchanged) |
| `caseFold` | `I` | `i` |
| `caseFold` | `U+1E9E` (capital sharp s) | `U+00DF` |
| `caseFold` | `U+03A3` `U+0391` `U+03A3` | `U+03C3` `U+03B1` `U+03C3` |
| `caseFold` | `U+10400` | `U+10428` |
| `caseFold` | `cafe` `U+0301` (combining acute) | `caf` `U+00E9` |
| `caseFold` | `U+00A0` `x` `U+3000` | `x` |
| `email` | `Ada.Lovelace@Example.org ` | `ada.lovelace@example.org` |
| `personName` | `  Zo` `U+00EB` `   M` `U+00FC` `ller ` | `zoe muller` |
| `personName` | `Jos` `U+00E9` `U+0009` `Garc` `U+00ED` `a` | `jose garcia` |
| `personName` | `U+D55C` `U+AE00` (Hangul) | `U+D55C` `U+AE00` (unchanged) |
| `personName` | `O'Brien-Smith` | `o'brien-smith` |
| `personName` | `U+1E9E` `tra` `U+00DF` `e` | `U+00DF` `tra` `U+00DF` `e` |
| `phone` | ` +44 (0)20 7946-0958 ` | `+4402079460958` |
| `phone` | `020 7946 0958` | `02079460958` |
| `phone` | `00 44 20 7946 0958` | `00442079460958` |
| `phone` | `1+2+3` | `123` |
| `phone` | `U+FF11` `U+FF12` `3` (fullwidth `12`) | `3` |
| `phone` | `U+0661` `U+0662` `3` (Arabic-Indic `12`) | `3` |
| `phone` | `U+FF0B` `44 20` (fullwidth plus) | `4420` |
| `none` | `  Ada ` | `  Ada ` (unchanged) |

**Changing a rule is breaking for data, not for documents.** A document that validates
under 3.1.0 validates under 3.1.1 unchanged. But if a later version ever changes one of
these rules (full case folding, say, or a default country for `phone`), every hashed index
built with the old rule has to be rebuilt, so it would come with an explicit note and a
new version, never as a silent fix.

**Concretely:**
- `docs/design-notes.md` gains this section; v3.1.0's loose definitions stand as history,
  with a pointer here.
- `eventModelingSchemaVersion`'s `default` and both order-fulfillment examples are bumped
  to `3.1.1`. Nothing else in the schema changes.
- Verified: `npm run validate`/`validate:manifest`/`roundtrip` all pass.

## v3.2.0: `readModel.selfAccess` and `dataSubjects.erasure` — a person's own data

Raised 2026-10-06 while carrying personal-data support across to a second
runtime. Since 2.7.0 a read model could say "this role
sees every row", and nothing else. A signed-in person reading *their own* data (a
profile page showing their email; GDPR Art. 15 access, Art. 20 portability) could not
be declared, so each runtime would need its own hook to work out whose rows a caller
may see. Erasure had the same gap: the runtime's built-in `EraseSubject` command had no
way to say "the subject themselves, or a support role", which is what "delete my
account" needs.

**What `selfAccess` means.** Given `{ "subjectField": "customerId" }`, a caller who
holds the read model's `requiredRole` sees every row, exactly as in 2.7.0. Any other
signed-in caller sees only the rows whose `customerId` equals their own subject id.
Unauthenticated callers are rejected, as before. Three consequences follow:
- With `selfAccess` and no `requiredRole`, *every* caller is limited to their own rows.
  Nobody reads the whole table through the generated route.
- `selfAccess` is an extra condition on the query, so it combines with `scopes` and
  `filters` by narrowing them. It never makes a row visible that they would hide.
- A caller with no subject id (see `via` below) gets an empty result, not an error.
  An error would tell a caller something about how their identity is mapped, and an
  empty list is what "you have no orders" looks like anyway.

**Why any read model, not only ones holding PII.** Every PII field already names its
owner through `piiSubject`, so a PII-only rule could almost infer itself. But "my
orders" needs the same rule as "my profile", and a rule that only switched on when a
`pii` field happened to be present would feel arbitrary to whoever writes the
document. So `subjectField` is any top-level field of the read model. In practice it
is usually the field that the read model's PII fields name as their `piiSubject`.

**Why `via`, and why `requiredOwnership`'s vocabulary.** The obvious design takes the
caller's id as their subject id, and that is what `selfAccess` does when `via` is
absent. But a subject id need not be the login id. Erasure is final per subject: once
a subject's key is destroyed, that subject is gone for good. If the person later comes
back and the application keeps their account across that, the account now has a new
subject id, different from the login id. `via` covers this with the same lookup
`command.requiredOwnership` has used since 2.5.0: the rows of `readModelId` whose
`ownerField` equals the caller's id, and the `keyField` value of each as a subject id.
If several rows match, the caller sees rows for any of those subject ids. Reusing the
same three names, now through a shared `$def` (`ownershipVia`), means a generator
resolves both with one evaluator.

**Why erasure is a declaration, not a modelled lifecycle.** On 2026-09-22 this schema
decided that the data-subject lifecycle (the `DataSubject` aggregate, `EraseSubject`,
`SubjectErased`) belongs to the runtime, not to each document, and that stands. What
a document legitimately owns is *who may erase*, since that is a business rule that
varies by application. So `dataSubjects.erasure` declares exactly that and nothing
more:
- `self: true` lets a caller erase their own subject id, resolved as for `selfAccess`
  (by their id, or through `via`).
- `roles` lists roles that may erase any subject.
- At least one of the two is required, because an empty declaration would read as
  "nobody may erase", which no application wants to state silently. `via` is only
  accepted alongside `self: true`, since it has no other use.
- Without the declaration, nothing changes: authorizing `EraseSubject` stays the
  host's job, as it was before 3.2.0. Generators must not read a missing declaration
  as "anyone may erase".
- Erasure cannot be undone, so asking for re-authentication or confirmation before
  erasing is always the host's responsibility, never the schema's.

**CORRECTED in 3.7.1:** erasure is now a governed process in the runtimes (a request is
checked against retention duties and can be held), so this declaration authorises the
*request* that starts erasure, never `EraseSubject` itself. The `EraseSubject` wording
above describes the 3.2.0 understanding; see v3.7.1 for why it changed.

**Why a top-level `dataSubjects` object.** `EraseSubject` is not a command in any
document, so there is no command to attach a rule to, and erasure covers every read
model and event at once. A rule for the whole document belongs at the top level.
Wrapping it in `dataSubjects` rather than adding a bare `erasure` key leaves room for
other per-subject declarations later (an export format for portability, say) without
another top-level key each time. A split document carries it inline in its manifest,
next to `swimlanes`, because it is one small object, not a registry.

**Why `erasure.via` repeats `selfAccess.via` instead of one shared mapping.** A
document that needs `via` will usually give the same lookup in each place. A single
document-wide "how to find a caller's subject id" mapping was the alternative. It was
not chosen because the decision taken for this release puts `via` on each declaration,
as `requiredOwnership` does, which keeps each rule readable on its own. If repetition
becomes a real problem, a shared mapping can be added later without breaking anything.

**Concretely:**
- `readModel` gains `selfAccess` (`$def` `readModelSelfAccess`): `subjectField`
  required, `via` optional.
- The document gains a top-level `dataSubjects` (`$def` `dataSubjects`) with one
  property, `erasure` (`$def` `erasureAuthorization`).
- `command.requiredOwnership.via` now references the new `$def` `ownershipVia`. Its
  shape is unchanged.
- `manifest.schema.json` accepts `dataSubjects`, and `split.js`/`join.js` carry it.
- Additive: a 3.1.1 document validates unchanged against 3.2.0. Verified: `npm run
  validate`/`validate:manifest`/`roundtrip` pass with the updated examples. Six valid
  variants are accepted: `selfAccess` with `via`, `selfAccess` without `requiredRole`,
  erasure with `self` only, with `roles` only, with `self` plus `via`, and an empty
  `dataSubjects`. Ten invalid ones are rejected: `selfAccess` missing or with an empty
  `subjectField`, a partial `via`, an unknown `selfAccess` property, an empty
  `erasure`, `self: false` alone, empty or duplicate `roles`, `via` without
  `self: true`, and an unknown `dataSubjects` property. `requiredOwnership` behaves as
  before the `$def` move (a full `via` passes, a partial one fails).
- Not enforced here: that `subjectField` names a top-level field of the same read
  model, and that `via.readModelId` exists with `keyField` and `ownerField` among its
  fields. Those are reference checks for a generator or lint, like `piiSubject`.

## v3.3.0: `outcomes` — which events come together, and which are alternatives

Raised 2026-09-08 by a design that specifies every aggregate as a state machine whose
transition table lists, per row, the events a command emits. `stateChange.eventIds` is a flat list, so a command that emits `A and B`
in one decision looked the same as one that emits `A` or `B` depending on a guard. The
tables worked around it in prose. Nothing was broken yet, because no transition emitted
two events at once, but the next one that did would have had no honest encoding.

**The shape.** `outcomes` is a list of alternatives, each a list of events that are
emitted together:

```json
"eventIds": ["a", "b", "c"],
"outcomes": [["a", "b"], ["c"]]
```

reads "A and B together, or C alone". This covers any mix of the two, which a single
switch on the slice (`"mode": "all"` or `"oneOf"`) could not: a command that always
emits `A` and then either `B` or `C` is `[["a", "b"], ["a", "c"]]`.

**Why `eventIds` stays.** Every consumer of 3.2.0 reads `eventIds` as "the events this
slice can produce", and that stays true. `outcomes` adds structure on top rather than
replacing the list, so nothing that reads `eventIds` today has to change, and the
change is additive. The cost is that the two can disagree. Checking that `outcomes`
only uses ids from `eventIds` and covers all of them is a reference check, left to a
lint like the other ones.

**Why an empty alternative is allowed.** Such a design forbids "ignored" as a cell
value: a repeat command that changes nothing has to be stated as idempotent. `[]` is how a slice
says that one of its accepted outcomes emits no event. A rejection is not an outcome;
it stays an `error` scenario.

**Also on automations.** An automation's command has the same ambiguity in
`resultEventIds`, so `outcomes` is accepted there too, with the same meaning.

**Concretely:**
- New `$def` `eventOutcomes`: a non-empty array of arrays of ids, each inner array
  without duplicates and possibly empty.
- `stateChange` and `automation` slices accept `outcomes`; `stateView` slices do not.
- Additive: a 3.2.0 document validates unchanged against 3.3.0. Verified: `npm run
  validate`/`validate:manifest`/`roundtrip` pass with the updated examples. A mixed
  AND/OR `outcomes` and one holding only `[]` are accepted. Rejected: an empty
  `outcomes`, a duplicate id within one alternative, a flat list of ids, `outcomes` on
  a `stateView` slice, and a malformed id.

## v3.4.0: `ingresses` — a third party calling a command

Raised 2026-09-08 by systems that third parties call into: payment processors report
payments by calling in, and certificate authorities and hosting providers call back. A
`stateChange` slice required a `screenId`, and screens belong to people in actor lanes.
A command called by another system had no slice it could belong to, so a `Checkout`
aggregate's `RecordPaymentSucceeded`, `RecordPaymentFailed` and `RecordRefund`, for
example, could only be hand-written around the generated code.

**The shape.** An ingress is the machine counterpart of a screen: the point where a
command enters the system. A `stateChange` slice names exactly one of `screenId` or
`ingressId`. One ingress can feed several slices: a processor usually posts every kind
of notification to one URL, and each kind becomes a different command.

**Why a direct entry point, not an external event plus an automation.** The 2.0 notes
on `translation` treat an external system's output as an event in its own swimlane,
turned into a command by an automation (a Bridge). Applied here, each webhook call
would be stored as a foreign event and then translated. That was considered and
rejected:
- It stores the sender's raw payload in our log. Payment and carrier payloads carry
  personal data that would then need its own `piiSubject` handling, for data the
  system never decided to keep.
- It lets anyone who can reach the URL write to the event store. With the direct shape,
  a call becomes an event only after its signature is verified *and* a decider accepts
  the command, so a flood of forged or junk calls cannot grow the log.
- State machines like `Checkout` already model the calls as commands that can be
  rejected, with no intermediate event.

**Why `verification` is required.** It is structural: an unverified call must be
rejected, not processed optimistically. Making it optional
would make the unsafe shape the shortest one to write. The document names a scheme and
nothing more. Schemes differ in detail between senders (header names, timestamps, how
the body is signed), so the name is an open string the host maps to a verifier. The
secret is configuration, and the ingress shape rejects unknown properties, so a secret
pasted into a document fails validation.

**Why `deliveryIdField` is required.** Senders redeliver on any non-2xx response and on
timeout, so the same call arriving twice is normal. The runtime keeps the delivery ids
it has seen and answers a repeat from the first result without dispatching again. This
is deduplication of *calls*, separate from any idempotency a decider states for its
own commands (a checkout's "`processorEventId` already seen" rule, say), and the two
coexist.

**What stays the host's.**
- Choosing which command a payload becomes, and mapping its fields onto that command,
  is adapter code, just as a screen's rendering is UI code.
- What the sender is told when a decider rejects the command. A rejection is a
  completed delivery, and answering it with an error usually makes the sender retry
  for days.
- Authorization. The signature authenticates the sender, not a user. A command fed by
  an ingress should not become callable by any signed-in user just because it has no
  `requiredRole`; generators decide how to keep the two routes apart.

**Concretely:**
- New top-level `ingresses` (`$def` `ingressRegistry`, entries `$def` `ingress`):
  `name`, `verification.scheme` and `deliveryIdField` required, `description` and
  `swimlaneId` optional, nothing else accepted.
- `stateChange` slices accept `ingressId`, and require exactly one of `screenId` and
  `ingressId` (previously `screenId` was required).
- Hotspot element targets accept `ingress`. `manifest.schema.json` and `split.js` treat
  `ingresses` as a registry file.
- Additive: a 3.3.0 document validates unchanged against 3.4.0, since every 3.3.0
  `stateChange` slice has a `screenId`. Verified: `npm run validate`/`validate:manifest`/
  `roundtrip` pass with the updated examples. An ingress without `swimlaneId` and a
  hotspot on an ingress are accepted. Rejected: a slice with both or neither entry point,
  a missing `verification`, an empty scheme, a secret in `verification`, a missing
  `deliveryIdField`, an unknown ingress property, and `ingressId` on an automation or
  `stateView` slice.

## v3.5.0: timers and schedules — automations started by time

Raised 2026-09-08 by everyday time-driven needs. A checkout that is never paid has to
expire; a drip sequence sends one email some days after
another; a certificate has to be renewed before it runs out; a reconcile loop runs every
few minutes. The schema had no way to say any of this, so each one had to be an outside
scheduler sending ordinary commands, and the model said nothing about it.

**Time starts an automation; it never produces an event.** A timer going off is not a
fact about the domain, and a decider may still have a reason to refuse. So both forms
end the way every automation does, with a command. A checkout's decider keeps its
"before expiry → `ERR_NOT_EXPIRED`" refusal: timers are delivered at least once and can be
late, and the decider is what makes that safe.

**Timers are started and cancelled by events, never by commands.** A decider only
returns events, so this is the only way to keep it pure. A command that wants a
reminder emits an event, and the event starts the timer. It also means the timer is
part of the record: whatever started or cancelled it is in the log.

**One timer concept, attached to the stream or to a field.** The review raised two
cases that both seemed valid: a timer per stream ("abandon this checkout 30 minutes
after it started"), and a timer that more than one source can set and cancel ("remind
this customer three days after their last activity", whichever stream that activity
was on). They differ only in what the timer belongs to, so they are one shape with one
option. By default, the timer belongs to the trigger's stream. `key` names a field
instead, and then any trigger or cancelling event carrying the same value of that field
affects the same timer. A new trigger for a key restarts its timer rather than adding a
second one.

**`after` or `at`.** `after` is a duration counted from the trigger event. `at` names a
field of the trigger event holding the moment itself, for deadlines the domain already
knows (a checkout created with an `expiresAt`). If that moment has already passed, the
timer goes off at once.

**Schedules are timers with no event.** A `schedule` replaces `triggerEventIds` with a
cron expression. With a `readModelId`, each tick sends the command once per row of that
read model: the to-do list pattern, which is how a reconcile loop finds its work.
Without one, each tick sends the command once. What happens to ticks missed while the
system was down is left to the host, because it is an operational choice.

**Durations and cron expressions can be settings.** The review asked that operational
values not be fixed in the model too early. Some values are business rules (a checkout
expires after 30 minutes); others need tuning once the system runs (how often to
reconcile). The schema can't tell them apart, so the author chooses: write a literal, or
write `{ "setting": "checkoutExpiry", "default": "PT30M" }`. A setting names a value the
host can override without the document changing. The default is required, so a document
runs as written and a reader can see the intended value.

**Why no months or years.** "One month after 31 January" needs calendar rules and a time
zone, and different runtimes answer it differently. Weeks, days, hours, minutes and
whole seconds have one meaning everywhere (a day is exactly 24 hours). Months can be
added later without breaking anything if a real document needs them.

**Scenarios.** A timer's example needs time to pass, so `given` can contain
`{ "elapsed": "P5D" }` between events. It is allowed in any scenario, not only on
timer slices, because a decider that guards on time (`ERR_NOT_EXPIRED`) needs the same
thing for its own examples. `elapsed` takes a literal only: a scenario is one concrete
example, so it uses the setting's default.

**Concretely:**
- New `$defs`: `duration`, `settingName`, `durationValue`, `cronExpression`,
  `cronValue`, `automationDelay`, `automationSchedule`, `elapsedRef`.
- Automation slices accept `delay` and `schedule`, need exactly one of
  `triggerEventIds` and `schedule`, and accept `delay` only with `triggerEventIds`.
- `scenarioBase.given` items are an event reference or an `elapsed` entry.
- Additive: a 3.4.0 document validates unchanged against 3.5.0, since every 3.4.0
  automation slice has `triggerEventIds`. Verified: `npm run validate`/
  `validate:manifest`/`roundtrip` pass with the updated examples. Seven valid variants
  are accepted (a literal `after`; `at` with `key`; `P1DT1H30M45S`; weeks; a literal
  cron with a time zone; a schedule without a read model; `elapsed` in a `stateChange`
  slice's scenario). Eighteen invalid ones are rejected, among them `P`, `PT`, months,
  years and fractional seconds; both or neither of `after`/`at`; a setting without a
  default or with a bad name; both or neither of `triggerEventIds`/`schedule`; `delay`
  on a schedule or on a `stateChange` slice; a four-field cron; an unknown schedule
  property; and a malformed `elapsed`.

## v3.6.0: `effect` — an automation that calls the outside world

Raised 2026-09-08 by a system that runs tenants' workloads, whose deploy pipeline is
mostly calls to other systems: start a container, request a certificate, call a hosting provider. Each
takes seconds to minutes and can succeed, fail or never answer. The schema had no way to
say an automation calls out at all, so every such call was invisible in the document.

**Effects are side effects; the log only holds facts about them.** Calling Docker or a
mail provider is not a fact. It is slow, it can fail, and it may never answer. What the
system records are facts on either side of it: what was decided, and what the outside
world said. A deploy shows the shape:
1. `DeployRelease` (command) → `DeployRequested` (event). A pure decider made this
   decision.
2. The shell, outside the functional core, sees `DeployRequested` and calls Docker.
   This is the side effect.
3. When Docker answers, the shell sends a **command**, `RecordContainerStarted`.
4. The `Release` decider accepts it (→ `ContainerStarted`), or rejects it, for example
   because the release was cancelled in the meantime.

The outside world's answer enters as input, exactly as a person's click does, and never
goes into the log as an event directly. Deciders never perform effects. This is how
`extcaller` already works in both runtimes ("never appends a raw event"), and the
document now says when it happens.

**Why it extends `automation` instead of being a new slice pattern.** The flow is the
automation pattern (event → command) with a call in the middle: the command is sent
once the outside world has answered, and which command depends on how it went. A
separate pattern would repeat every automation property (triggers, timers, schedules, a
to-do read model) and suggest that the shape is different when it is not.

**What the document says, and what it leaves to the runtime.** The review was clear
that much of this is operational: values that need tuning once the system runs, and that
would be decided too early if fixed in the model. So the document states only what the
domain depends on:
- that the automation calls an external system (`swimlaneId`);
- which command reports success (the slice's own `commandId`);
- which command reports that the runtime gave up (`gaveUp`).

Timeouts, the number of attempts, backoff between them, and the bookkeeping of each
attempt are the runtime's, configured by the host. The 2026-09-08 proposal modelled that
lifecycle in the document (an `ExternalEffect` state machine: requested, started,
succeeded, failed, timed out). That lifecycle now describes what a runtime does
internally, not something each document repeats. Any lifecycle records a runtime keeps
are its own, as the `DataSubject` stream is for erasure.

**Why failing and timing out are one outcome.** The domain almost always reacts the same
way to "it didn't happen", whether the provider said no or never answered: compensate,
or tell someone. `gaveUp` is that single outcome, and the reason travels in the
command's data. A domain that does need to tell them apart can branch on that data in
its decider.

**What a runtime has to get right.** These follow from the shape, and are stated for
implementers rather than enforced:
- The call can happen more than once, for example when the runtime crashes after
  calling but before recording. Where a provider accepts an idempotency key, the
  runtime should send one derived from the triggering event.
- Reports can arrive late, after the domain has moved on. The decider's guards are what
  make that safe, as with timers.
- Turning the provider's answer into the command's fields is adapter code, as for
  ingresses.

**Concretely:**
- New `$def` `automationEffect`: `swimlaneId` and `gaveUp` required, `description`
  optional; `gaveUp` has `commandId` and `resultEventIds` required and `outcomes`
  optional. Nothing else is accepted, so a timeout or retry policy written into a
  document fails validation.
- Automation slices accept `effect`, together with any trigger: events, a `delay` or a
  `schedule`.
- Additive: a 3.5.0 document validates unchanged against 3.6.0. Verified: `npm run
  validate`/`validate:manifest`/`roundtrip` pass with the updated examples. Accepted: an
  effect without a description, `gaveUp` with `outcomes`, an effect on a scheduled
  automation and one with a `delay`. Rejected: a missing `gaveUp` or `swimlaneId`,
  `gaveUp` without or with empty `resultEventIds`, a `timeout` or `retry` in the
  document, and `effect` on a `stateChange` slice.

## v3.7.0: `partitioning` — every stream and row belongs to a partition by default

Raised 2026-09-08 by multi-tenant systems that need tenancy in the data model from day
one, because adding a tenant key to an event store after events exist means migrating
them. The schema had authorization
(`requiredRole`, `requiredOwnership`, `scope`, `scopes`, `selfAccess`), but every one of
those is opt-in per element and unscoped by default. With tenancy built from them,
forgetting one declaration silently lets a tenant read another tenant's data.

**Partitioning is ambient; opting out is explicit.** When a document declares
`partitioning`, every stream and every read-model row belongs to one partition. An
element that genuinely spans partitions says so with `partitioned: false`. The default
is the safe one, and the unsafe choice has to be written down where a reviewer can see
it.

**Why "partitioning" and not "tenancy".** The review's call: tenancy is one use of it.
The same declaration fits shops on a marketplace, organisations, or workspaces. The key
name (`tenantId`, `shopId`) is what tells a reader which kind it is.

**Why the key lives in metadata, not in `fields`.** The alternative was a declared
field on every event, command and read model, with a lint to catch any element that
lacked it. That brings back the problem this release removes: an element that forgets
the field is unscoped until something notices. In metadata, the key is attached by the
runtime to everything in a partitioned document, so there is nothing to forget.
`key` only names it, for the generators and the host (a column name, a claim name). A
field with the same name as the key would be confusing, and a lint should reject it.

**Which partition a command runs in.** It inherits the partition of whatever sent it:
- a caller: the host resolves the caller's partition, as it already resolves their
  actor id;
- an ingress: the host's adapter resolves it, for example from the URL the sender was
  given or from the payload;
- an automation: the event that triggered it, or the event that started its timer
  (timers belong to a partition too);
- a schedule with a to-do read model: the row being worked on;
- an effect: the trigger, so its success and gave-up reports go back to the same
  partition.

Events take the partition of the command that produced them. The one gap is a
partitioned command started from something that has no partition, such as a global
event. There, `partitionFrom` names the trigger event's field that holds the partition.
A schedule with no read model has neither a trigger nor a row, so it can only send
global commands; a lint should flag anything else.

**Reads.** A partitioned read model only ever returns rows from the caller's partition.
`crossPartitionRoles` lists roles that may read every partition, such as an operator
treated as tenant zero with an estate-wide view. This check comes
first. `requiredRole`, `selfAccess`, `scopes` and `filters` then apply as before, so a
cross-partition role still needs the read model's `requiredRole`.
A read model with `partitioned: false` built from partitioned events merges every
partition into one view. That is sometimes the point (an operator's estate dashboard),
and because it needs `partitioned: false`, it is always deliberate.

**Not the schema's.** How partitions are stored (a key column in shared tables, a schema
per tenant, a database per tenant) is the runtime's and host's choice, and can differ
between deployments of the same document. The document states only who belongs to
which partition.

**Concretely:**
- New top-level `partitioning` (`$def` `partitioning`): `key` required (a letter, then
  letters, digits or `_`), `description` and `crossPartitionRoles` optional.
- `event`, `command` and `readModel` accept `partitioned` (boolean, default `true`).
- Automation slices accept `partitionFrom`.
- `manifest.schema.json`, `split.js` and `join.js` carry `partitioning` inline.
- Additive: a 3.6.0 document validates unchanged against 3.7.0, and without
  `partitioning` it means the same. Verified: `npm run validate`/`validate:manifest`/
  `roundtrip` pass with the updated examples. Accepted: `partitioned: false` on an
  event, a command and a read model; `partitionFrom` on an automation; `partitioning`
  with only a `key`; a document without `partitioning`. Rejected: a missing `key`, a
  hyphenated `key`, an empty `crossPartitionRoles`, an unknown `partitioning`
  property (such as a storage choice), `partitioned: "global"`, `partitioned` on a
  screen, and `partitionFrom` on a `stateChange` slice.

## v3.7.1: erasure is requested, and data subjects stay within a partition

Two clarifications. **No schema shape change.**

**`dataSubjects.erasure` authorises the request, not the erasure.** 3.2.0 described the
declaration as saying who may call the runtime's built-in `EraseSubject`. Since then the
runtimes have made erasure a governed process, because a request to erase can collide
with a legal duty to keep the data (tax, accounting and employment records, for example),
and GDPR Article 17 itself exempts data kept to meet a legal obligation. In dotnetcqrs
the lifecycle is: `RequestErasure` → a retention check → `ErasureHeld` (with a reason
and a review date) or `ErasureApproved` → `SubjectErased`, which destroys the key. A
legal hold blocks the last step whatever else happens. Holds and approvals are ordinary
events, so the reasons are on the record too.

Under that process, `EraseSubject` is the administrator override that skips the retention
check. If `self: true` authorised it, a person could destroy their own key the moment
they asked, which is exactly what governing erasure prevents. So:
- `self` and `roles` authorise **the request that starts erasure** (`RequestErasure`
  where the runtime governs erasure).
- Holding, approving, placing or releasing a legal hold, and direct erasure stay host
  policy, normally administrators only. A document never declares them, and a generator
  must not read `dataSubjects.erasure` as authority for any of them.
- Without the declaration, no one may request erasure through the generated routes; the
  host decides, as before. A runtime that fails closed (refuses every data-subject
  command until a policy is wired) is the intended default.
- A system with nothing to retain loses nothing: its retention policy approves every
  request at once, so "delete my account" behaves the same.

**A data subject belongs to one partition.** 3.7.0 left open what happens to a person
who appears in two partitions, such as one person working for two tenants. The answer is
that they are two data subjects. Each has its own key and its own erasure process,
governed by that partition's own retention duties, which can differ. The same applies
across systems:
- A shared key would let one erasure destroy data that another tenant, possibly a
  different data controller, is obliged or entitled to keep.
- Systems that share personal data pass an erasure on by sending the other system a
  request. Its own retention check rules on it, so it may hold the request. This is
  also how a controller meets Article 19's duty to tell recipients about an erasure.
- No system shares keys with another or erases another's data directly.
- If a system links one person across partitions (one login used in two tenants), that
  link is personal data in its own right and needs its own subject and erasure handling
  wherever it is stored.

Which data must be kept, for how long, and who the data controller is are business and
legal questions. This schema fixes only the shape of the machinery, not those answers.

**Concretely:** no `$def` changes. The `eventModelingSchemaVersion` default and both
order-fulfillment examples are bumped to `3.7.1`, and the v3.2.0 notes and changelog
entry carry a correction pointing here. Verified: `npm run validate`/
`validate:manifest`/`roundtrip` pass unchanged.

## v3.8.0: read access for callers without `requiredRole`

Raised 2026-10-09. A common read rule for callers without the role is "your own rows,
and the rows of teams you lead" (in a support desk, say). The schema could
say neither half fully. `selfAccess` (3.2.0) said "your own rows", but only narrowed: a
caller without `requiredRole` saw their own rows and nothing more. The "teams you lead"
half was a plain scope (2.x), and a plain scope is a filter whose value the request
supplies. So the rule lived in hand-written route code that bound the param to the
caller only when the request carried it. A caller without the role who left the param
out read every row, other people's personal details included. Declaring the rule in the document puts it where a
generator emits it every time, instead of where a hand patch can be skipped.

**`grantsAccess` on a scope.** A scope whose param means "me" (`ledBy`,
`managedBy`) has two jobs, and 2.x gave it only one:
- **Binding.** The value is always the caller's subject id, never the request's. A
  request can still send the param, and it still narrows, but only to the caller's own
  slice.
- **Granting.** For a caller without `requiredRole`, the rows the scope admits for
  them are visible, *added to* their `selfAccess` rows. This is the one place in the
  schema where a declaration widens what a caller sees, so it is opt-in per scope and
  named for what it does. A plain scope keeps its 2.x meaning: an ordinary filter whose
  value comes from the request.

Binding and granting come together because a granting scope whose value the request
supplied would let any caller name someone else's id and read their teams' rows. That is
exactly the hole this release closes.

**`param` on `selfAccess`.** A role holder sees every row. That is right for a
supervisor's tenant-wide view and wrong for the same supervisor's "my tickets" page,
which needs their own rows only. `param` is the request's way to ask for that. Like a granting
scope, its value is ignored; the caller is always themselves. Without `param`, an
application has to filter by the subject field with a plain param, which means the
client sends its own id. That is the pattern that failed.

**`caller` in a stateView scenario.** Access depends on who is asking, and until now a
scenario could not say who that was, so no scenario could show that an agent sees only
their own rows. `caller.subjectId` is the subject id the runtime would resolve, and
`caller.role` is the role it would check against `requiredRole`. Leaving `caller` out
reads as a role holder, which is what every existing scenario meant.

**The rule, in one place.**
1. Unauthenticated callers are refused, as before.
2. A caller holding `requiredRole` sees every row. Plain params, filters, `selfAccess.param`
   and granting scopes (bound to them) narrow.
3. Any other caller, if the read model declares `selfAccess` or a granting scope, sees
   the union of:
   - rows whose `subjectField` is their subject id;
   - for each granting scope, rows whose `filterLocalField` is among the `selectField`
     values of `via.readModelId` rows matching them.

   Params narrow within that union.
4. Otherwise they are refused (403), as in 2.7.0.

Without `requiredRole`, nobody holds the role. A read model with `selfAccess` or a
granting scope then gives every caller rule 3. A read model with none of the three
declarations keeps its old meaning, where every signed-in caller sees every row.

A caller whose subject id cannot be resolved gets an empty result under rule 3, for the
reason 3.2.0 gives. That is different from a runtime that has no way to resolve subject
ids at all (a host that never wired it). There the rule cannot be applied, and the
runtime must refuse, not serve rows unscoped.

**Why not reuse `requiredOwnership` or invent "scope roles".** `requiredOwnership` is a
command-side check on one aggregate instance. Here the question is which rows of a list
are visible. A per-scope role list ("a team lead may see these") would need a
team-lead role, and here team lead is an assignment, not a role. Who leads a team is
data, so the grant is a join on data, which is what a scope already is.

## v3.9.0: `removedByEventIds` — an event that takes a row away

Raised 2026-10-09. For example, unassigning an agent from a team should take their row
out of a team-members read model. Nothing in the document could say so. `endsStream` (2.2.0) looks like it might, but it marks the end of
a stream for the write side's `Exists`; it says nothing about read models, and a read
model built from events across streams cannot read it as a delete anyway. So the
runtime's projection re-merged the unassignment's fields into the row and kept it. The
person stayed "assigned" for every rule that joins through that read model. Since 3.8.0
that includes access (a `grantsAccess` scope), so a stale row is a stale grant. Other
read models can have their delete hand-written, and one is easily missed.

**What it means.** Each event in `removedByEventIds` deletes the row it targets. The
target is found the way the read model's seed events find theirs: the row keyed by the
event's own stream id. That covers the cases seen so far, an assignment, an override or
an attachment record whose own stream ends with the removal. A later seed event for the
same stream creates the row afresh, with none of the old values.

**Why a list on the read model, not a flag on the event.** One event can mean "gone" to
one read model and "changed" to another. An unassignment removes the team-members row
but only decrements a count on the teams read model. So the read model says which
events remove its rows, just as `builtFromEventIds` says which events build them.

**Not covered.** A delete keyed by a payload field rather than the stream id, such as
removing every row for a team when the team is disbanded, has no use case yet. It
would follow `count`'s `rowKeyField` if it ever does.

## v3.10.0: `refuseWhen` — a command's refusals, declared

**Problem.** A command's business rules were invisible to the model. "A locked booking
can't be changed", "a booking held by one event plan can't be held by another": each was
a hand-written guard in the decider. Generators couldn't produce them, and a scenario
harness that runs the generated decider reported every such scenario as a failure, and
these were a large share of the known failures.

**Shape.** `command.refuseWhen` is an ordered list of rules. Each rule has a `message`
and `all`, a list of conditions; it refuses when every condition holds. A condition reads
one field, either from the aggregate's own state (`state`) or from the command
(`command`), and applies one operator: `is` (`set`/`notSet`), `equals`/`notEquals`
(against a literal or another field) or `contains` (a list holds a literal or another
field's value: "this order already has a number" is the account's list of numbered
orders containing the command's order id).

**Why only these.** The rules a decider can legitimately decide are about its own stream
and the command in front of it. The operators cover the guards seen so far: a field set
or not (locked, held), a field matching another (held by *this* event plan), a value
in a list (a booking type). Anything that needs another aggregate's state is out of
reach by design: it belongs in a process manager or a stream that owns it, never in a
read model on the write path. Arithmetic (next number in a sequence) stays in hand-written
decide code.

**State fields.** `state` names a field of the aggregate's state as generators already
build it: the union of its events' fields, each taking the value of the latest event
that carries it. So a rule can only see what the aggregate's own events record. To
clear a field (release a hold), an event must carry it.

**Order and messages.** Rules run after the create and exists checks, in order, and the
first that holds wins. Its message is the refusal; an `error` scenario names it, and a
harness should compare the two (an audit found scenarios passing on an unrelated
refusal).

**Generators** refuse a rule they can't apply, as with every other declaration, and
check that each named field exists: a `state` field among the aggregate's events, a
`command` field among the command's.

**Who and when, in a scenario.** A command scenario's `when` may name an `actor` and an `at`
time. Generated stand-in deciders ignore them, but a harness that runs a host's own
deciders needs them: those deciders stamp the actor and the clock onto events, and a
scenario that checks values (the amounts on an order, who approved it) must be able to say
what they were. Raised alongside `refuseWhen`, by worked examples that run against the real
arithmetic.

## v3.11.0: numeric comparisons in `refuseWhen`

**Problem.** Some rules about a command are ranges: a conversion rate must be more than 0;
a VAT percentage runs from 0 to 100; a duration can't be negative. 3.10.0 had only `is`,
`equals`, `notEquals` and `contains`. So these stayed hand-written, and a harness running
the generated decider reported them as failures. Its own example worked around it with
`equals: 0`, which refused a duration of 0 but let -2 through.

**Shape.** Four operators, each taking a number or `{ "state" | "command": field }`:
`lessThan`, `atMost`, `greaterThan` and `atLeast`. They are named for what they test, so a
rule reads as the refusal it is: "duration `atMost` 0" refuses zero and negative durations.

**Unset values.** A comparison with a missing or null value never holds, on either side.
Whether a value may be missing is a separate rule (`is: notSet`, with its own message).
Otherwise "no rate" and "a rate of 0" would share one message.

**Types.** The field compared should be numeric (`decimal`, `integer`), and so should a
field operand. Generators check this, as they check that each named field exists.

## v3.12.0: conditional outcomes

**Problem.** 3.3.0's `outcomes` lists the alternatives a command can emit, but not which one applies. A decider is
`decide(command, state) -> events`, and the choice between alternatives is part of it; with the choice missing, a
generator can't write the decider and a harness running a generated one can't check it. Generators refused
`outcomes` as a result. For example, a refund over a threshold is requested and flagged in the same decision,
so neither exists without the other.

**Replay is not affected.** Replay folds the stored events through `evolve`; it never runs `decide` again. Both
events are recorded, so the state after replay is the same every time. What the decision needs is to be
deterministic: the same command and state give the same events. Hence the ordering rule: alternatives are tried
in order, the first whose `when` holds wins, and the last has no `when`, so there is always exactly one answer.

**Declared conditions reuse `refuseWhen`'s.** A `when` is a list of `{ "all": [...] }` groups, any of which may
hold: the same comparisons, over the aggregate's own state and the command's fields, with no arithmetic. A refusal
and an outcome are both branches of `decide`; one ends in an error, the other picks the events. No new expression
language.

**`"hand"`: where the model stops.** The schema describes data and its flow; calculation is written by hand. Some
conditions are properties of a calculation: "over the threshold" is "the amount, converted to the home currency,
is more than the limit", and converting is the amount times a rate that has to be looked up. Written as declared
conditions, it would copy the calculation into the model, and the two could drift. `when: "hand"` says the choice exists and that code makes it. A generator emits a hook
the code must fill (an error if it doesn't, not a comment), and a harness running the generated decider reports
scenarios that depend on that choice separately: it can check that the events are one of the declared alternatives
and that their fields match, but not that the choice was right. The real decider is checked by the host.

**`set`.** An alternative can fix values on its events: the flag's `reason` is "over-threshold" because of which
alternative applied, not because of anything on the command. Values only, no expressions.

**Compatibility.** An alternative is either 3.3.0's list of ids or the new object, so a 3.11.0 document validates
unchanged. A list-form alternative still means "condition unknown".

**Concretely:**
- New `$def`s `eventOutcome` (`eventIds`, `description`, `when`, `set`) and `outcomeCondition` (`all`).
  `eventOutcomes` items are `oneOf` the list form and `eventOutcome`.
- Verified: every example validates, including the new `examples/conditional-outcomes.json`. Rejected: a `when`
  that is neither `"hand"` nor a non-empty list; a group without `all`, or with an empty one; an unknown operator in
  a condition; a `set` that isn't an object of objects, or whose value is a list; an unknown property; an
  alternative without `eventIds`.

## v3.13.0: repeated events in an outcome

**Problem.** Consider closing a grant round: one decision records the closing and awards each recipient with an
approved application. The awards must be appended with the closing, atomically, or a round could be closed without
its awards. Each recipient's award is PII, encrypted under that recipient's key, and a PII field has one subject, so
the awards can't be one list on one event: each is its own event. 3.12.0's alternatives list each event once, so
"the closing, then an award per recipient" had no shape.

**`repeated`.** An alternative lists the events that occur zero or more times, one per item, each in its place in
`eventIds`' order. Zero, so a closing that awards nobody anything is the same alternative, not a second one with a
condition. How many there are and what each carries is worked out from state (here, every approved application's
amount, per recipient), which is calculation, so it is hand-written: a generator emits a hook that
returns the items. A harness running a generated decider reports such scenarios as chosen by hand, and accepts the
expected events when they fit the alternative, with each repeated event appearing any number of times in place.

**Why not a list field with a subject per item.** It would need a subject per list item in the encryption layer,
the mapping and erasure, and erasing one person would rewrite an event that holds everyone's award. One event per
person keeps one subject per value, which every layer already handles.

**Replay is not affected,** for the reason 3.12.0 gives: the events are recorded, and replay folds them.

**Compatibility.** Optional, on the object form only; a 3.12.0 document validates unchanged. That each repeated
event is one of `eventIds` is not structural, so generators check it (as they check `set`'s event ids).

**Concretely:**
- `eventOutcome` gains `repeated` (unique ids, at least one).
- Verified: every example validates, including the new `examples/repeated-outcomes.json`. Rejected: `repeated`
  that is empty, not a list, holds a duplicate or a non-id, or appears on the list form.

## v3.14.0: rows keyed by a field of the event

**Problem.** A read model's row has always been a stream: the events of one stream merge into one row. That
breaks where one stream holds many rows' events. For example, a grant round is one stream, so that its closing sees every
approved application and never awards the same one twice, and the closing records an award per recipient (3.13.0's
repeated events). Shown per recipient, those are many rows, all from one stream.

**`rowKeyField`.** A read model names the field of its events that names the row, in place of the stream. Every
event in `builtFromEventIds` and `removedByEventIds` must carry it, so the row an event updates (or removes) is
always known. `count`/`sum` derivations already key their target row by a field of the event (their own
`rowKeyField`, for events on other streams); this is the same idea for the row's own events.

**Why not one stream per row.** Here the invariant decides: the stream is the unit of consistency. Splitting the
round into a stream per award would lose the check that the closing covers every approved application and that
nothing is awarded twice, which needs one stream's state. The read side should follow the data, not dictate the streams.

**Compatibility.** Optional; a 3.13.0 document validates unchanged and means what it meant. That the events carry
the field is not structural, so generators check it.

**Concretely:**
- `readModel` gains `rowKeyField` (a non-empty string).
- Verified: every example validates, including `examples/repeated-outcomes.json`'s new `awards` read model.
  Rejected: an empty or non-string `rowKeyField`.

## v3.15.0: ownership decided by the aggregate

**Problem.** `requiredOwnership` (2.5.0) names a read model to look the owner up in, so ownership is checked
before the command, from a projection. That lags, and both sides of it show up in practice. For example, the
first change after making a request was refused because the request's row wasn't projected yet, and after a withdrawal was projected
the owner got "not yours" instead of "withdrawn". A rule that must hold belongs in the stream that owns it, and the
request's own stream knows whose it is.

**`stateField`.** The field of the aggregate's own state that names the owner. The aggregate's decision compares it
with the command's actor and refuses anyone else. The refusal is marked forbidden, so a host can answer it as
such (403) rather than as an invalid command; `message` is its text.

**Why `bypassRoles` stays with `via`.** A decision sees the command and its own stream: the actor, not their role.
A role that may act on anyone's behalf is a role check before the command, which `via` (or `requiredRole`) already
covers.

**Which actor.** The command's actor, as the host resolves it. A host that lets one person act as another
(impersonation) passes the effective actor, so the person acted for owns what they own.

**Compatibility.** `via` documents validate unchanged and mean what they meant. `via` and `stateField` are
alternatives (exactly one); `message` goes with `stateField`.

**Concretely:**
- `commandOwnership` gains `stateField` and `message`; `via` is no longer required, but one of the two is.
- Verified: every example validates, including the new `examples/state-ownership.json`. Rejected: both `via` and
  `stateField`; `stateField` with `bypassRoles`; `message` with `via`; neither; an empty `stateField`.

## v3.16.0: rows per list item

**Problem.** A read model's row is a stream (or, since 3.14.0, a field its events carry). Consider a delivery run shown
to each depot's supervisor as that depot's load: the depot's parcels, their total weight, and the delivery's status
and run number. The delivery is one stream whose events carry its parcels, each naming its depot; the rows are
groups of those parcels. No declaration said that, so the read model was a hand-written projection and its
view scenarios couldn't be checked against generated code.

**`rowsPerListItem`.** `listField` is a list the read model's events carry; each carrying event replaces the
stream's list (the events carry the whole list, as a snapshot). `groupBy` is the item subfield naming an item's
group. A row is keyed `<stream>|<group>`; its `groupBy` field is the group's value, its `listField` the group's items,
and every other plain field is copied from the stream's events, as a one-row-per-stream read model's would be. The
rows are rebuilt from the stream's facts after each event, so replay is deterministic.

**Why an item without the subfield is in no row.** An item that belongs to no group (the van's roll cages) must
not fall into one. Falling back to a stream-level value was considered and refused: the stream-level field can be set
by any event (an event about one parcel names that parcel's depot), so the fallback would pick an arbitrary group.

**`sumOfItems`.** The sum of a subfield over the row's items, absent unless every item carries it. Declared and
weighed weights are never added together: a planned delivery's parcels carry no weighed weight, so a planned
delivery's load has no total weight, without the read model naming a status.

**`byEvent`.** A literal per event (`values`, event id to value), such as `planned` / `dispatched`. No
event needs to carry a status for the read model to show one; `toggle` is the 0/1 case.

**Compatibility.** Additive. Without `rowsPerListItem` a row is a stream, as before.

**Concretely:**
- `readModel.rowsPerListItem` (`listField`, `groupBy`, both required, nothing else); `fieldDerivationKind` gains
  `byEvent` (`values`: event id to string, number or boolean, at least one) and `sumOfItems` (`subfield`).
- Verified: every example validates, including the new `examples/rows-per-list-item.json`, which fails against
  3.15.0. Rejected: `rowsPerListItem` without `groupBy` or with another key; `byEvent` without `values`, with `{}`,
  or with an object value; `sumOfItems` without `subfield`.
- What a generator checks beyond the shape (the list and its subfield exist; `sumOfItems` only with
  `rowsPerListItem`; not with `rowKeyField`) is the generator's.

## v3.17.0: a read model built by hand

**Problem.** Some read models are joins across streams that no declaration expresses. For example, late orders
(an order, the day it is for, and whether that day's dispatch has already closed) are recomputed whenever either of
those changes. Their projection is hand-written. Their view scenarios still say what the
read model must show, but a check that runs generated projections can only fail them, so they sat as known failures
in both checks, proving nothing and hiding any new failure among them.

**`projection: "hand"`.** Says who builds the rows. A generator keeps generating the query route (access rules, the
table's columns), so a host merges only its projection. A check that runs only generated code reports the read
model's view scenarios as needing a host (HAND, as 3.12.0's `when: "hand"` outcomes are); a host check runs the host's
own projection, so the scenarios prove the real code.

**Why not drop the scenarios.** They are the read model's specification; with a host check they are tests of the
hand code like any other.

**Compatibility.** Additive; absent means `"generated"`, as before.

**Concretely:** `readModel.projection`, enum `generated` / `hand`, default `generated`. Verified: every example
validates, including the new `examples/hand-projection.json`, which fails against 3.16.0; any other value is refused.


## Clarification (no version change): a command's authorization declarations combine

A command may declare more than one of `requiredRole`, `fieldGatedRole`, `requiredOwnership` and `scope`. Each says
who may run it, so **every one declared must hold**: a role and ownership means a holder of the role who owns the
target; a role and a scope, a holder of the role within the scope (or with a bypass role). A `fieldGatedRole` whose
condition doesn't apply adds nothing. Any other reading would let one declaration grant what another refuses.

Found 2026-10-13: dotnetcqrs's generated evaluator returned as soon as it found `requiredRole`, so the others on
the same command were never checked (found by an audit; fixed in dotnetcqrs `6649745`). No schema
change: documents mean what they meant; this note says it.

## v4.0.0: `memberOfVia.actorField` — the document says which field holds the member

A command `scope` resolves a value from the target's read-model row (`resolveVia`) and then checks that the actor is
a member of a set: the rows of a second read model whose `matchField` equals that value (`memberOfVia`). Until 4.0.0
the document named the matched field but not the field holding each member's id, so the check could not be written
from the document alone: a generator had to assume a column, and an assumed column is a convention no reader of the
document can see, one that fits whichever system it was first written for and no other.

`actorField` names it. It is required, not defaulted, for the same reason `endsStream` is explicit rather than
inferred: a scope without it is incomplete, and a default would be exactly the hidden convention this removes. That
makes the change breaking, hence 4.0.0. A 3.x document with a `scope` adds the one field; no other document changes.

`ownershipVia` already names its compared field (`ownerField`); `actorField` is the membership counterpart. It is not
called `ownerField` because a member of a set is not its owner.

### `scope.message` — a scope refusal says why

An error scenario names the message it expects, and a check passes it only on that refusal: any refusal used to
pass, so a rule the model declared and the code lacked looked like it worked whenever some other rule refused
first. A scope refusal had no message of its own, so a scenario about one (`state-ownership.json`'s
`volunteer-at-another-branch-is-refused`) could only fail, refused for another reason or accepted by a check that
ran the decider alone. `message` gives the refusal the domain's wording. Checking a scenario runs the command's
authorization, over read models built from the scenario's given events, before its decider, as a gateway does; the
scope refuses with `message`, and a gateway answers the forbidden request with it too. It is optional: without
it a generator uses its own wording, and a scenario about that refusal cannot be checked by message. It is
additive, so it joins 4.0.0, which was not yet released.

## v4.1.0: `when.role` — a command scenario says which role its actor holds

Raised 2026-10-17. Since checks run a command's authorization before its decider (see `scope.message` above), a
command scenario has to stand for some caller, and it named only an actor. Checks read it, like a view scenario
naming no caller, as an actor holding the command's required roles and none of its bypass roles. That reading can't
express the case bypass roles exist for: in a timesheet model, a manager flags any entry, while a project manager
flags only entries on their own projects (a `scope` with `bypassRoles: ["manager"]`). The manager's scenarios were
refused by the scope, as if the manager were a project manager on someone else's project.

A role is the right thing to name, not a person: responsibility is assigned to roles, the declarations
(`requiredRole`, `fieldGatedRole`, `bypassRoles`) are written in roles, and a host resolves a caller to one role
before authorizing anything. `when.role` is that resolved role. A check runs every declaration with it:

- `requiredRole` and `fieldGatedRole` must admit it, so a scenario can show a role being refused as well as allowed;
- a `requiredOwnership` (`via`) or `scope` whose `bypassRoles` name it is skipped, so a scenario can show the bypass.

It mirrors `caller.role` on a view scenario (3.8.0), which already says the same of a query's caller. It is
optional, and a scenario without it means what it meant, so the change is additive.

**What it does not cover.** `requiredRole` and `fieldGatedRole` name no message, so a role refusal is worded by
each runtime, and an error scenario expecting one can only name that runtime's wording. A `message` on those
declarations, as `scope` has, would make such a scenario portable; nothing needs it yet. `requiredOwnership.stateField`
has no bypass (the decision knows its actor, not their role), so `when.role` does not change it.

## v4.2.0: `public` — what other systems may use, at a version

A system's events and commands were all one thing: nothing said which of them another system may depend on. The
coordinating document (below) joins systems by their events and commands, and a system must be free to change
everything nobody else uses. So an event or command now says it is part of the system's public contract, at a
version: `"public": { "version": 1 }`. Without the marker it is private, and a coordinating document's edge may not
use it. A public event changes only by a new version, so a receiver written against version 1 keeps working.

It is optional and changes nothing a generator makes, so the change is additive. It says nothing about how a
message is carried: that is surface tooling's, never the model's.

## Coordinating documents (`architecture.schema.json`, 0.1.0)

Several systems working together, each with its own EventModel document, need one place that says how they connect.
That is a coordinating document. It is a second schema with its own version (`architectureSchemaVersion`), because
it describes documents, not a model.

- **`systems`:** each is a `document` (an existing EventModel document, by path relative to the coordinating
  document) or a `placeholder` (the contract of a system not written yet: the events it will publish, the commands
  it will accept). So a design can start from either end: systems that exist (bottom-up), or a whole sketched with
  placeholders first (top-down).
- **`edges`:** an `internal` edge joins two systems here: a public event of one becomes a public command of the
  other. An `external` edge crosses the edge of the whole in one of three shapes, the only three a message may take
  across the boundary: `input` (a message enters as a command), `output` (a message leaves after an event; nothing
  comes back) and `call` (a call out after an event, whose answer and give-up come back in as commands, its
  `answers`). An edge never says how it is carried: no bus, queue, URL, schedule or credential. Those are configured
  outside, by surface tooling, joined to the edge by its id.
- **`flows`:** named paths through the edges, in order: the sequence a reader follows ("a sign-up becomes a lead").
  They generate nothing. What starts a flow is its first edge, an external input say, never a person or a
  schedule named here (that would be a source).

**Four rules, checked by `scripts/architecture-check.js`:**

1. **The receiver owns the translation.** An internal edge belongs to the system it goes to: its `fields` map the
   command's fields from the event's, and the receiving system's reaction carries it out. Every mapped field must
   exist on both sides with the same type and cardinality, and every required field of the command must be mapped.
2. **The target id comes from the source event.** `targetId` names the event field(s) the command's target id is
   derived from, so a redelivered event reaches the same target (and a create-once rule, or the runtime's applied
   command check, refuses the repeat). Required on every internal edge.
3. **Only public events and commands, at their version.** An edge may use an event or command only if its system
   marks it `public`, and an edge names the event's version. A placeholder's contract is public by definition.
4. **Personal data crosses only into erasure.** A field marked `pii` in the source event may be mapped only into a
   system whose document declares governed erasure (`dataSubjects.erasure`), and only into a field marked `pii` there
   too; otherwise the receiver would keep a copy that erasing the person cannot reach. A placeholder cannot declare
   erasure, so personal data cannot cross into one until its document is written.

The checker also checks that each system's document exists and is a valid EventModel document, that every id an
edge or flow names exists, and that each flow's edges connect in order (an edge starts in the system the one before
it ended in; nothing follows an output). It ends with a coupling report: per system, its edges in and out, the
systems it depends on (whose public events it receives) and those that depend on it.

**Not yet:** a document that replaces a placeholder is not checked against the placeholder's contract; a system's
document is one file (a split document's manifest is not read); and a document in another repository has no way
to be named but a path (an id and version, or a registry, is still open).

## Coordinating document 0.2.0: an edge's examples, and the message on the wire

An internal edge was checked (its fields line up, nothing personal crosses into a system without erasure), but
nothing made a translation from it, so the one real edge was carried by hand. 0.2.0 adds what generating one needs.

**`examples`.** Given a source event's data, then the command the receiver sends: its target id and its fields,
exactly. The checker runs them, and so does each generator against the translation it makes. That keeps three
implementations (the checker's, pocketcqrs's and dotnetcqrs's) from drifting. A field the edge does not map belongs in
`given` when it matters: the example then proves it does not cross. A target id made of several fields is not
translated yet, so the checker refuses an example on one. (Since 0.4.0 it is: see "Coordinating document 0.4.0".)

**`edgeMessage`.** A sender publishes each public event an internal edge starts from, at its public version, with
only the fields some edge from it maps. That is a public message, not either runtime's own event record (which carries
store positions, metadata and every field). So it is defined once, here, and either runtime can send or read it. A
carrier may drop duplicates by its `id` (the source event's id). It names no subject, stream or credential: those are
surface tooling's, joined to the edge by its id.

**Since 0.3.1, `system` is the sender's document id.** The message names its sender by the id in the sender's own
document, not by the name a view gives it. Three reasons. The document is the authority on its system, so its name
comes from there. It is the only name a sender has when it is built from its own document alone (6.2.0: a public
event lists what it publishes, so a sender needs no view). And views may name one system differently, while the
checker already treats two views as naming one system when they give the same document id. The field keeps its name:
elsewhere `system` already holds a document id (a release names its system by it), so one word keeps one meaning and
the message's shape does not change. A placeholder has no document, so an edge from one is not carried yet.

## Coordinating document 0.4.0: the sender's position, and a target id of several fields

A backend states a plan's use as it changes, and the plan's seller keeps it on a stream per plan, dimension and month,
replacing an older statement with a newer one. Two things were missing for a link to carry that.

**Which statement is newer.** A carrier may deliver late or twice, so the receiver needs a number that orders the
sender's statements. The sender's model cannot make one: an outcome copies fields, it does not count. Every runtime
already has one: the event's position in its own stream, which only grows. So the message carries it (`sequence`),
and an edge may put it into a command field (`derived`). It is the stream's position, never the store's: a store's
position changes when events are copied between stores, a stream's does not. A message from a sender too old to carry
it is kept as a dead letter rather than translated without it, since a missing order would let an old count win.

**One id from several fields.** The schema has allowed `targetId` to list several fields since 0.1.0, but nothing
translated it. The values are joined by `:`, each with `%` and `:` escaped, so `a:b` + `c` and `a` + `b:c` never
make one id; one field stays unescaped, so no edge in use changes. A command that keeps the id it is sent to (a read
model keyed by it, say) takes it as a derived field, as the sequence is taken: there is no event field to map it from.

Rejected: literals in an edge (`"kind": "feedback"`). A fact the receiver needs is the sender's to state, in its event.

## v5.0.0: `targetIdField` — an automation names where its command goes

An automation reacts to an event by sending a command. Which stream the command acts on was not in the document:
each generator derived it. On the trigger's own aggregate it was the trigger's stream; on another aggregate it was a
prefix plus the trigger event's id (a create for each event) or its stream's id. So an automation could only ever
open a new stream, or touch the one its trigger came from. It could not reach an existing stream named by a field:
a payment, on a purchase's stream, could not grant an entitlement on the customer's. And nothing checked it: a model
whose commands all went to the wrong stream passed every scenario, because a scenario says which command is sent,
never where.

So the document now says it. `targetIdField` names a field of the trigger event; its value is the id of the target
stream, the same id a command sent directly would use. The command declares that field as its identity
(`idAttribute: true`), so the trigger and the command name one field, `customerId` on both. That is deliberate: the
name a reader sees on the event is the name on the command, and the stream is the one with that id.

**Why required, and on every automation started by an event.** A key that is optional where "it's obvious" keeps
the hidden rule alive for every document that leaves it out, and a reader still has to know the rule. Required, it
reads the same everywhere: every automation says where its command goes. JSON Schema can't tell whether the target
is the trigger's own aggregate, so it couldn't require the key only across aggregates anyway. A scheduled automation
has no trigger event to read a field from, so it doesn't take the key.

**What authors now write that they didn't.** An automation that creates something new for each trigger event (a
notification per comment) needs that new thing's id on the trigger. Before, the generator made one up from the
event's own id, which no reader could see. A trigger that carries several ids (a payment with a `transactionId` and
a `customerId`) makes the author choose, which is the point.

**What the generators and verify check.** Every trigger event declares the field; the command declares it with
`idAttribute: true`; and in each automation scenario, the command's value for the field is the trigger event's.
That last check is the one whose absence let a model pass with its commands going to the wrong stream.

**No trigger filter.** One trigger event, one meaning. An event whose handling depends on one of its values (a
payment that is a purchase, a subscription or a renewal) is several business events, each with its own automation,
not one event with a condition on the automation. The schema has no filter on purpose.

This is the same rule a coordinating document's internal edge already has (`targetId`, rule 2 above), now inside
one document.

## v6.1.0: a command another system sends needs no screen

A command one of your systems receives from another sat on a screen in the receiving document, as if a person sent
it (the library example's `register-borrower`). No person sends it, and it is not an outside input either: the
coordinating document already names where it comes from, as an internal edge. Naming it again in the receiving
document, as a screen or an ingress, would say the same thing twice, and an ingress would call one of your own systems
"outside".

So a `stateChange` slice may name neither a screen nor an ingress when its command is `public` (which an edge needs
anyway). What starts it is the edge, named once, in the coordinating document; the system's document stays unaware of
the others, and valid on its own. Two checks keep "neither" from meaning "forgotten": a lint refuses a slice with
neither whose command is not public, and the coordinating checker refuses a public command so started that no
internal edge reaches. Generators generate its command as for any other; the reaction that sends it is made from the
edge (the coordinating document's step 4), not from the slice.

## v6.0.0: the document names messages, never their sources

The domain model is a directed graph, and messages cross its edge in three shapes only: a call and its answer, an
outside input, and an outside output. The document says that a message enters or leaves and what it means. It never
says where the message comes from or how it is carried: no scheduler, cadence, webhook signature, delivery id, queue
or credential. Those are sources, configured by surface tooling, which refers to the model's ingresses, outputs and
automations by id and never the reverse. A combined view can be produced from the two; it is not a third document.

Read against that rule, 3.4.0-3.6.0 mixed the two:

- **An ingress** kept how its message is checked (`verification`) and de-duplicated (`deliveryIdField`). Both say how
  a message is carried, so both moved out. The ingress stays: a message enters here, as this command.
- **A schedule** said how often something fires (`cron`, `timeZone`). Without them it said only "started by time",
  which is what an outside input already says: something outside sends a command, here carrying today's date. So it
  went entirely, rather than staying an empty marker. The decider compares the date it is sent with deadlines its
  stream recorded, and never reads the clock.
- **A delay** keeps its length: "grace lasts seven days" is the business's rule. Firing the timer is a source's job.
  Its `cancelledByEventIds` went: the decider's checks already refuse or ignore a message that arrives after the thing
  it was waiting for, so cancelling only tidied the scheduler.
- **`elapsed`** in a scenario said time passed between given events. A decider never reads the clock, so a scenario
  says the same by sending a later date on the command.
- **An effect** stays as it was: an automation's call out, whose answer and give-up come back in as commands. Its
  give-up stays required.

**Outputs, new.** A message that leaves with nothing coming back (a confirmation mail, a publish) had no shape: an
effect requires a give-up answer. It is now its own registry, the mirror of `ingresses`, chosen over an automation
slice without a command, which would bend the automation pattern (event, command, event). An output names the
events after which it leaves and the fields that leave, so personal data leaving the system shows in the model.
Nothing is generated from it.

**`requiredOwnership.message` with `via`.** A `scope` has had its own refusal wording since 4.0.0, so an error
scenario can expect it; an ownership refusal through a read model (`via`) had none. It may now have one.

## v6.2.0 and coordinating document 0.3.0: systems in their own repositories

Decided with the user (2026-11-24 and 25): each system's
document stands alone, and a connecting document, in its own repository, makes them a whole; a system's document may
list what it needs from another, kept apart from its own events; assumptions are explicit and caught when they drift.

**One idea, a system's contract.** The schemas already had it three times: a system's public events and commands, a
placeholder (the contract of a system not written yet) and an ingress (what the outside world may send). `expects`
is the same idea written by the receiver about another system, cut down to the events and fields it uses, so every
check is one check: does one contract cover another. Its shape is the placeholder's (event, version, fields).

**A document alone never fails for what another does.** `expects` is empty by default; a system that relies on
nothing has none. The connecting document is read first: it names each system and its release tag, reads each
document as it was at that tag, and says what does not marry up.

**Where a repository is, is not in the model.** A release reference is a document id and a tag; tags never move. The
checker gets each system's checkout from the installation's own map, as the release harness's graph maps repositories,
so another organisation points the same connecting document at its own repositories without editing it.

**Only a system named by release must write its expectations down.** A repository's own coordinating document
names its systems by path, and they move together, so asking each to restate what it expects of the others would
add only ceremony: the library example and existing coordinating documents check as before. But a stated
expectation is always held to its origin, wherever it is stated: an assumption written down is one that can drift.

**A link carries no conditions; the receiver decides, and may record nothing.** Whether a message means anything to
its receiver depends on the receiver's own state (which products have a feedback form changes over time), which a
fixed condition on a link cannot know. So every message of that kind crosses, and a receiver to which it means
nothing accepts it and records nothing: an outcome with no events, and now a scenario whose `then` lists none. It is
not refused, so a refusal keeps meaning "this should not have been sent". It also matters to delivery: a carrier that
retries a message refused because what it needs does not exist yet (a refund before its sale) would otherwise retry
a message that will never mean anything to its receiver.

**What leaves a system is said by the system (a public event's `fields`).** Until 6.2.0 a sender published, of each
event, the fields some edge from it mapped, so only a document holding every edge from that event could say what
left the sender. Once a system's links are written in more than one connecting document, that is no single
document, and the sender's own build would have to read them all. A system's document is the authority on its
contract, so the contract now says it: a public event may list the fields it publishes, an edge may read only those,
and a receiver may rely only on those. The sender alone decides what leaves it, personal data included, and its
build reads only its own document. The list is optional, so documents written for 6.1.0 check as before; a system
named by release must give it, for the same reason it must state its expectations: it changes apart from the
documents that link to it. Outside outputs (external edges) are the system's own and are not governed by it.

**A connecting document is a view, and a check reaches only as far as asked.** Several connecting documents may hold
at once, each correct without being the whole picture, as long as they do not contradict each other (one edge id,
one link, one translation, everywhere). So the installation lists the views it holds, and a check answers about what
it was given. Most rules look at one link and its two ends, and never reach further. Only the "is anything missing?"
rules (a command another system sends is reached; an expectation is carried) do, because they are asked of a
system, over every link into it: asked of every system a check touches, they would drag in its senders, and theirs.
So a check judges some systems, and the reach says which: short (the default) the systems named, reading only the
documents of the systems that feed them; full, everything they depend on; complete, everything connected, each
judged once (two systems fed from one would otherwise each need a full pass); and with nothing named, the whole
installation. A sender never needs its receivers, since its own document says what it publishes. Every link into a
system is checked by that system's judging, so at the same documents the reaches nest: complete passing means full
passes, and full passing means short passes. A rule that needed more than one link and its ends would belong to the
longer reaches only, deliberately.

**A stale view is checked against the newer document, and ratified when it holds.** Two views may name one system at
different documents: two releases, or a release in one and the working copy in the other (a repository's own view
beside a connecting one, after the repository has moved on). That is not a contradiction; one view is stale. Which is
older is read from history, not from tag names, which need not compare (`commerce-0.8.0` and `personal-data-0.3.5`
in one repository): the older is the ancestor. A working copy stands at its checkout's commit, or after it when it
has changes not committed, and only when it is the very document the installation's map gives for that system, so a
copy saved beside it is never taken for the newest. A run reads the newest, so the stale view's links are checked
against the system as it now is: when those judged hold, the check passes and says so, naming the view, so that the
repository holding it brings it up to date (ratifying never rewrites a view); when one fails, the view contradicts
the system and is refused. When which is newer cannot be told (diverged histories, a copy, changes on an older
commit), nothing is guessed: the views are refused.

**A split document carries `expects` in its manifest.** Like `dataSubjects` and `partitioning`, it is a small
document-wide declaration rather than a registry, so the manifest carries it inline and `split.js`/`join.js` carry it
across; its shape is checked against `eventmodeling.schema.json` once joined. Without it a split document could not
state an expectation, and splitting one that did would drop it. `npm run roundtrip` now includes the two systems of
`examples/links/`, which state an expectation, an empty `then` and published fields.

## v6.3.0: `public` — a read model anyone may read

**Said, not assumed.** A read model that declares no access was left to each generator's default, and defaults move:
pocketcqrs v0.34.0 made the unsaid case signed-in only, which quietly turned a feedback demo's public results page
into one that needed a sign-in the next time its functions were regenerated. Anything meant to be read by anyone is
now declared `"public": true`, so the document says it and every generator keeps it.

**Not with `requiredRole` or `selfAccess`.** Those narrow who may read; `public` opens every row to anyone, so the
two together would contradict each other, and the schema refuses the pair (`if public then not requiredRole and not
selfAccess`). A public read model should hold nothing personal: the schema cannot see that, so a generator may warn
when one carries a `pii` field.

**Additive.** No 6.2.x document says `public`, so each stays valid and means what it meant.

## v6.4.0: `set` copies a field of the state or the command

**Problem.** A generated decision filled an event from two places only: the command's fields of the same name, and
`set`'s literals. A decision is `decide(command, state) -> events`, but the state could choose which events and refuse,
never fill them. So whenever an event had to carry what the aggregate already knew (an entitlement telling its offering
that access stopped names the offering it holds; a record asking an outside system about the checkout it keeps names
that checkout), the event was written by hand, and the model stopped describing it. A field could not be renamed either:
an event that names a command's `checkoutId` as `askedFor` needed code.

**A copy, nothing more.** A value in `set` may now be `{"state": name}` or `{"command": name}`, the same object form a
refusal's operand already uses. It copies the value as folded before the command (the state the conditions read) or as
sent. No arithmetic and no expressions: what is calculated is still written by hand (3.12.0's `"hand"`).

**Unset stays unset.** A state field that no event has set leaves the event field unset, as a refusal treats unset as
its own value. A generator checks at import that the named field exists on the aggregate's events or on the command,
with the event field's type.

**Additive.** No 6.3.0 document has an object in `set`, so each stays valid and means what it meant.

## v6.5.0: questions, and notes that record a decision

**Problem.** A model is drawn before everything in it is known. A hotspot could be pinned between two steps, but nothing
could wait for it and no event could take its place, so the steps after the unknown part could not be written at all.
And a decision ("nothing uses this event, on purpose") had nowhere to go that a checker could find, so it was asked again
or, worse, forgotten.

**A question is a message of its own.** Its id stands where an event's would, in the two places that read events: what
starts an automation, and what a read model is built from. Nothing records it, so it is never in a command slice's
events. The alternative, a "question" label on a hotspot, was smaller but left the later steps unwritable.

**Left out, not stubbed.** A generator leaves out each automation an open question starts, even one that other events
start too, and says so. The refusal is at release (a check with open questions fails when asked to stand for a
release), never in running code: a half-finished flow must not reach someone who has already paid.

**Answered by events, and kept.** `replacedBy` names the events that took its place. The question stays as a record, and
naming it anywhere is then an error, so an answered question cannot go on holding a step back.

**Notes stay free text.** No tool acts on what a note says. What a checker may read is beside the text: which kinds of
finding it `settles` about its target, and when it was `decided`. The kinds are the checker's own names, not listed here.
A different kind of finding about the same thing is still reported.

**A command for every matching row (`forEach`).** One event sometimes means the same thing for many streams: a club closes,
so each of its memberships ends. An automation answered an event with one command, so a model had to copy the list onto the
stream that closes, a step per change. `forEach` names a read model the document already has and what must match.

- *Whose rows.* Not the read model's: it lags, and may already be ahead when the event is tried again. The rows are what
  that read model's events make by its own rules, up to the trigger, so every try sees the same ones.
- *Only equality.* A date, a sum or any other rule belongs to the command that receives it, which can refuse. A filter
  language here would be a second place for rules.
- *Each command stands alone.* One refused does not stop the others, and nothing says when all are done.
- *A row that comes later is not included.* Something joined after the trigger is the model's to settle.

A scenario that shows it needs several commands and no single `when`, so it is a kind of its own, and lists every command: one
too many fails as one too few does.

**Usable in a web address (`is: webName`, `is: notWebName`).** A name can be anything, and the address made from it can not. With
no way to say so, a model took any text, used up what the buyer had paid for, and failed later at the web server.

- *A named rule, not a pattern.* Regular expressions differ between languages (in .NET `$` also matches before a last line
  break), so one document would behave differently in each. The rule is the same few lines everywhere, held to one example.
- *With the refusals, not on the field.* Every refusal stays in one place, with the model's own words. The cost is a line in
  each command that takes such a text.
- *Unset is neither,* so "is it filled in" keeps its own message.

**The coordinating document** gets notes, not questions: a placeholder system already stands for messages that are known
in a system not written yet. When the messages themselves are not known, the question is in the model that waits.

## v6.6.0: a stream continued by another, its state brought forward

**Problem.** A decision replays its whole stream, so a stream that never ends gets slower every year. Splitting it into
years loses what the rules need from the year before: a balance, a limit, an owner. Copying that into the new year's
first event goes wrong when the old year can still be corrected.

**Two events, one word each.** The new stream's first event names the one it `continues`, and never changes: the log is
only added to. Until the old stream is closed, a decision on the new one replays both, so a late correction counts at
once. The event that closes the old stream says where its state goes (`carriesTo`), and the new stream starts from there.

- *The state, not named fields.* What is brought forward is what the replay ended with, whole, so replay goes on as if it
  had read both. It is kept at sequence 0 of the new stream, which nothing else may write, and it is no event of the
  document: views and automations have had everything it stands for.
- *A runtime keeps the way back.* Saved state is only as good as the rules that made it. The pointer is permanent and the
  old stream is closed and kept, so a runtime whose rules have changed replays the old stream instead. The answer is the
  same; only the speed differs.
- *Opening is decided on the old stream's state,* so its rules hold: the owner of an account is who may continue it. A stream
  is continued once.
- *A closed stream refuses everything,* without a rule of the document's own. This is not `endsStream`, which says that the
  thing itself no longer exists.
- *When to close* is not said here. A day arriving is a message from outside, as any other (6.0.0).

**A scenario says which stream.** Its given events were all the command's own stream's. `stream` names another, and each
rule can then be shown to give the same answer before the closing and after it.

## v6.7.0: a row named by several fields

**Problem.** `rowKeyField` (3.14.0) names a row by one field of its events. In a read model that gathers many streams' things,
that field is often only unique within its stream: two members list the same book. Named by the book alone, they share a row, and one
member taking the book off their list takes it off the other's. Where the ids are unique, the same hole is open to anyone who sends
another's id in a command of their own: the command is about their own stream, and is accepted.

**The same field, a list.** `rowKeyField` may list several fields, and a row is then named by all of them. Listing the stream's own id
among them keeps every stream to its own rows.

- *Joined, not several columns.* A row still has one key, in the read model's `idAttribute` field, so a query, a screen and a store name a
  row as before. The parts stay ordinary fields to filter by.
- *Joined as a target id is* (coordinating document 0.4.0), so two different sets of values never make one key.
- *No event carries the joined field.* It is made by the read model, so a generator refuses a read model that marks none, or marks one of
  the parts.
- *Not with `count`, `sum` or `groupBy`.* Those find a row by one field of an event, and nothing says yet how one would name
  several. A generator refuses it.

**Compatibility.** A string means what it meant. A list of one is not allowed: it would be a second way to say the same.

## v6.8.0: a number counted up or down

**Problem.** A rule could compare a number its aggregate keeps, and copy it (6.4.0), but never change it. So an aggregate could not
keep a count: how many a customer has left, how many are waiting. Each such decision was written by hand, which is one line of
arithmetic that takes the whole event out of the model.

**So many more, so many fewer.** Where `set` copies a state field it may add `plus` or `minus`, with a whole amount written in the
document. The event carries the result, so a replay adds nothing up and gives the same answer always. Two commands at once are
safe as any two are: the second is decided again on what the first left.

- *Of the state only.* `{"command": name, "plus": 1}` would work out a value from what the caller sent, which the caller can send.
- *An amount, not a field.* Adding one field to another is a sum, and the next step is an expression. This is for counting.
- *Never set counts as 0, here only.* The first of anything is one more than none. A condition still tells unset from 0, as every
  earlier document relies on; a rule that means both says both.
- *Nothing stops at 0.* A rule that may not go below it refuses first, in the document's own words.
- *A count is not a memory of what was counted.* An aggregate that must know the same thing is not counted twice, or which one is
  given back, needs a stream for each, and counts from their events.

**Compatibility.** Additive. A generator older than 6.8.0 refuses the new keys, since it reads `set` strictly.

## v6.9.0: what an event leaves out stays as it was

**Problem.** The schema said a field could be left out and never what that meant for what the aggregate already held. One generator
kept the value and another cleared it, so the same document gave two answers: an item moved to another shelf forgot how many were left,
and the next one sold was counted from nothing.

**Left out is no change; null clears.** An event says what happened. What it does not mention, it does not change. Clearing something is
a thing that happened, so it has to be said, and JSON already has a word for it.

- *A command says it the same way.* A field it leaves out is left out of the event. So a form that sends only what changed is safe, and
  one that clears a field sends null.
- *Only the command clears.* A copy of a state field with no value leaves the event field out, whether it was never set or was cleared:
  a value the aggregate does not hold is nothing to say.
- *Scenarios are read as before.* In a `then`, null still means the event field is unset, left out or null (6.4.1).

**Compatibility.** No shape changes. A generator that wrote null for what nobody gave has events saying "cleared" where the command said
nothing. They keep that meaning, which is how that generator read them; it starts to leave such fields out. One did not read them
so: pocketcqrs's Go target, beside personal data, recorded null and skipped it when reading, so its changelog says what to look for first.

## v6.10.0: a shared row says why, and a scenario says cleared or left out

**Problem.** A read model's rows may be named by a field of the event. When that leaves out the id of the record the event is on, a second
record carrying the same value writes over the first one's row, and every scenario of one record passes. The same shape is also right:
an entry put right from the year after stays one row only because the row leaves the year out. A document could not say which it meant.

**It says why.** `rowsSharedBecause` is a sentence, not a flag: whoever writes it has to have thought of the second record, and whoever reads it can
tell if the reason still holds. A generator refuses silence, in a document of 6.10.0 or later. An older one was written before anybody was
asked, so it gets a warning and still generates.

**Cleared or left out.** 6.9.0 made the two mean different things, and a scenario's null still covered both. `unset` says which. Null keeps its
meaning, as older scenarios rely on it. A row can't tell the two apart, so a view's result has no `unset`.

**The order of slices** is how a story is drawn, never what it means. `chained-automations.json` draws one automation before the one it follows.

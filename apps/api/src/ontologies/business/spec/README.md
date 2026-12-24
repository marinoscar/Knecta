# Vendored Apache Ossie ontology and mapping schemas

These files are copied unchanged from [Apache Ossie](https://github.com/apache/ossie)
(incubating) at commit
[`5c13e62a31513dc7dd44e9b5e241878016a282b3`](https://github.com/apache/ossie/tree/5c13e62a31513dc7dd44e9b5e241878016a282b3),
specification version `0.3.0.dev0` (a draft).

| File | Upstream path |
|---|---|
| `ontology.json` | `ontology/ontology.json` |
| `mapping.json` | `ontology/mapping.json` |

The commit is the pin of the core schema (`src/semantic-models/agent/osi/schema/README.md`)
and of the official validator that `scripts/ossie-conformance.mjs` runs: move the three
together.

Licence: Apache License, Version 2.0 (<https://www.apache.org/licenses/LICENSE-2.0>).

```
Apache Ossie (incubating)
Copyright 2026 The Apache Software Foundation

This product includes software developed at
The Apache Software Foundation (http://www.apache.org/).
```

They are the reference for the TypeScript types in `../business.types.ts` and the
checks in `../business-validator.ts` (see `docs/specs/ONTOLOGY.md`, "Business layer").
Knecta does not load them at runtime. Do not edit them; to follow a newer draft,
copy the files again from a pinned commit, update this README, and adjust the types
and the validator.

The upstream example documents (`flights`, `people`, `sap_business_partner`) used by
the validator tests are in `apps/api/test/fixtures/ossie/`, with their licence headers.

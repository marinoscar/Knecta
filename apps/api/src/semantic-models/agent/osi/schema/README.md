# Vendored Ossie JSON Schemas

Two schemas live here. `osi-schema-0.1.1.json` is the shape Knecta stores and
validates on every write. `ossie-schema-0.3.0.dev0.json` is the development
version Knecta exports to (SMQ.17, #325) and imports (#768) but never stores; see the second section.

## Ossie 0.1.1 (stored)

`osi-schema-0.1.1.json` is the official JSON Schema of the Ossie (formerly OSI)
core specification, version **0.1.1**, copied byte for byte. It is the
conformance gate of every semantic model write (`OssieSchemaValidator`, SMQ.4,
issue #312). Nothing fetches it at run time.

| | |
|---|---|
| Repository | https://github.com/apache/ossie (formerly `open-semantic-interchange/OSI`) |
| Tag | `osi-0.1.1-rc1` (no final `0.1.1` tag existed on 2026-12-21; `git ls-remote --tags` lists only this one) |
| Commit | `faf581054dcf7964d5fe0ceae7d6f415c8ce32a5` |
| Path | `core-spec/osi-schema.json` |
| URL | https://raw.githubusercontent.com/apache/ossie/refs/tags/osi-0.1.1-rc1/core-spec/osi-schema.json |
| SHA-256 | `c1e9adec39562786aa78809665fba568797b15f4c53a0847d9cbcf2dead1bc94` |
| Licence | Apache License 2.0 |
| JSON Schema dialect | draft 2020-12 (validated with `ajv/dist/2020`) |

The SHA-256 is also pinned in `ossie-schema-validator.ts` (`OSSIE_SCHEMA_SOURCE`)
and checked by `__tests__/ossie-schema-validator.spec.ts`: editing this file
without updating both fails the test.

The official example of the same tag (`examples/tpcds_semantic_model.yaml`,
SHA-256 `1c8c8e1a41d6b1b4d957ae5934b883b46ca07ad3901927ec6ce0ecff55d2cb6b`) is
vendored as `../__tests__/fixtures/ossie-0.1.1-tpcds-example.yaml`; the
validator test proves it validates.

To move to a newer release: vendor the new file beside this one, update
`OSSIE_SCHEMA_SOURCE` and `OSI_SPEC_TAG`, and migrate the stored models. The
0.3 line (`ossie-schema.json`, `nonportable_extensions`) is a different shape;
see below.

## Ossie 0.3.0.dev0 (exchange only, never stored)

`ossie-schema-0.3.0.dev0.json` is the official JSON Schema of the Ossie core
specification on `main`, version **0.3.0.dev0**, copied byte for byte. That
version is **unreleased and declared mutable** upstream: Knecta does not store
it. It is what the 0.3 export and import adapters (`../ossie-03/`) and the
conformance check in CI follow (`../__tests__/ossie-03-conformance.spec.ts`, run by
`npm test` in the `api` job). Nothing fetches it at run time.

| | |
|---|---|
| Repository | https://github.com/apache/ossie |
| Branch | `main` (no tag carries 0.3.0.dev0; the next release is `0.3.0-incubating`) |
| Commit | `5c13e62a31513dc7dd44e9b5e241878016a282b3` (`main` on 2026-12-24; the same commit as the ontology schemas, the examples and the official validator that CI runs) |
| Path | `core-spec/ossie-schema.json` |
| URL | https://raw.githubusercontent.com/apache/ossie/5c13e62a31513dc7dd44e9b5e241878016a282b3/core-spec/ossie-schema.json |
| SHA-256 | `b19c09a4f917130f0027e97904497cf72fd643e6c88d4d7631c7f36f0862e244` |
| Licence | Apache License 2.0 |
| JSON Schema dialect | draft 2020-12 (validated with `ajv/dist/2020`) |

The commit and SHA-256 are also pinned in `../ossie-03/schema-validator.ts`
(`OSSIE_03_SCHEMA_SOURCE`), and the conformance spec checks the file's SHA-256
and that this README names both.

The official semantic model examples of the same commit (`examples/`) are
vendored unchanged in `../__tests__/fixtures/ossie-0.3/` and must validate:

| File | SHA-256 |
|---|---|
| `dataset_sources.yaml` | `46863638ecf3d8177558f70b61c9d51793db1a1b3259f540ea53fbd1cfce3a0d` |
| `flights.semantic_model.yaml` | `5f50e53809f1ecd3983ae43a38ecdf85a9a8f7703cdcf2794e57dd121b153d45` |
| `minimal.json` | `12e298bff7e11297c033941262a5c407c86103e0559e7a086672ba1f9e16a3e6` |
| `minimal.yaml` | `97faa1c7e96ddd320b8441a0cbf7814228d75cefbc98ce0564bc4b1a6bc68617` |
| `people.semantic_model.yaml` | `c95288185ded0cbbd3f680da429c6b0310403289e9e26d744704dc04529cf55f` |
| `renamed_fields.yaml` | `4ca24988af8bd7a0b7a6e1eaa6140eff7a32a74ce981118a460816606394809c` |
| `sap_business_partner.semantic_model.yaml` | `f745165b68d1870c272bdd72909f7711c243f1866641b42167267555fd0ebe65` |
| `tpcds_semantic_model.yaml` | `3a07eb62533e66853f39f299025ab2c7f8d0fb4352fcb816098ab6c1a94e82d0` |

The ontology and mapping examples of that directory are not semantic model
documents and are not vendored here (the business layer keeps its own copies
in `apps/api/test/fixtures/ossie/`).

**Updating the pin is a deliberate PR**: copy the new schema and examples from
one commit, update `OSSIE_03_SCHEMA_SOURCE`, the example checksums in the
conformance spec and this README, and fix the adapter until the conformance
spec passes. Watch upstream `docs/spec_changes.md` (the dated list of spec
changes) and `ROADMAP.md`. Storage moves to 0.3 only after a tagged release,
in its own epic.

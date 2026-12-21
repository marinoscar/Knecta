# Vendored Ossie JSON Schema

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
see SMQ.17 (#325).

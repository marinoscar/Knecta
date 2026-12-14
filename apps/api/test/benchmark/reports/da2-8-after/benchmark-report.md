# Data Agent benchmark

- Generated: 2026-12-14T01:24:52.114Z
- Provider / model: openai / gpt-5.5
- Temperature: 1
- Runs per question: 1
- Questions: 7 (filter: category=fan_out)
- Fixture fingerprint: bfb3e60a:127.0.0.1:5432:knecta_116_wh
- Verified queries: none
- Git commit: f60ba3db6152fc6dec4e106dfc2f707155c4978e

## Accuracy and latency per category

| Category | Questions | Runs | Accuracy | Duration p50 | Duration p90 | First text p50 | First text p90 | LLM calls p50 | LLM calls p90 |
|---|---|---|---|---|---|---|---|---|---|
| fan_out | 7 | 7 | 100.0% | 57.0s | 140.2s | 55.4s | 138.0s | 4 | 4 |
| **overall** | 7 | 7 | 100.0% | 57.0s | 140.2s | 55.4s | 138.0s | 4 | 4 |

## Cost and reliability

| Category | Tokens p50 | Tokens p90 | Mean revisions | Fallback rate | Verifier bypass rate | Retrieval recall |
|---|---|---|---|---|---|---|
| fan_out | 19678 | 22456 | 0.00 | 0.0% | 100.0% | 100.0% |
| **overall** | 19678 | 22456 | 0.00 | 0.0% | 100.0% | 100.0% |

## Median time per phase (all questions)

| Phase | Median |
|---|---|
| sql_builder | 24.9s |
| verifier | 17.6s |
| planner | 9.7s |
| explainer | 3.2s |
| discovery | 0.4s |
| executor | 0.0s |
| warehouse | 0.0s |
| grounding | 0.0s |

## Questions not always correct (0)

None.

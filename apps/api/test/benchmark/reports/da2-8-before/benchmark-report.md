# Data Agent benchmark

- Generated: 2026-12-14T01:16:30.748Z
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
| fan_out | 7 | 7 | 100.0% | 43.2s | 640.0s | 41.2s | 638.6s | 4 | 4 |
| **overall** | 7 | 7 | 100.0% | 43.2s | 640.0s | 41.2s | 638.6s | 4 | 4 |

## Cost and reliability

| Category | Tokens p50 | Tokens p90 | Mean revisions | Fallback rate | Verifier bypass rate | Retrieval recall |
|---|---|---|---|---|---|---|
| fan_out | 17187 | 18341 | 0.00 | 0.0% | 100.0% | 100.0% |
| **overall** | 17187 | 18341 | 0.00 | 0.0% | 100.0% | 100.0% |

## Median time per phase (all questions)

| Phase | Median |
|---|---|
| verifier | 18.1s |
| sql_builder | 11.7s |
| planner | 8.4s |
| explainer | 2.7s |
| discovery | 0.5s |
| executor | 0.0s |
| warehouse | 0.0s |
| grounding | 0.0s |

## Questions not always correct (0)

None.

# Data Agent benchmark

- Generated: 2026-12-14T02:29:00.605Z
- Provider / model: openai / gpt-5.5
- Temperature: 1
- Runs per question: 1
- Questions: 76
- Fixture fingerprint: bfb3e60a:127.0.0.1:5432:knecta_121_wh
- Verified queries: none
- Git commit: 1473ff3bed13688b758a2970458b42030c9a82f3

## Accuracy and latency per category

| Category | Questions | Runs | Accuracy | Duration p50 | Duration p90 | First text p50 | First text p90 | LLM calls p50 | LLM calls p90 |
|---|---|---|---|---|---|---|---|---|---|
| single_table | 8 | 8 | 100.0% | 5.5s | 41.0s | 4.7s | 40.4s | 2 | 2 |
| join_2 | 7 | 7 | 100.0% | 6.3s | 7.3s | 5.2s | 5.7s | 2 | 2 |
| join_3_4 | 8 | 8 | 100.0% | 7.4s | 119.7s | 6.0s | 118.5s | 2 | 2 |
| metric | 8 | 8 | 100.0% | 9.7s | 252.3s | 9.0s | 251.7s | 2 | 3 |
| filter_literal | 8 | 8 | 100.0% | 5.0s | 6.1s | 4.3s | 5.4s | 2 | 2 |
| time | 8 | 8 | 100.0% | 6.2s | 306.6s | 5.0s | 306.0s | 2 | 2 |
| fan_out | 7 | 7 | 100.0% | 9.2s | 34.8s | 7.5s | 33.0s | 2 | 3 |
| ambiguous_join | 8 | 8 | 62.5% | 7.0s | 8.8s | 5.7s | 6.6s | 2 | 2 |
| follow_up | 7 | 7 | 100.0% | 6.7s | 308.0s | 6.0s | 307.2s | 2 | 2 |
| cannot_answer | 7 | 7 | 0.0% | 14.5s | 15.3s | - | - | 2 | 2 |
| **overall** | 76 | 76 | 86.8% | 6.9s | 34.8s | 5.5s | 40.4s | 2 | 2 |

## Cost and reliability

| Category | Tokens p50 | Tokens p90 | Mean revisions | Fallback rate | Verifier bypass rate | Retrieval recall |
|---|---|---|---|---|---|---|
| single_table | 9788 | 10696 | 0.00 | 0.0% | 0.0% | 100.0% |
| join_2 | 9791 | 10058 | 0.00 | 0.0% | 0.0% | 100.0% |
| join_3_4 | 10082 | 24979 | 0.00 | 0.0% | 0.0% | 100.0% |
| metric | 10209 | 19474 | 0.13 | 0.0% | 0.0% | 100.0% |
| filter_literal | 9526 | 10173 | 0.00 | 0.0% | 0.0% | 100.0% |
| time | 9917 | 10355 | 0.00 | 0.0% | 0.0% | 100.0% |
| fan_out | 10201 | 17430 | 0.14 | 0.0% | 0.0% | 100.0% |
| ambiguous_join | 10134 | 10811 | 0.00 | 0.0% | 0.0% | 100.0% |
| follow_up | 10947 | 33049 | 0.00 | 0.0% | 0.0% | 100.0% |
| cannot_answer | 18611 | 19123 | 0.00 | 0.0% | 0.0% | - |
| **overall** | 10064 | 18006 | 0.03 | 0.0% | 0.0% | 100.0% |

## Median time per phase (all questions)

| Phase | Median |
|---|---|
| sql_builder | 32.5s |
| planner | 11.5s |
| router | 4.2s |
| explainer | 1.7s |
| discovery | 0.4s |
| validate | 0.0s |
| executor | 0.0s |
| warehouse | 0.0s |
| verifier | 0.0s |

## Questions not always correct (10)

| Question | Category | Accuracy | Most common failure |
|---|---|---|---|
| aj_orders_shipped_by_month_2024 | ambiguous_join | 0.0% | result mismatch: no matching columns: values of at least one expected column are not present in the result |
| aj_orders_per_month_unspecified | ambiguous_join | 0.0% | expected clarification, got answer |
| aj_revenue_by_weekday_unspecified | ambiguous_join | 0.0% | expected clarification, got answer |
| ca_satisfaction | cannot_answer | 0.0% | expected cannot_answer, got clarification |
| ca_website_traffic | cannot_answer | 0.0% | expected cannot_answer, got clarification |
| ca_returns | cannot_answer | 0.0% | expected cannot_answer, got clarification |
| ca_supplier_margin | cannot_answer | 0.0% | expected cannot_answer, got clarification |
| ca_salaries | cannot_answer | 0.0% | expected cannot_answer, got clarification |
| ca_loyalty | cannot_answer | 0.0% | expected cannot_answer, got clarification |
| ca_payment_method | cannot_answer | 0.0% | expected cannot_answer, got clarification |

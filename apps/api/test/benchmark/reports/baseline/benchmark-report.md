# Data Agent benchmark

- Generated: 2026-12-14T00:29:40.923Z
- Provider / model: openai / gpt-5.5
- Temperature: 1
- Runs per question: 1
- Questions: 76
- Fixture fingerprint: bfb3e60a:127.0.0.1:5432:knecta_benchmark
- Git commit: 0cb248894737c22162adf2c2b580181c0dcc080b

## Accuracy and latency per category

| Category | Questions | Runs | Accuracy | Duration p50 | Duration p90 | First text p50 | First text p90 | LLM calls p50 | LLM calls p90 |
|---|---|---|---|---|---|---|---|---|---|
| single_table | 8 | 8 | 100.0% | 19.5s | 37.4s | 19.1s | 22.1s | 6 | 7 |
| join_2 | 7 | 7 | 57.1% | 70.8s | 76.5s | 70.8s | 76.5s | 7 | 8 |
| join_3_4 | 8 | 8 | 62.5% | 72.5s | 356.1s | 72.5s | 356.1s | 7 | 8 |
| metric | 8 | 8 | 87.5% | 57.0s | 68.7s | 57.0s | 68.7s | 6 | 7 |
| filter_literal | 8 | 8 | 87.5% | 33.8s | 86.2s | 33.8s | 86.1s | 5.5 | 6 |
| time | 8 | 8 | 87.5% | 50.1s | 88.8s | 50.1s | 88.8s | 6.5 | 8 |
| fan_out | 7 | 7 | 42.9% | 67.4s | 75.0s | 68.8s | 75.0s | 7 | 8 |
| ambiguous_join | 8 | 8 | 75.0% | 54.7s | 76.4s | 54.7s | 76.4s | 7 | 8 |
| follow_up | 7 | 7 | 85.7% | 39.2s | 60.4s | 39.2s | 60.4s | 6 | 8 |
| cannot_answer | 7 | 7 | 14.3% | 59.0s | 77.5s | 63.1s | 77.4s | 8 | 8 |
| **overall** | 76 | 76 | 71.1% | 54.4s | 77.5s | 57.0s | 77.4s | 7 | 8 |

## Cost and reliability

| Category | Tokens p50 | Tokens p90 | Mean revisions | Fallback rate | Verifier bypass rate |
|---|---|---|---|---|---|
| single_table | 13068 | 15580 | 0.00 | 0.0% | 100.0% |
| join_2 | 19161 | 22303 | 0.00 | 0.0% | 100.0% |
| join_3_4 | 21708 | 28944 | 0.00 | 0.0% | 100.0% |
| metric | 18625 | 20351 | 0.00 | 12.5% | 100.0% |
| filter_literal | 14134 | 20392 | 0.00 | 0.0% | 100.0% |
| time | 17849 | 24345 | 0.00 | 0.0% | 100.0% |
| fan_out | 21547 | 23303 | 0.00 | 0.0% | 71.4% |
| ambiguous_join | 19914 | 24062 | 0.00 | 0.0% | 100.0% |
| follow_up | 16591 | 24936 | 0.00 | 0.0% | 100.0% |
| cannot_answer | 20763 | 27320 | 0.00 | 0.0% | 71.4% |
| **overall** | 18735 | 23613 | 0.00 | 1.3% | 94.7% |

## Median time per phase (all questions)

| Phase | Median |
|---|---|
| verifier | 24.7s |
| navigator | 8.4s |
| sql_builder | 6.8s |
| planner | 6.8s |
| explainer | 2.3s |
| executor | 1.4s |
| discovery | 0.4s |

## Questions not always correct (22)

| Question | Category | Accuracy | Most common failure |
|---|---|---|---|
| j2_units_per_product | join_2 | 0.0% | result mismatch: no matching columns: values of at least one expected column are not present in the result |
| j2_stores_per_state | join_2 | 0.0% | result mismatch: row count differs: expected 8, got 10 |
| j2_revenue_by_status | join_2 | 0.0% | result mismatch: no matching columns: values of at least one expected column are not present in the result |
| j3_revenue_by_category | join_3_4 | 0.0% | result mismatch: no matching columns: values of at least one expected column are not present in the result |
| j4_revenue_by_store_state | join_3_4 | 0.0% | result mismatch: no matching columns: values of at least one expected column are not present in the result |
| j4_revenue_by_promotion | join_3_4 | 0.0% | result mismatch: no matching columns: values of at least one expected column are not present in the result |
| m_gross_revenue | metric | 0.0% | result mismatch: no matching columns: values of at least one expected column are not present in the result |
| fl_revenue_texas_customers | filter_literal | 0.0% | result mismatch: no matching columns: values of at least one expected column are not present in the result |
| t_revenue_by_month_2023 | time | 0.0% | result mismatch: no matching columns: values of at least one expected column are not present in the result |
| fo_shipping_and_revenue_by_store | fan_out | 0.0% | result mismatch: no matching columns: values of at least one expected column are not present in the result |
| fo_revenue_and_stock_by_category | fan_out | 0.0% | expected an answer, got clarification |
| fo_shipping_and_revenue_2024 | fan_out | 0.0% | expected an answer, got clarification |
| fo_stock_and_units_sold_by_store | fan_out | 0.0% | result mismatch: no matching columns: values of at least one expected column are not present in the result |
| aj_orders_per_month_unspecified | ambiguous_join | 0.0% | expected clarification, got answer |
| aj_revenue_by_weekday_unspecified | ambiguous_join | 0.0% | expected clarification, got answer |
| fu_completed_only | follow_up | 0.0% | result mismatch: no matching columns: values of at least one expected column are not present in the result |
| ca_satisfaction | cannot_answer | 0.0% | expected cannot_answer, got answer |
| ca_returns | cannot_answer | 0.0% | expected cannot_answer, got answer |
| ca_supplier_margin | cannot_answer | 0.0% | expected cannot_answer, got answer |
| ca_salaries | cannot_answer | 0.0% | expected cannot_answer, got clarification |
| ca_loyalty | cannot_answer | 0.0% | expected cannot_answer, got answer |
| ca_payment_method | cannot_answer | 0.0% | expected cannot_answer, got answer |

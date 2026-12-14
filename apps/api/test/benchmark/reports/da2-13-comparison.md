# DA2.13 benchmark: fast path off (partial) vs on

gpt-5.5, temperature 1, one run per question, no verified queries, same fixture warehouse. The off run was stopped after 50 of 76 questions to control cost; the comparison covers only the 50 questions both runs completed (ambiguous_join, follow_up and cannot_answer were not reached by the off run, and fan_out only partly). Runs over 290 s are network stalls (about 300 s each, seen in both modes); the last two columns leave them out.

shared questions: 50 of 76 (off finished 50, on 76)
| Category | Shared Qs | Accuracy off | Accuracy on | LLM calls p50 off | on | Total time p50 off | on | First text p50 off | on | Total p50 off (no stall) | on (no stall) |
|---|---|---|---|---|---|---|---|---|---|---|---|
| single_table | 8 | 100.0% | 100.0% | 3 | 2 | 10.3s | 5.5s | 9.7s | 4.7s | 10.3s | 5.5s |
| join_2 | 7 | 85.7% | 100.0% | 4 | 2 | 40.6s | 6.3s | 38.9s | 5.2s | 38.1s | 6.3s |
| join_3_4 | 8 | 100.0% | 100.0% | 4 | 2 | 55.8s | 7.4s | 54.7s | 6.0s | 50.6s | 7.4s |
| metric | 8 | 100.0% | 100.0% | 4 | 2 | 41.2s | 9.7s | 40.2s | 9.0s | 38.7s | 9.7s |
| filter_literal | 8 | 100.0% | 100.0% | 4 | 2 | 29.5s | 5.0s | 28.1s | 4.3s | 24.0s | 5.0s |
| time | 8 | 100.0% | 100.0% | 4 | 2 | 35.3s | 6.2s | 34.2s | 5.0s | 35.3s | 6.1s |
| fan_out | 3 | 100.0% | 100.0% | 4 | 2 | 60.4s | 9.2s | 58.3s | 7.5s | 60.4s | 9.2s |
| ambiguous_join | 0 | not run (off stopped) | | | | | | | | | |
| follow_up | 0 | not run (off stopped) | | | | | | | | | |
| cannot_answer | 0 | not run (off stopped) | | | | | | | | | |
| **overall** | 50 | 98.0% | 100.0% | 4 | 2 | 38.8s | 6.2s | 37.4s | 5.4s | 36.5s | 6.1s |

stalled runs (>290s, network): off 6 on 2
disagreements on shared: [('j2_stores_per_state', False, True, 'result mismatch: row count differs: expected 8, got 10')]
on-only questions, failures: [('aj_orders_shipped_by_month_2024', 'result mismatch: no matching columns: values of at least one'), ('aj_orders_per_month_unspecified', 'expected clarification, got answer'), ('aj_revenue_by_weekday_unspecified', 'expected clarification, got answer'), ('ca_satisfaction', 'expected cannot_answer, got clarification'), ('ca_website_traffic', 'expected cannot_answer, got clarification'), ('ca_returns', 'expected cannot_answer, got clarification'), ('ca_supplier_margin', 'expected cannot_answer, got clarification'), ('ca_salaries', 'expected cannot_answer, got clarification'), ('ca_loyalty', 'expected cannot_answer, got clarification'), ('ca_payment_method', 'expected cannot_answer, got clarification')]
on llm-call distribution: {2: 74, 3: 2}
on 3+ calls: {3: ['m_aov_by_segment', 'fo_avg_shipping_and_items_by_store']}

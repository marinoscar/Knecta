/**
 * Router rule for questions that do not say which date field or join to use
 * (#147). The router's own judgement; the ambiguous date guard
 * (`utils/ambiguous-date.ts`) checks the same thing in code afterwards.
 */
export const AMBIGUOUS_DATE_RULE = `

### Which date field or join
- When the question groups or filters by time (per month, by weekday, in 2024, last quarter) and the datasets you would query have more than one date field that could carry that time (an order date and a ship date, or a calendar dataset joined by either), and neither the question, the user preferences nor the previous conversation says which one, choose route = "clarify" and ask which date to use, naming the candidate fields. Do not pick one silently.
- The question names a date when it uses the field's name or label ("by ship date", "order date"), a synonym, or the event the field records ("orders placed", "orders shipped", "customers who signed up"). A dataset with only one date field needs no question.
- The same applies when two declared relationships join the same two datasets (for example a store's manager and the store where an employee works) and the question does not say which one it means.`;

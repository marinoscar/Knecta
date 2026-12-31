# Mixed values in semantic models

**Date:** 2026-12-31. **Status:** built by [#1555](https://github.com/marinoscar/knecta/issues/1555) and [#1556](https://github.com/marinoscar/knecta/issues/1556). This is a design record, not a specification: what was found and how Knecta worked describe it before those changes. How the product behaves today is in [SEMANTIC-MODELS.md](../specs/SEMANTIC-MODELS.md#field-instructions-1556).

## Recommendation

Bad data should be fixed at its source, not in the semantic model. Until it is fixed, the semantic agent should notice the pattern and write one short instruction on the field, so the Data Agent knows to be careful.

The model does not hold a list of value synonyms. Such a list is hard to keep complete, impossible for a field with millions of values, and hides a problem that belongs to the data owner.

The missing piece was that the semantic agent could not write an instruction on a field, only on a table.

## What we found

The same meaning is often stored in several forms, and the generated description caught it only some of the time. The examples are from the Casa Alameda [test data set](https://github.com/marinoscar/casa-alameda), where the flaws are there on purpose ([answer key](https://github.com/marinoscar/casa-alameda/blob/main/docs/ANSWER-KEY.md)).

| Field | Samples in the model | Generated description | Result |
|---|---|---|---|
| `suppliers.country` | United States, Costa Rica, Italy, US, USA | "The United States is recorded as United States, US, or USA." | Caught |
| `parcels.carrier` | Union Ground, Rapid Parcel, Express Couriers, Union Grnd, RAPID | "...including variants such as Union Ground and Union Grnd." | Caught |
| `employees.job_title` | Barista, Barista - PT, barista, Shift Lead, Shift Supervisor | "Some titles appear with different capitalization..." | Partly: misses that Shift Supervisor means Shift Lead |
| `customers.state` | TX, FL, CA, NY, GA | "Two-letter U.S. state code recorded for the customer." | Wrong: the column also holds full names and lower case |

`customers.state` is the important one. The column has 66 different values, but the AI saw only the five most frequent, and all five were clean codes. The description told the Data Agent something untrue.

A mixed column can also hide a second problem. In `suppliers`, the rows with US and USA are duplicates of two other suppliers. Counting every form gives 9 suppliers in the United States; the right answer is 7.

## How it worked before

- Ossie has the right place: `ai_context.instructions` is a standard property of a field, so other tools can read it too. Ossie has no standard field for sample values yet; Knecta keeps them in its own extension.
- The Data Agent already read it: a field's `ai_context` is part of the dataset text in its prompt.
- The semantic agent did not write it: its answer had an instruction for each table, none for a field. In a model of Casa Alameda, 0 of 529 fields had one.
- It was not asked to look for one meaning stored in several forms.
- It saw too little: at most five values of a column, and only when the profiled rows held 50 different values or fewer.
- On Snowflake it often saw nothing: text columns declared longer than 500 characters were skipped, and an ordinary Snowflake text column reports over 16 million. In one Snowflake model, all 740 text fields had no samples.

## The change

1. **Look for the pattern:** codes and names, upper and lower case, abbreviations, spelling variants.
2. **Write a short field instruction**, of one or two sentences: the problem exists, an example, what to do. No full list of values.
3. **Show it more values:** up to 50 for a column with few different values. The model still stores five.
4. **Fix the Snowflake limit:** judge a column by its actual values, not its declared length.

Example:

```yaml
name: country
label: Supplier Country
description: Country recorded for the supplier.
ai_context:
  synonyms:
    - supplier country
    - vendor country
  instructions: >-
    The same country is stored in several forms, for example United States, US
    and USA. Check the stored values and include every form of the country
    asked for.
```

Other fields would read:

| Field | Instruction |
|---|---|
| `customers.state` | States are stored as codes and as full names, in upper and lower case. Match every form of the state, and group by one form. |
| `parcels.carrier` | Some carriers appear under a short and a full name, for example Union Grnd and Union Ground. Treat them as one carrier. |
| `employees.job_title` | Titles differ in capitals and wording, for example Barista and barista. Compare without case and group similar titles. |

A column with clean values gets no instruction.

## Options not chosen

**Value synonyms:** a list of equivalent values per field, approved by a person and applied by code. Not chosen, for the reasons in the recommendation.

## Limits

- An instruction is advice, not a guarantee. The AI can still miss a form, and the number would then be too low. Only clean data removes that risk.
- Rare forms can be missed: generation reads about 1,000 rows of a table.
- Columns with more than 50 different values in those rows are not checked. A person can add an instruction by hand. (`customers.state` has 66 values in the whole table; it is covered only when the sample holds 50 or fewer.)
- Instructions go out of date: after the data is fixed, regenerate the table or remove the instruction.
- Duplicates need their own fix.

## How to test it

Regenerate the Casa Alameda model and check:

- the four fields above each get a correct instruction;
- clean columns such as `calendar.month_name` get none;
- "How many customers do we have in Texas?" counts codes and full names, before and after.

Not run yet: a regeneration spends model tokens. The Data Agent's behaviour with mixed values is not measured.

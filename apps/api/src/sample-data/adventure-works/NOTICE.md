# Notice

This kit uses the Adventure Works sample of Microsoft SQL Server Samples, Copyright (c) Microsoft Corporation, under the MIT License.

- **Source:** <https://github.com/microsoft/sql-server-samples>, folder `samples/databases/adventure-works/oltp-install-script`
- **Commit:** `b062f2c734cf77257c3d1f41860f7e7d857cd1a7`, 20 February 2023
- **Files:** the 13 CSV files listed in `lib/tables.mjs`, with their SHA-256. They are not in this repository: `build-sql.mjs` downloads them.

## What is changed

The values are those of the source, apart from these changes, which `build-sql.mjs` makes when it writes the SQL file:

- 13 of the tables are loaded, for PostgreSQL, all in the schema `main`, with the table and column names that `semantic-model.yaml` uses.
- Two computed columns are left out: the sales order number and the line total.
- Dates lose their time of day. The order status is text.
- Row identifiers (`rowguid`) lose their braces and are in lower case. Culture codes lose the spaces that pad them.
- An empty value is NULL.
- Foreign keys are only those between the 13 tables.

The sample is fictitious: its companies, people, email addresses and orders are not real.

## Licence of the sample

```text
Microsoft SQL Server Sample Code

Copyright (c) Microsoft Corporation

All rights reserved.

MIT License.

Permission is hereby granted, free of charge, to any person obtaining a copy
 of this software and associated documentation files (the "Software"), to deal
 in the Software without restriction, including without limitation the rights
 to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 copies of the Software, and to permit persons to whom the Software is
 furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
 all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
 THE SOFTWARE.

```

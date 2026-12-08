- I want my Data Generator Agent work parallely on Heavy tasks like different scenarios

## Scenario - 1

- When requirement is to create multiple tables. example creatig 4-5 tables user, product, billing, customer, sales. what we do is we spawn multiple sub agenet with project_id, version, table name and schema details that work individually on each table. we will use a merger that safely merges parllel agent data into one without missing rows, column.

## Scenario - 2

- Requirement is to much of rows. Imagine creating 10K rows for a table. We take batch size like 10 batches of size 1K it takes same project_id, version and schema, batch start and end (like 1-1k, 1001 - 2k, 2001 -3k) so parallel agent create data so they dont overlap. we will use a merger that safely merges parllel agent data into one without missing rows, column.

## Scenario - 3

-if requirement has multiple columns so divide column sizes like if need to generate 200+ columns we split into 50,50,50,50 columns with order and paralel agent recieves porject, version, schema context, order, column range (1-50, 51-100 so on) with column names and at the end we will use a merger that safely merges parllel agent data into one without missing rows, column order.

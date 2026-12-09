- Now I wanna add a ETL feature where we create ETL Agent that can take any project and related version folder and load data to target.
- SQL Agent first check the target if it has schema created or not empty it first plans to create a schema, continue work on insertions.
- ETL Agent work is handle this whole process by creating batch data and sending to queues. see if any failures, retry failures, quality checks in source and target data. If any mismatch work on the missing part.
- All work is done by having tool calling.
- Also feature that takes user db crednetails like connection string or other relevant data that we use for target.
- each project has export button and individual versions also have export button.
- Project export button exports latest version. and indivudal version export button just exports that current version folder.

- Maintain relationships, data types in target as it can have different format based on data base currently support sql, postgresql as we will demo in postgresql.

- in ui user will paste the project level connection string. if want can reuse already pasted connection string form different porject just we will create new data base form link.

Before inserting a large volume of records (e.g., X million records), the agent should check whether the target database has sufficient storage capacity to handle the insert.

The agent should retrieve the current database storage usage, available storage capacity, and estimate how much additional space the incoming records will require.

Based on these metrics, it should determine whether the insert can safely proceed or whether it should be rejected due to insufficient capacity.

I want to use deterministic tools for each database provider rather than relying on the LLM to calculate storage capacity or execute arbitrary queries.

Initially, we will support:

- SQL Server

- Oracle SQL

- PostgreSQL

Each provider will have its own set of tools to retrieve database size, available storage, and other relevant capacity metrics.

Our agent/orchestrator will:

Understand the user's request and identify the target database.

Identify the database provider using the connection string and available connection metadata.

Select the appropriate deterministic tools for that provider.

Retrieve the required storage metrics.

Estimate the storage required for the incoming records.

Compare the estimated requirement against the available capacity.

Return a clear decision: whether the insert is safe, needs a warning, or should be rejected.

Key Design Principle

The LLM should handle understanding, planning, and tool selection. All database inspection, storage calculations, and capacity validation should be handled by deterministic code.

This keeps the implementation predictable, reliable, and extensible when we add support for more database providers in the future.

END Goal
Agent can able answer the space related questions with resoect to database like "does databse has space to insert this records ?" it should respond clauclating approx current data size and fetch database spcae if required 10MB and dataabase has 20MB we agent takes infirmation and asnwer accordngly and inserts and if not it responds with clear way saying required storage is not available"

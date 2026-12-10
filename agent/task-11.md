- If user asks by what is the cpacity SQL AGent can perfom below work
  SQL AGent: Database Capacity Check Before Insert

Before inserting X records, the agent should:

- Estimate the expected database storage required.
- Retrieve the database's current available storage capacity.
- Display Expected Storage vs. Actual Available Storage.
- Validate whether sufficient capacity exists before proceeding.
- If capacity is insufficient, prevent the insertion and return a clear error message indicating the storage shortfall.
- If I wanna replicate schema from connection string it can automaticlaly fetch schema from a selecetd db.

## scenario

DB conection url has a production or stage database. when i ask agent take schema reference from it will read the schema design and build context so when our agent can build synthetci data and when try to export it will create new databse for test-data with replicating actuak schema

- I want simple Agent orchaestration as we have 2 agent task.

1.  User input goes to guardrail for prompt injections, PIIs
2.  After it goes to a research agent that creates details shcema about each column, data type, acceptable pattern or criteria and get user required approx rows. as schema can have multiple tables, relations focus on relations like primary key, foreign_keys, etc
3.  With generated detailed schema and approx rows we divide into batches so agent plans accordingly instead of overwhelming the task.
4.  imagine user want 10K records we plan and divide into batches which agent can handle to generate imagine approx 1k records so then make it batch of 10 and make sure records and cells it follows column rules, relations ships.
5.  before working it first create a folder inside data folder lets say each project one folder like `project-123` and first research agent created detailed schema is stored in root of this folder.
6.  orchaestrator can delegate work to generator agent can read schema from root folder and batch size and start generating data and save each table in one file in same project folder.
7.  maintain versioning of data like in below structure so when we want another version or change we can start from ne wversion like v2 and also maintain version level schema if any updates we can work accordingly

```
data
   project-123
        |_ schema.json
        |_v1
            |_user.csv
            |_subscription.csv
```

8. generator agent after generating data in csv format if speciifc table file is not there create one with column names and add data in csv. so next agent when comes to the files and sees existing data is just appends data.

9. currently we are using langchian and langrpah as we have mix of sequenctial and parallel flow.

```
                                                                        -> [Data Generator (taking project name, version, schema)]
 User Request -> Guardrail -> Research Agent -> [Plan] -> [Parallel FLow] |
                                                                        -> [Data Generator (taking project name, version, schema)]

```

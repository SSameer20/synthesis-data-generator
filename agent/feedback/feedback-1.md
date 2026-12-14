- The result is good but some flaws in implememtiong the @task-16.md as the agent is working fine but it is npt able to call tools properly.
  when explicit;ly asked for schema deisgn it not triggered the schema design/mermaid tool.

```
project_management.sql
I want a schema design
Dec 14, 12:47 PM
This schema defines a multi-tenant project management system. Tenants own subscriptions and projects, while users can be members of tenants with specific roles.

4 steps, 3,711 tokens, 37.5 s
Dec 14, 12:47 PM
give schema design
Dec 14, 12:47 PM
The schema defines a multi-tenant project management system with tenants, users, and their relationships.

3 steps, 3,460 tokens, 33.4 s
```

- other tasks it fine working

- Are we passing chat history to every request ? to main context I feel not if not please keep a compact versio of chat after evvery 2-3 requests so we use the direct compact summary as context to new request that works as a chat history.

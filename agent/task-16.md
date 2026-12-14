# Task: Add Dynamic Thinking Control to Ollama Adapter

## Objective

Update the Ollama adapter to decide whether a request requires reasoning before sending it to the model.

Use the `think` parameter to control reasoning:

- `think: false` by default.
- `think: true` only for complex tasks that require deeper reasoning.

## Requirements

1. Analyze the incoming request before invoking the Ollama model.
2. Determine whether the task requires complex reasoning.
3. If reasoning is required, send `think: true`.
4. Otherwise, send `think: false`.
5. Pass the selected `think` value to the Ollama API.
6. Keep this logic inside the Ollama adapter so the rest of the agent workflow does not need provider-specific logic.

## Examples

| Task                                | Think   |
| ----------------------------------- | ------- |
| List database tables                | `false` |
| Retrieve database schema            | `false` |
| Generate simple SQL                 | `false` |
| Estimate database storage capacity  | `false` |
| Optimize a complex SQL query        | `true`  |
| Analyze a database failure          | `true`  |
| Perform complex root-cause analysis | `true`  |

## Expected Behavior

The adapter should intelligently select the thinking mode for every request, rather than enabling reasoning for all requests.

**Default:** `think: false`

**Enable selectively:** `think: true` for complex reasoning tasks.

## Important

- Use the boolean values `true` and `false`, not `low`, `medium`, or `high`.
- Avoid unnecessary reasoning overhead for simple database operations.
- Ensure the selected value is passed correctly to the configured Ollama model.

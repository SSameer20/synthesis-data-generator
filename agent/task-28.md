## Integrations

- Add Integration section inside the settings page.
- We are adding a Integration layer which our application can use first one if gmail integrations.

- currently we store data credentails inside the folder as we are internla and hosting server.

- use integrations.json folder each integration we store the auth credentails liek tokes which can help us to authenticate.

- flow is simple

```
user clikc on integration of. tool (gmail for now) and toggle to enale it and it check if credenatisl availble else it asks to authenticate and on clik opens the authntication page and authenticate and sstores the token inside the user.json folder with tool anme and token and meta data and we use their mcps to work smoothly.


example data inside user.json
{
  "mcpServers": {
    "atlassian-mcp": {
      "url": "https://mcp.atlassian.com/v2/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_API_KEY_HERE"
      }
    }
  }
}
```

- We need Gmail, Jira integrations for now

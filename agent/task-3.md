- Light theme only
- redesign the generate page with reference design `assets/chat-generate-interface.png`
- redesign sidebar with reference design `assets/chat-sidebar.png`
- redesign the logs preview `assets/sample-logo-preview.png` if needed reformat the logs information so we have more data, timestamps, tokens, if tool call with names and parameters. make it clean deisgn.
- setting page that takes provider (openai | gemini) and paste the api_key in the settings which will use instead of server api.
- save it inside server api.config where we use it in runtime pure demo model.
- in the chat inout section user can just use @ and tag any project if wanna work on that speciifc project else we will create new project by deafult no need to show in ui as currently we are doing to sleect project.

- make attachment dynamic by writing `@` trigger the project pop up so user can select specific project.

- also add + button in teh left side of input bar so on clik user can addd files such as schemas in diffefent formats like json, csv, excel, txt, pdf whcih we will extract and pass as input.

- maintain conversation user, chat, tools so we can render everything on screen and also maintain conversation history. in json format currently data stores purely on server side we will create a file conversation.json which has all conversations, time, and render accordingly.
- when empty state it automatically creates new conversation and shows chat there.

```
Flow

New Chat (/) -> users inputs something -> creates new conversations -> shows (/<conversation-id>) -> renders data from conversation history maontaing metadata and all oteh required details
```

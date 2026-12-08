- add project rename feature only unique names check all folder if proejct name already present if not save it else show issue and disable the save button in this case.
- now I want new logs feature where we log every agent log on logs file in each project. time what its doing, tool calls and all required data.

- small feature first rewrite the user-inout in simple and our system understandble format kind of query rewriting so vague user queries, spelling mistakes and other are resolved.

- add interupts if required like human input/clarifications needed ask for it so maintain a state internally project wise just dont render it in ui. which has context, and after certain limit we compact the context and use latest context as project conversation context alogn with schema if created. we should not ignore user given columns if given n number of tables and x columns generate accordingly never ignore any column name until unless column is optional in that case give empty value or null if accepted.

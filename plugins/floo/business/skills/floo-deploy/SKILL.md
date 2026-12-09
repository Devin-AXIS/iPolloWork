---
name: floo-deploy
description: Create, deploy, and operate a production web app on Floo through the Floo MCP server, then verify deploy status and logs before reporting.
disable-model-invocation: false
---

# Deploy and Operate on Floo

Use this skill when the user wants an app created, deployed, or checked on Floo.

1. Confirm the target app, project, and environment from the request or the current workspace before calling any Floo tool.
2. Use the Floo MCP tools to create the app if it does not exist yet, then deploy the current project. Floo provides hosting, Postgres, auth, scheduled jobs, and storage for the app.
3. For data work, use the Floo tools for the app's managed Postgres, environment variables and secrets, scheduled jobs, and file storage instead of inventing a separate backend.
4. After a deploy, re-read the deploy status and recent logs. Report the live URL and the final deploy state, not just that a deploy was started.
5. Require explicit user confirmation before destructive operations such as deleting an app, dropping data, or overwriting production secrets. A request to inspect is not confirmation to write.

Authentication is OAuth, or a Floo API key sent as `Authorization: Bearer` (the `FLOO_KEY` environment variable). Never print the key or store it in the workspace or logs.

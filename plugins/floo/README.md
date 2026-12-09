# Floo

New native DSH bundle for Floo. Install its .tgz through iPolloWork Market or the native DSH Plugin Manager. Choose a registered workspace before opening the workbench. The plugin connects the workbench's agent teams to Floo through the Floo remote MCP server (`https://api.getfloo.com/mcp`, Streamable HTTP): agents can create and deploy apps, check deploy status and logs, and work with Floo managed Postgres, auth, scheduled jobs, and storage across the server's 40 tools. Credentials use OAuth or a Floo API key (`FLOO_KEY`, sent as a Bearer token) through the native Host credential store. Disable/uninstall releases tools, Skills, routes and child services while retaining data.

Build with `npm run build`; run `npm run check` and `npm run pack:check` before packaging. Floo docs: https://getfloo.com/docs/guides/mcp

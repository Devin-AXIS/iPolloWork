# Douyin Operations

On supported desktop builds, the workbench can read posts, visible metrics and comments and search posts using the selected account's browser. Results return to the workbench. Older builds use the existing AI conversation for browser reads. For browser publishing and comments, confirm the account and content in the conversation before the action proceeds.

Native DSH bundle migrated from `douyin-ops` 0.2.22. Install its .tgz through iPolloWork Market or the native DSH Plugin Manager. Choose a registered workspace before opening the workbench. Credentials use the native Host credential store; existing local business data is retained. Disable/uninstall releases tools, Skills, routes and child services while retaining data.

In iPolloWork Desktop with account login support, choose Add by QR code. After scanning, the workbench checks the Douyin ID on the signed-in profile page and refreshes the account status. Use Check login to verify an existing account.

AI actions run in the background using the workspace's native model setup. The workbench shows the latest task status. Select **View conversation** to see the result or handle a confirmation. The conversation opens with a short task description.

Build with `npm run build`. Run `npm run check` and `npm run pack:check` before packaging. See the repository migration inventory for capability-specific verification and limitations.

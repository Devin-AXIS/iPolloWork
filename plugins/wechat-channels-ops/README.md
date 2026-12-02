# WeChat Channels Operations

Native DSH bundle migrated from `wechat-channels-ops` 0.1.16. Install its .tgz through iPolloWork Market or the native DSH Plugin Manager. Choose a registered workspace before opening the workbench. Credentials use the native Host credential store; existing local business data is retained. Disable/uninstall releases tools, Skills, routes and child services while retaining data.

In Account settings, select **Sign in to WeChat Channels**, scan the QR code in iPolloWork, and confirm on your phone. The workbench verifies the account on the official dashboard and shows it as signed in. On supported Windows desktop builds, the **Posts**, **Data** and **Comments** tabs read the selected account's existing WebView2 profile and show when the last successful sync finished. The Comments tab scopes the result to the selected post, including a verified empty result. Confirm the account and content in the native session before publishing or replying. **Open built-in dashboard** in Account settings remains available for manual use, with WebView2 on Windows and WKWebView on macOS 14 or later.

Use **New local account** to save account details and prepare offline drafts.

AI actions run in the background using the workspace's native model setup. The workbench shows the latest task status. Select **View conversation** to see the result or handle a confirmation. The conversation opens with a short task description.

The task history offers a new attempt for a verified pre-submission failure or interruption. The original account and task content stay attached, with a fresh native confirmation before sending. **Verify publication result** checks the selected account's works for a known work ID or a unique exact match during the recorded submission window. Tasks with inconclusive evidence remain awaiting verification.

Build with `npm run build`. Run `npm run check` and `npm run pack:check` before packaging. See the repository migration inventory for capability-specific verification and limitations.

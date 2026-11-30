# WeChat Channels Operations

Native DSH bundle migrated from `wechat-channels-ops` 0.1.16. Install its .tgz through iPolloWork Market or the native DSH Plugin Manager. Choose a registered workspace before opening the workbench. Credentials use the native Host credential store; existing local business data is retained. Disable/uninstall releases tools, Skills, routes and child services while retaining data.

In Account settings, select **Sign in to WeChat Channels**, scan the QR code in iPolloWork, and confirm on your phone. The workbench verifies the account on the official dashboard and shows it as signed in. Select **Open built-in dashboard** on that account to reuse its session for publishing and managing comments. The desktop window uses WebView2 on Windows and WKWebView on macOS 14 or later, with a separate persistent browser profile for each account.

Use **New local account** to save account details and prepare offline drafts.

AI actions run in the background using the workspace's native model setup. The workbench shows the latest task status. Select **View conversation** to see the result or handle a confirmation. The conversation opens with a short task description.

Build with `npm run build`. Run `npm run check` and `npm run pack:check` before packaging. See the repository migration inventory for capability-specific verification and limitations.

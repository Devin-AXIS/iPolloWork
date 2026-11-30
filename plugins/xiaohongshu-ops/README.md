# Xiaohongshu Operations

Native DSH bundle migrated from `xiaohongshu-ops` 0.4.21. Install its .tgz through iPolloWork Market or the native DSH Plugin Manager. Choose a registered workspace before opening the workbench. Credentials use the native Host credential store; existing local business data is retained. Disable/uninstall releases tools, Skills, routes and child services while retaining data.

In iPolloWork Desktop with account login support, choose **Add account** and scan the official Xiaohongshu QR code. The workbench reads the nickname and Xiaohongshu ID visible on the signed-in Creator Service Platform and saves the binding. Use **Account management** to check an existing sign-in, scan again, or edit content settings. Environments without the desktop login bridge retain manual account entry.

Build with `npm run build`. Run `npm run check` and `npm run pack:check` before packaging. See the repository migration inventory for capability-specific verification and limitations.

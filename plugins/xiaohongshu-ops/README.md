# Xiaohongshu Operations

**Sync data** uses the selected account's existing desktop browser login to read visible cumulative metrics. Metrics absent from the platform page remain unknown.

Supported iPolloWork Desktop versions let the workbench search for posts, sync works and metrics, and run approved publish and comment jobs. Search and sync read visible pages in the selected account's browser and save the results to the workbench. Publishing and commenting submit saved content after DSH approval. An unclear receipt is recorded for reconciliation. The workbench still offers **Search on the website** and **Open Creator Center**, including on older versions or standalone DSH without the executor. A draft with an unclaimed publish job can be edited after cancelling that job from the workbench.

Native DSH bundle migrated from `xiaohongshu-ops` 0.4.21. Install its .tgz through iPolloWork Market or the native DSH Plugin Manager. Choose a registered workspace before opening the workbench. Credentials use the native Host credential store; existing local business data is retained. Disable/uninstall releases tools, Skills, routes and child services while retaining data.

In iPolloWork Desktop with account login support, choose **Add account** and scan the official Xiaohongshu QR code. The workbench reads the nickname and Xiaohongshu ID visible on the signed-in Creator Service Platform and saves the binding. Use **Account management** to check an existing sign-in, scan again, or edit content settings. Environments without the desktop login bridge retain manual account entry.

The workbench includes **Publish**, **Works**, **Data**, **Comments**, **Search**, and **Tasks**. Works shows synced platform notes and posts published from the workbench. Search includes filtering and comment drafting. On iPolloWork Desktop versions that support inbox sync, **Comments** can read comments received on the selected account's works and open host confirmation for a composed reply. The page also shows pending reply reviews and interaction history. Tasks shows execution status and links to related drafts or verified publishing results for the selected account.

Build with `npm run build`. Run `npm run check` and `npm run pack:check` before packaging. See the repository migration inventory for capability-specific verification and limitations.

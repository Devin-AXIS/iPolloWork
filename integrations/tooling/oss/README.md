# Website release mirrors

English | [中文](README.zh.md)

`ipollo-publish.yml` stages every GitHub release asset in both existing website
buckets before advancing GitHub Latest. It verifies each uploaded object's public
bytes against GitHub's SHA-256 and size, then publishes the website pointer only
after the public release passes its existing update-feed checks.

| Bucket | Region | Website |
| --- | --- | --- |
| `ipollo-official-site-sg` | `ap-southeast-1` | `https://ipollo.ai` |
| `ipollo-official-site-cn` | `cn-beijing` | `https://work.ipollo.net` |

Configure `IPOLLO_OSS_ACCESS_KEY_ID` and `IPOLLO_OSS_ACCESS_KEY_SECRET` as repository
Actions secrets or secrets in the existing `release-mirror` environment. Use a RAM
identity limited to `oss:GetObject`, `oss:PutObject`, `oss:DeleteObject`,
`oss:AbortMultipartUpload`, and `oss:ListParts` on these two buckets' `downloads/*`
and `data/desktop-downloads.json` objects. The buckets must retain their existing
public-download policy. [ram-policy.json](ram-policy.json) provides the scoped
policy. No credentials belong in this directory or the website.

Assets are stored under `downloads/v<version>/<asset-set-sha256-prefix>/` with their
original filenames. The 16-character revision covers every asset name, byte size,
and SHA-256, so rebuilding one version cannot reuse an older immutable URL.
`data/desktop-downloads.json` is published last with `Cache-Control: no-store`.
Both regions must pass staging before either pointer is activated. A failed
activation restores changed pointers; a failed official publication restores the
previous GitHub Latest. Restoration failures fail the workflow visibly.

`release-mirror.yml` also archives releases published or edited manually. It accepts
only public numeric stable releases and updates website pointers only for the
current GitHub Latest. While a manually published Latest is being mirrored, a
`syncing` pointer sends website downloads to GitHub's Latest aliases. Historical
release edits cannot downgrade the pointers. GitHub-token publication does not
trigger another release workflow, so normal publication calls the mirror tool
directly. All three release writers share the `ipollo-publish` concurrency lock.
OSS does not support conditional PutObject, so these workflows must remain the
only automated pointer writers. Ordinary website deployments exclude the pointer.

To seed or retry an existing release after this workflow reaches main:

```sh
gh workflow run release-mirror.yml --ref main -f release_tag=v1.0.23
```

Select the current release tag rather than maintaining a pinned version in website
source. For a normal new release use `ipollo-publish.yml` as before. The website's
single button selects Windows x64, Mac arm64/x64 or Linux x64 and opens the
same-origin resolver. That resolver requests the live pointer on every click,
checks the matching OSS object with HEAD and its byte size, and uses GitHub Latest
when the pointer/file is missing, invalid, syncing or timed out. A download already
in progress cannot be automatically retried by static-page JavaScript; the resolver
also offers a backup link. The installed application's update feed is unchanged.

CI installs this locked transport with `npm ci --ignore-scripts` in this directory.
It is not a desktop runtime dependency. Keep old versioned directories available.

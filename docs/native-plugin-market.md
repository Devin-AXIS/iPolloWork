# Native DSH plugin market

Build a candidate from the curated iPolloWork catalog and its bundled archives with the pinned DSH source and Node.js installed. The command checks the archive checksums, package identities and DSH version requirements. The resulting format-1 index lists product bundles and points each exact version to a read-only npm registry. DSH itself provides the session-title bundle.

```powershell
npm run package:native-market -- dist/native-market-candidate --base http://127.0.0.1:18482/
npm run preview:native-market -- dist/native-market-candidate --port 18482
```

Use a fresh output directory for each build. In a disposable DSH profile, enable **Custom plugin indexes**, open **Plugins → Discover → Add index source**, and enter `http://127.0.0.1:18482/index.json`. Confirm the package name, version and registry in the DSH install dialog. DSH handles build-script approvals and activation. Dependencies outside the iPolloWork catalog resolve through the public npm registry.

The snapshot contains `index.json`, npm metadata and the byte-identical archives. For a release, regenerate it with the approved HTTPS base URL and make that base route to the read-only server behind TLS. The server binds to loopback and serves paths under the configured base. Keep the approved snapshot immutable while it is discoverable, including archives used by existing profiles. Building and previewing a snapshot are local operations.

The index supplies the registry for each installation. For profiles that also manage these packages after restart, set `plugin-manager.config.registry` to the same `registry/` URL in the native profile patch. The pinned Plugin Manager uses its configured registry for package operations such as removal after restart.

```yaml
- id: plugin-manager
  config:
    registry: http://127.0.0.1:18482/registry/
```

The catalog explains requirements for optional cloud, desktop and third-party features. Decision Intelligence supports local workspace reports and standalone HTML export. Existing cloud reports use iPolloWork App Data. Sharing online requires iPolloWork publishing access. Media and Short Video Studios use the DSH workspace for local assets and task history. Cloud generation and server-side recovery use the iPolloWork Service Center.

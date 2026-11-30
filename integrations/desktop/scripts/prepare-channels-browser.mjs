import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import extractZip from 'extract-zip'
import sharp from 'sharp'
import { packIco } from './render-tray-icon.ts'

const source = fileURLToPath(new URL('../native/wechat-channels-browser/', import.meta.url))
const sdkVersion = '1.0.4370.26'
const sdkSha256 = '1c0dacac84b70109b3fd42f90c53a0ba942abc3a87590d7a4e0ccd86e4a06cf4'

export async function prepareChannelsBrowser(destination, cache, platform, arch) {
  if (platform !== 'win32' && platform !== 'darwin') return
  if (platform !== process.platform) throw new Error('Build the video account browser on its target operating system')
  await mkdir(destination, { recursive: true })
  await copyFile(join(source, 'identity.js'), join(destination, 'identity.js'))
  if (platform === 'darwin') {
    const bundle = join(destination, 'ChannelsBrowser.app', 'Contents')
    const program = join(bundle, 'MacOS', 'ChannelsBrowser')
    await mkdir(join(bundle, 'MacOS'), { recursive: true })
    await writeFile(join(bundle, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>ai.ipollowork.channels-browser</string>
<key>CFBundleName</key><string>iPolloWork Channels Browser</string>
<key>CFBundleExecutable</key><string>ChannelsBrowser</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>LSUIElement</key><true/>
</dict></plist>`)
    execFileSync('xcrun', ['swiftc', '-swift-version', '5', '-parse-as-library', '-target',
      (arch === 'arm64' ? 'arm64' : 'x86_64') + '-apple-macos13.0', '-framework', 'AppKit', '-framework', 'WebKit',
      join(source, 'ChannelsBrowser.swift'), '-o', program], { stdio: 'inherit' })
    return
  }
  if (arch !== 'x64') throw new Error('The Windows video account browser currently builds for x64')
  await mkdir(cache, { recursive: true })
  const filename = `microsoft.web.webview2.${sdkVersion}.nupkg`
  const archive = join(cache, filename)
  let bytes = await readFile(archive).catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
  const cached = bytes !== undefined
  if (!bytes) {
    const response = await fetch(`https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/${sdkVersion}/${filename}`,
      { signal: AbortSignal.timeout(45_000) })
    if (!response.ok) throw new Error('Unable to download the pinned Microsoft WebView2 SDK')
    bytes = Buffer.from(await response.arrayBuffer())
  }
  if (createHash('sha256').update(bytes).digest('hex') !== sdkSha256) throw new Error('Microsoft WebView2 SDK checksum mismatch')
  if (!cached) await writeFile(archive, bytes)
  const sdk = await mkdtemp(join(cache, 'webview2-'))
  try {
    await extractZip(archive, { dir: sdk })
    const core = join(sdk, 'lib', 'net462', 'Microsoft.Web.WebView2.Core.dll')
    const forms = join(sdk, 'lib', 'net462', 'Microsoft.Web.WebView2.WinForms.dll')
    const icon = join(sdk, 'ipollowork.ico')
    const artwork = fileURLToPath(new URL('../resources/icon-windows.png', import.meta.url))
    const entries = await Promise.all([16, 20, 24, 32, 48, 64, 128, 256].map(async size => ({
      size, png: await sharp(artwork).resize(size, size).png().toBuffer(),
    })))
    await Promise.all([
      writeFile(icon, packIco(entries)),
      copyFile(core, join(destination, 'Microsoft.Web.WebView2.Core.dll')),
      copyFile(forms, join(destination, 'Microsoft.Web.WebView2.WinForms.dll')),
      copyFile(join(sdk, 'runtimes', 'win-x64', 'native', 'WebView2Loader.dll'), join(destination, 'WebView2Loader.dll')),
      copyFile(join(sdk, 'LICENSE.txt'), join(destination, 'WebView2-LICENSE.txt')),
    ])
    const compiler = join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
    execFileSync(compiler, ['/nologo', '/target:winexe', '/platform:x64', '/codepage:65001',
      '/win32icon:' + icon,
      '/out:' + join(destination, 'ChannelsBrowser.exe'), '/r:System.dll', '/r:System.Core.dll',
      '/r:System.Drawing.dll', '/r:System.Windows.Forms.dll', '/r:' + core, '/r:' + forms, join(source, 'ChannelsBrowser.cs')],
    { windowsHide: true, stdio: 'inherit' })
  } finally {
    await rm(sdk, { recursive: true, force: true })
  }
}

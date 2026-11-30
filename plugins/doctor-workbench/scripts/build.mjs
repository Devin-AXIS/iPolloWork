import { build } from 'esbuild';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
await mkdir('dist', { recursive: true });
await build({ entryPoints: ['src/host.ts'], outfile: 'dist/host.js', bundle: true, platform: 'node', format: 'esm', target: 'node24', external: ['@deepseek-ai/*', 'pdfjs-dist/*'] });
const result = await build({ entryPoints: ['src/client.tsx'], outfile: 'dist/browser.cjs', bundle: true, platform: 'browser', format: 'cjs', target: 'es2022', nodePaths: ['node_modules'], external: ['react', 'react-dom', 'react/jsx-runtime', '@deepseek-ai/*'], write: false });
const js = result.outputFiles.find(f => f.path.endsWith('.cjs'));
const css = result.outputFiles.find(f => f.path.endsWith('.css'));
if (!js || !css) throw Error('Missing client output');
await writeFile('dist/client.css', css.contents);
await writeFile('dist/client.js', `window.__ModuleLoader__.load({id:'@local/doctor-workbench',factory(require){const module={exports:{}};const exports=module.exports;\n${js.text}\nconst original=module.exports.apply; return {...module.exports,apply:function(ctx){ctx.effect(()=>{const s=document.createElement('style');s.dataset.ipolloMedical='1';s.textContent=${JSON.stringify(css.text)};document.head.appendChild(s);return()=>s.remove();});return original(ctx);}};}});\n`);
// Keep bundled third-party licenses together with the package.
const notices = ['Native runtime and UI packages are supplied by DSH. Existing public lookup tools retain their original package identity.'];
for (const name of ['fflate', 'lucide-react', 'saxes', 'xmlchars']) {
  const path = name === 'saxes' ? 'licenses/saxes.txt' : 'node_modules/' + name + '/LICENSE';
  notices.push(`\n${name}\n${await readFile(path, 'utf8')}`);
}
notices.push('\npdfjs-dist is a declared Apache-2.0 runtime dependency; its distribution retains its LICENSE and notices.');
await writeFile('NOTICE.txt', notices.join('\n'));
console.log('Built native medical Host, Client and reversible theme styles');

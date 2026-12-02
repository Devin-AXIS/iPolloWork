import test from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {EventEmitter} from 'node:events'
import {buildSync} from 'esbuild'

test('Electron XHS worker explicitly starts as Node, with a separate process and no desktop IPC', async () => {
  const require=createRequire(import.meta.url)
  const url=new URL('../../xiaohongshu-ops/business/service/workbench.mjs',import.meta.url)
  const fixture=await mkdtemp(join(tmpdir(),'ipollo-xhs-process-'))
  const fixtureModule=pathToFileURL(join(fixture,'business/service/workbench.mjs'))
  const calls=[]
  const child=Object.assign(new EventEmitter(),{
    pid:1234,exitCode:null,stdout:new EventEmitter(),stderr:new EventEmitter(),
    stdin:Object.assign(new EventEmitter(),{writable:true,end(){child.exitCode=0;child.emit('exit',0,null)}}),
    kill(){},
  })
  const priorElectron=Object.getOwnPropertyDescriptor(process.versions,'electron'),priorFetch=globalThis.fetch
  let service
  try {
    // This test owns a packaged worker fixture; dependency installation is a separate operation.
    await mkdir(join(fixture,'business/runtime/dist'),{recursive:true})
    await writeFile(join(fixture,'business/runtime/dist/server.mjs'),'// Captured by the spawn fixture, never executed.\n')
    await writeFile(join(fixture,'business/runtime/package.json'),'{"type":"module"}\n')
    await mkdir(join(fixture,'business/runtime/public'),{recursive:true})
    await writeFile(join(fixture,'business/runtime/public/app.js'),'')
    await writeFile(join(fixture,'business/runtime/public/app.css'),'')
    const binary=`sharp-${process.platform}-${process.arch}`
    const vendor=join(fixture,'business/runtime/vendor/@img',binary,'lib')
    await mkdir(vendor,{recursive:true})
    await writeFile(join(vendor,binary+'.node'),'native binary fixture')
    const code=buildSync({entryPoints:[fileURLToPath(url)],bundle:true,platform:'node',format:'cjs',packages:'external',write:false,define:{'import.meta.url':JSON.stringify(fixtureModule.href)}}).outputFiles[0].text
    const compiled={exports:{}}
    new Function('require','module','exports',code)(id=>id==='node:child_process'?{spawn:(...args)=>{
      calls.push(args)
      queueMicrotask(()=>child.stdout.emit('data',Buffer.from('IPW_XHS_READY 14979'+String.fromCharCode(10))))
      return child
    }}:require(id),compiled,compiled.exports)
    Object.defineProperty(process.versions,'electron',{value:'desktop-test',configurable:true})
    globalThis.fetch=async()=>{throw Error('The workbench must not probe a preexisting daemon')}
    service=compiled.exports.default({storage:{dataDir:join(fixture,'storage')},plugin:{version:'test'}})
    assert.equal((await service.actions['open-workbench']()).url,'http://127.0.0.1:14979/accounts')
    assert.equal(calls.length,1)
    assert.match(calls[0][1][0],/runtime[/\\]bundle-[a-f0-9]+[/\\]dist[/\\]server\.mjs$/)
    assert.equal(calls[0][2].env.ELECTRON_RUN_AS_NODE,'1')
    assert.equal(calls[0][2].env.XHS_OPS_PORT,'0')
    assert.equal(calls[0][2].env.XHS_OPS_DATA_DIR,join(fixture,'storage'))
    assert.deepEqual(calls[0][2].stdio,['pipe','pipe','pipe'])
    assert.equal(calls[0][2].windowsHide,true)
    service.dispose()
    service=undefined
    assert.equal(calls.length,1)
  } finally {service?.dispose();globalThis.fetch=priorFetch;if(priorElectron)Object.defineProperty(process.versions,'electron',priorElectron);else delete process.versions.electron;await rm(fixture,{recursive:true,force:true})}
})

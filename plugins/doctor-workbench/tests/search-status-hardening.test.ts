import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {WorkbenchStore} from '../src/store.ts';
import {researchSearch} from '../src/research.ts';
import {automaticResearchTurn,researchWritingReady} from '../src/research-report.ts';
import {hfpefQueries,hfpefFollowUpQueries,hfpefDepthQueries} from '../src/hfpef-synthesis.ts';
import { ckdRegulatoryReports } from '../src/ckd-regulatory.ts';
import type {Job,Source} from '../src/types.ts';

const paper=(pmid:string):Omit<Source,'id'>=>({name:`paper ${pmid}`,text:`paper ${pmid} abstract`,sha256:`p${pmid}`,acquired:'abstract',research:{kind:'paper',pmid,nctIds:[]}});
const trial=(id:string):Omit<Source,'id'>=>({name:`trial ${id}`,text:`trial ${id}`,sha256:`t${id}`,acquired:'metadata',research:{kind:'trial',nctIds:[id]}});
async function setup(t: {after:(fn:()=>void|Promise<void>)=>void}) {
 const path=await mkdtemp(join(tmpdir(),'medical-status-'));t.after(()=>rm(path,{recursive:true,force:true}));
 const store=new WorkbenchStore(()=>({id:'w',title:'Fixture',path}));const initial=await store.create({workspaceId:'w',kind:'literature',flow:'conversation',title:'公开医学文献',notes:'公开医学文献',audience:'医生',duration:5,sources:[]});
 const job=await store.update('w',initial.id,j=>{j.phase='running';j.sessionId='s'});return {store,job,signal:new AbortController().signal};
}

test('an already acquired PMID is reused without external lookup',async t=>{
 const {store,job,signal}=await setup(t);await store.addSources('w',job.id,[paper('111')],'s',true);let calls=0;
 const run=researchSearch(store,async()=>{calls++;return {sources:[paper('111')]}});
 const result=await run(job,'s',[{field:'pmid',value:'111'}],signal);
 assert.equal(calls,0);assert.equal(result.results[0].status,'duplicate');assert.deepEqual(result.results[0].sourceIds,['S1']);
 assert.equal((await store.get('w',job.id)).researchAttempts?.at(-1)?.status,'duplicate');
});

test('new retrieval, empty result, provider failure and capacity are distinguishable',async t=>{
 const {store,job,signal}=await setup(t);let calls=0;
 const run=researchSearch(store,async q=>{calls++;if(q.value==='111')return {sources:[paper('111')],total:1};if(q.value==='222')return {sources:[],total:0};if(q.value==='333')throw Error('service unavailable');return {sources:[paper(q.value)],total:1}});
 const first=await run(job,'s',[{field:'pmid',value:'111'},{field:'pmid',value:'222'},{field:'pmid',value:'333'}],signal);
 assert.deepEqual(first.results.map(r=>r.status),['found','empty','failed']);
 const extras=Array.from({length:20},(_,i)=>paper(String(1000+i)));await store.addSources('w',job.id,extras,'s',true);
 await store.addSources('w',job.id,[trial('NCT00000001'),trial('NCT00000002'),trial('NCT00000003')],'s',true);
 await store.addSources('w',job.id,Array.from({length:4},(_,i)=>paper(String(2000+i))),'s',true,undefined,true);
 const full=await run(job,'s',[{field:'pmid',value:'444'}],signal);assert.equal(full.results[0].status,'capacity');assert.deepEqual(full.results[0].sourceIds,[]);assert.match(full.results[0].message??'',/容量/);
 assert.equal((await store.get('w',job.id)).researchAttempts?.at(-1)?.status,'capacity');assert.equal(calls,4);
});

test('a provider timeout with retained sources is partial rather than full success',async t=>{
 const {store,job,signal}=await setup(t);
 const run=researchSearch(store,async()=>({sources:[paper('111')],total:1,trace:{criterion:'pmid',query:'111',limit:1,searchedAt:'',services:[{name:'PubMed',query:'111',status:'ok'},{name:'Europe PMC',query:'111',status:'timeout'}]}}));
 const result=await run(job,'s',[{field:'pmid',value:'111'}],signal);assert.equal(result.results[0].status,'partial');assert.deepEqual(result.results[0].sourceIds,['S1']);
});

test('an exact trial paper can still be added after a broad query exhausts its slots', async t => {
 const {store,job,signal}=await setup(t);
 await store.addSources('w',job.id,Array.from({length:21},(_,i)=>paper(String(1000+i))),'s',true);
 const run=researchSearch(store,async q=>({sources:[paper(q.value)],total:1}));
 const first=await run(job,'s',[{field:'literature',value:'broad search'}],signal);
 assert.equal(first.results[0].status,'capacity');
 const exact=await run(job,'s',[{field:'pmid',value:'3230'}],signal);
 assert.equal(exact.results[0].status,'found');
 assert.deepEqual(exact.results[0].sourceIds,['S22']);
 assert.equal((await store.get('w',job.id)).sources[0].id,'S1');
});

test('versioned EMA excerpts use the trial-material budget without displacing papers', async t => {
 const { store, job } = await setup(t);
 await store.update('w', job.id, current => { current.materialScope = 'public'; current.activeNative = true; });
 const report = ckdRegulatoryReports.empa;
 const excerpt: Omit<Source,'id'> = {
  name: report.title, text: 'Reviewed EMA paragraph fixture', sha256: 'ema-excerpt', url: report.href, acquired: 'fulltext',
  evidence: { publisher: 'European Medicines Agency (EMA)', region: '欧盟', edition: report.edition,
   originalSha256: report.sha256, selection: 'excerpts', currentness: 'unconfirmed', blocks: [] },
 };
 await assert.rejects(store.addSources('w', job.id, [excerpt], 's', true), /关联当前公开文献任务中的试验论文/);
 const papers = [paper('36331190'), ...Array.from({ length: 20 }, (_, i) => paper(String(4000 + i)))];
 assert.equal((await store.addSources('w', job.id, papers, 's', true)).length, 21);
 assert.deepEqual(await store.addSources('w', job.id, [paper('8000')], 's', true), []);
 assert.equal((await store.addSources('w', job.id, [excerpt], 's', true))[0]?.id, 'S22');
 assert.equal((await store.addSources('w', job.id, [excerpt], 's', true))[0]?.id, 'S22');
 assert.equal((await store.get('w', job.id)).sources.length, 22);
});

test('a previous capacity failure can retry in a later turn and duplicates do not consume its network budget',async t=>{
 const {store,job,signal}=await setup(t);
 await store.update('w',job.id,j=>{j.nativeTurn=2;j.researchAttempts=[
  {field:'pmid',value:'444',turnId:'native:1',at:'2026-01-01',status:'no-new',note:'本任务资料已达容量',sourceIds:[]},
  ...Array.from({length:11},(_,i)=>({field:'pmid' as const,value:String(i+1),turnId:'native:2',at:`2026-01-02T00:00:${String(i).padStart(2,'0')}Z`,status:'duplicate' as const,sourceIds:['S1']})),
 ];});
 let calls=0;const run=researchSearch(store,async()=>{calls++;return {sources:[paper('444')]}});
 const result=await run(job,'s',[{field:'pmid',value:'444'}],signal);
 assert.equal(result.results[0].status,'found');assert.equal(calls,1);
});

test('writing readiness recognizes acquired identifiers, but not failed or full-capacity attempts',()=>{
 const prompt='请系统调研 GLP-1 受体激动剂治疗肥胖合并射血分数保留型心力衰竭，梳理系统综述与随机试验，比较体重、症状、运动能力和心血管结局。';
 const j:Job={id:'j',workspaceId:'w',kind:'literature',title:prompt,notes:prompt,audience:'医生',duration:5,sources:[],phase:'running',createdAt:'',updatedAt:'',revisions:[]};
 const all=[...hfpefQueries(j),...hfpefFollowUpQueries(j),...hfpefDepthQueries(j)];
 j.sources=all.map((q,i)=>({id:'S'+i,...(q.field==='pmid'?paper(q.value):trial(q.value))}));
 assert.equal(researchWritingReady(j),true);
 const absent=all[0];j.sources=j.sources.filter(s=>s.research?.pmid!==absent.value);j.researchAttempts=[{...absent,turnId:'t',at:'',status:'failed',sourceIds:[]}];
 assert.equal(researchWritingReady(j),false);
 j.researchAttempts[0].status='capacity';assert.equal(researchWritingReady(j),false);
 const turn=(text:string,id:string)=>({id,text,createdAt:''});j.turns=[turn(prompt,'1'),turn(prompt,'2')];j.briefRevisions=[];assert.equal(automaticResearchTurn(j),true);
 j.turns.push(turn('请只修改结论段','3'));assert.equal(automaticResearchTurn(j),false);
});

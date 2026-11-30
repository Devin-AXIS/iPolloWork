import { test } from 'node:test';
import assert from 'node:assert/strict';
import { paperSource, type IndexedPaper } from '../src/research.ts';
import { validateBrief } from '../src/briefs.ts';
import type { BriefDraft, Job, Source } from '../src/types.ts';

function fixture(abstract: string): Job {
  const record: IndexedPaper = { title: 'Synthetic Trial', authors: ['Author A'], authorCount: 1, pmid: '111', doi: '10.1234/fixture', year: '2022', journal: 'Test Journal', abstract, pubmedUrl: 'https://pubmed.ncbi.nlm.nih.gov/111/', europePmcUrl: '', doiUrl: '', pmcUrl: '', design: 'Randomized Controlled Trial', pubTypes: [], sources: ['test'] };
  const source: Source = { id: 'S1', ...paperSource(record, '2026-11-24T00:00:00Z') };
  return { id:'j',workspaceId:'w',kind:'literature',title:'测试研究',notes:'比较文献',audience:'医务人员',duration:5,sources:[source],phase:'running',createdAt:'',updatedAt:'',revisions:[] };
}
function payload(claim: string, quote: string) {
  return { kind:'literature',title:'研究报告',summary:'待医生复核',sections:[{title:'结果',content:claim,refs:[{sourceId:'S1',quote}],claimEvidence:[{claim,refs:[{sourceId:'S1',quote}]}]}],papers:[],checks:[],faqs:[],missing:['资料待补'],reviewNotes:['供医生复核'],evidenceReview:{coverage:[],quantities:[]} };
}
function check(claim: string, quote: string) { return validateBrief(payload(claim,quote), fixture(quote)); }

test('real report formats align with their quotes while retaining numeric meaning', () => {
  const count = 'Eight reports from 6 Phase 3 RCTs (N = 24 099) were included.';
  assert.doesNotThrow(() => check('综述纳入6项三期随机试验，报告总样本24099例。', count));
  assert.throws(() => check('报告总样本24例。', count), /未见于该项对应引文/);
  assert.doesNotThrow(() => check('每3周一次，术后最多13周期。', 'Once every 3 weeks for up to 13 cycles.'));
  assert.throws(() => check('术后最多13周。', 'Once every 3 weeks for up to 13 cycles.'), /未见于该项对应引文/);
  const followup = 'Median time (3 July 2025) was 60.4 (range 42.6–85.8) months.';
  assert.doesNotThrow(() => check('数据截止2025年7月3日，中位时间为60.4个月。', followup));
  assert.throws(() => check('数据截止2025年7月4日，中位时间为60.4个月。', followup), /未见于该项对应引文/);
  assert.throws(() => check('中位时间为60.4周。', followup), /未见于该项对应引文/);
  const protein = 'The proteinuria level decreased to less than 0.75 g of urinary protein excretion per day in 94 patients.';
  assert.doesNotThrow(() => check('94名患者的每日尿蛋白降至小于750 mg。', protein));
  assert.throws(() => check('每日尿蛋白降至0.75 g以下。', protein), /未见于该项对应引文/);
  const events = 'By day 90, death had occurred in 323 of 764 patients in one group and in 329 of 781 patients in the other.';
  assert.doesNotThrow(() => check('90天死亡分别是323/764和329/781。', events));
  assert.throws(() => check('90天死亡为323/781。', events), /未见于该项对应引文/);
  assert.doesNotThrow(() => check('收缩压低于100 mmHg。', 'Systolic blood pressure, <100 mm Hg.'));
  assert.doesNotThrow(() => check('既往补液为47.1 mL/kg。', 'The amount received was 47.1 ml/kg.'));
  assert.throws(() => check('既往补液为47.1 mL。', 'The amount received was 47.1 ml/kg.'), /未见于该项对应引文/);
  const volume = 'At 24 h, the mean IV crystalloid fluid volumes were 562 (±1076) ml versus 1370 (±1438) ml.';
  assert.doesNotThrow(() => check('24小时晶体液均值±标准差为562±1076 ml和1370±1438 ml。', volume));
  assert.throws(() => check('均值±标准差为562±1438 ml。', volume), /未见于该项对应引文/);
});

test('numeric provenance preserves the sign, including next to Chinese text', () => {
  assert.throws(() => check('估计差为-10.7个百分点。','The estimated difference was 10.7 percentage points.'), /未见于该项对应引文/);
  assert.throws(() => check('估计差为10.7个百分点。','The estimated difference was -10.7 percentage points.'), /未见于该项对应引文/);
  assert.doesNotThrow(() => check('估计差为−10.7个百分点。','The estimated difference was -10.7 percentage points.'));
  assert.doesNotThrow(() => check('估计差为－10.7个百分点。','The estimated difference was −10.7 percentage points.'));
  assert.throws(() => check('估计差为－10.7个百分点。','The estimated difference was +10.7 percentage points.'), /未见于该项对应引文/);
  assert.throws(() => check('估计差为＋10.7个百分点。','The estimated difference was −10.7 percentage points.'), /未见于该项对应引文/);
  assert.throws(() => check('变化为0%。','The change was -0.0%.'), /未见于该项对应引文/);
  assert.doesNotThrow(() => check('估计差为-10.7个百分点（95% CI -11.9至-9.4）。','The estimated difference was -10.7 percentage points; 95% CI, -11.9 to -9.4.'));
  assert.throws(() => check('估计差为-10.7个百分点（95% CI -11.9至9.4）。','The estimated difference was -10.7 percentage points; 95% CI, -11.9 to -9.4.'), /未见于该项对应引文/);
});

test('recognized comparison and units cannot lose strictness or become percentage points', () => {
  assert.doesNotThrow(() => check('肿瘤大小≤2 cm。','Tumor size was 2 cm or less.'));
  assert.doesNotThrow(() => check('LVEF至少50%。','The ejection fraction was at least 50%.'));
  assert.throws(() => check('LVEF小于50%。','The ejection fraction was at least 50%.'), /未见于该项对应引文/);
  assert.doesNotThrow(() => check('BMI至少30。','A body-mass index of at least 30.'));
  assert.doesNotThrow(() => check('BMI至少为30。','A body-mass index of 30 or higher.'));
  assert.doesNotThrow(() => check('BMI≥30 kg/m²。','A body-mass index of at least 30.'));
  assert.doesNotThrow(() => check('BMI≥27 kg/m²。','A body-mass index of 27 kg/m 2 or greater.'));
  assert.throws(() => check('BMI≥30 kg/m²。','Body weight was at least 30 kg.'), /未见于该项对应引文/);
  assert.doesNotThrow(() => check('射血分数至少为50%。','The ejection fraction was at least 50%.'));
  assert.doesNotThrow(() => check('射血分数≥45%。','The ejection fraction was 45% or greater.'));
  assert.doesNotThrow(() => check('射血分数>45%。','The ejection fraction was greater than 45%.'));
  assert.throws(() => check('射血分数≥45%。','The ejection fraction was greater than 45%.'), /未见于该项对应引文/);
  assert.doesNotThrow(() => check('BMI至多30。','A body-mass index of at most 30.'));
  assert.throws(() => check('BMI至多30。','A body-mass index of at least 30.'), /未见于该项对应引文/);
  assert.throws(() => check('BMI至少31。','A body-mass index of at least 30.'), /未见于该项对应引文/);
  assert.throws(() => check('肿瘤大小<2 cm。','Tumor size was 2 cm or less.'), /未见于该项对应引文/);
  assert.throws(() => check('肿瘤大小≤2 cm。','Tumor size was 2 cm.'), /未见于该项对应引文/);
  assert.throws(() => check('差值为-10.7%。','The estimated difference was -10.7 percentage points.'), /未见于该项对应引文/);
  assert.doesNotThrow(() => check('肿瘤直径≤20 mm。','Tumor size was 2 cm or less.'));
  assert.doesNotThrow(() => check('肿瘤直径≤20 mm。','Tumor size was 2.0 cm or less.'));
  assert.doesNotThrow(() => check('发生率为2%。','The incidence was 2.0%.'));
  assert.doesNotThrow(() => check('药物剂量为0.5 g。','The dose was 500 mg.'));
  assert.throws(() => check('药物剂量为0.5 g。','The dose was 50 mg.'), /未见于该项对应引文/);
  assert.doesNotThrow(() => check('肺叶切除组142例，肺段切除组148例。','142 [26%] patients who received lobectomy, 148 [27%] who received segmentectomy.'));
  assert.throws(() => check('肺叶切除组142例，肺段切除组149例。','142 [26%] patients who received lobectomy, 148 [27%] who received segmentectomy.'), /未见于该项对应引文/);
  assert.doesNotThrow(() => check('综述纳入5项随机试验。','The review included five RCTs.'));
  assert.throws(() => check('综述纳入5项随机试验。','The review included five clinical trials.'), /未见于该项对应引文/);
});

test('bounded ranges inherit only clearly stated units and confidence context', () => {
  assert.doesNotThrow(() => check('中位随访7.3年，范围0.0–10.9年。','At a median follow-up of 7·3 years (range 0·0-10·9).'));
  assert.doesNotThrow(() => check('肿瘤直径10–20 mm。','Tumor size ranged from 1 to 2 cm.'));
  assert.throws(() => check('肿瘤直径10–20 mm。','Tumor size ranged from 5 to 2 cm.'), /未见于该项对应引文/);
  assert.throws(() => check('肿瘤直径20–10 mm。','Tumor size ranged from 1 to 2 cm.'), /未见于该项对应引文/);
  assert.throws(() => check('中位随访7.3年，范围0.0–10.9个月。','At a median follow-up of 7·3 years (range 0·0-10·9).'), /未见于该项对应引文/);
  assert.doesNotThrow(() => check('生存率为94.3%（92.1%–96.0%）。','The survival rate was 94·3% (92·1-96·0).'));
  assert.doesNotThrow(() => check('组间差为−10.6 mmHg，95% CI为−13.3至−8.0 mmHg。','The estimated difference was -10.6 mmHg; 95% CI: -13.3 to -8.0; P < 0.0001.'));
  assert.throws(() => check('组间差为−10.6 mg，95% CI为−13.3至−8.0 mg。','The estimated difference was -10.6 mmHg; 95% CI: -13.3 to -8.0; P < 0.0001.'), /未见于该项对应引文/);
  assert.throws(() => check('生存率94.3%（95% CI 92.1%–96.0%）。','The survival rate was 94·3% (90% CI 92·1-96·0), and the other rate was 91·1% (95% CI 88·4-93·2).'), /未见于该项对应引文|置信/);
  assert.throws(() => check('生存率94.3%（95%置信区间为92.1%–96.0%）。','The survival rate was 94·3% (90% CI 92·1-96·0), and the other rate was 91·1% (95% CI 88·4-93·2).'), /未见于该项对应引文|置信/);
  const groups='Treatment improved outcomes in both reduced ejection fraction (HR 0.65, 95% CI 0.49-0.87 for MACE) and preserved ejection fraction groups (0.69, 0.51-0.91 for MACE; 0.75, 0.52-1.07 for the composite heart failure endpoint).';
  assert.doesNotThrow(() => check('保留射血分数人群的复合终点HR为0.75，区间0.52至1.07。',groups));
  assert.throws(() => check('保留射血分数人群的复合终点HR为0.75，95% CI为0.52至1.07。',groups), /未见于该项对应引文|置信/);
});

test('outcome tables enforce the same per-row numeric provenance', () => {
  const positive='The estimated difference was 10.7 percentage points.';
  const d={...payload('已取得试验资料。',positive),outcomes:[{outcome:'体重',status:'已取得依据',studyType:'试验',population:'研究人群',followUp:'待核对',finding:'估计差为-10.7个百分点。',refs:[{sourceId:'S1',quote:positive}]}]};
  d.sections=[{title:'结果',content:'已取得试验资料。',refs:[{sourceId:'S1',quote:positive}],claimEvidence:[]}];
  assert.throws(() => validateBrief(d, fixture(positive)), /未见于该项对应引文/);
});

test('a pooled HR confidence level can use an explicitly cited methods sentence from the same paper', () => {
  const method='Hazard ratios (HRs) with 95% confidence intervals (CIs) were pooled by using a random-effects model.';
  const result='The composite outcome was lower (HR: 0.68 [0.51-0.89]; P = 0.006).';
  const claim='复合结局HR为0.68，95%置信区间为0.51至0.89。';
  const draft=validateBrief(payload(claim,result),fixture(method+' '+result));
  const refs=draft.sections[0].claimEvidence![0].refs;
  assert.equal(refs.length,2);assert.ok(refs.some(ref=>ref.quote===method));assert.ok(refs.every(ref=>ref.sourceId==='S1'&&ref.location));
  assert.throws(() => check(claim,result), /未见于该项对应引文|置信/);
  assert.throws(() => validateBrief(payload(claim,result),fixture(method.replace('Hazard ratios (HRs)','Risk ratios (RRs)')+' '+result)), /未见于该项对应引文|置信/);
  assert.throws(() => validateBrief(payload(claim.replace('0.89','0.98'),result),fixture(method+' '+result)), /未见于该项对应引文|置信/);
});

test('repeatedly unsupported model statements can fall back to a cited partial report', async () => {
  const { writeResearchArticle } = await import('../src/research-writing.ts');
  const quote='Symptoms improved in the study.';const job=fixture(quote);job.sessionId='s';
  job.model={provider:'host-test',model:'host-selected'};
  const draft:BriefDraft={kind:'literature',title:'研究报告',summary:'待医生复核',sections:Array.from({length:7},(_,i)=>({title:`章节${i+1}`,content:'依据 [S1]',refs:[{sourceId:'S1',quote}]})),papers:[],checks:[],faqs:[],missing:['资料待补'],reviewNotes:['供医生复核']};
  const counts=new Map<string,number>();
  const runtime={async *stream(options: any) {
    assert.equal(options.provider, job.model?.provider);
    assert.equal(options.model, job.model?.model);
    const data=JSON.parse(options.messages[0].content[0].text);
    let response:unknown;
    if (options.system.startsWith('你是循证医学编辑')) {
      const key=data.chapters[0].title;const n=(counts.get(key)??0)+1;counts.set(key,n);
      if(n>=3)assert.match(data.corrections,/无法逐项对应原文/);
      response=data.chapters.map((chapter: {title:string})=>({title:chapter.title,sentences:[
        {text:n<3?'研究共纳入12例受试者。':'研究中症状有所改善，仍需结合人群审阅。',evidence:[data.basis[0][0]],paragraph:1},
        {text:'该研究结论需要结合原文进一步核实。',evidence:[data.basis[0][0]],paragraph:2},
      ]}));
    } else response={checked:data.map((_item:unknown,i:number)=>i+1),issues:[]};
    yield {type:'text-delta' as const,text:JSON.stringify(response)};
    yield {type:'finish' as const,reason:{kind:'stop'}};
  }};
  await assert.rejects(writeResearchArticle(runtime,{...job,model:undefined},draft,new AbortController().signal), /尚未取得主软件的模型/);
  const written=await writeResearchArticle(runtime,job,draft,new AbortController().signal);
  assert.equal(written.sections.length,7);
  assert.match(written.missing.join('\n'),/因未能对应来源而简化/);
  assert.ok(written.sections.every(section=>section.claimEvidence?.every(row=>row.refs.length)));
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { literatureOpeningHeading, literatureReportTitle, numberReportSections, preserveReportPopulation } from '../src/report-presentation.ts';
import { sublobarResectionQueries } from '../src/research-intent.ts';
import { sublobarPulmonaryFields } from '../src/sublobar-outcomes.ts';
import { resultPassages } from '../src/research-outcomes.ts';
import { digest } from '../src/materials.ts';
import type { Source } from '../src/types.ts';

const question = '对于肿瘤直径≤2 cm 的周围型早期非小细胞肺癌患者，亚肺叶切除与肺叶切除在生存、复发、肺功能和手术安全性方面有哪些证据？';

test('the report title retains the requested measure and threshold if the model shortened, omitted, or changed it', () => {
  const title = '肿瘤直径≤2 cm的周围型肺癌切除范围循证报告';
  assert.equal(preserveReportPopulation('≤2 cm周围型肺癌切除范围循证报告', question), title);
  assert.equal(preserveReportPopulation('肿瘤直径<=2cm的周围型肺癌切除范围循证报告', question), title);
  assert.equal(preserveReportPopulation('肿瘤直径≤3 cm的周围型肺癌切除范围循证报告', question), title);
  assert.equal(preserveReportPopulation('周围型肺癌切除范围循证报告', question), '周围型肺癌切除范围循证报告（肿瘤直径≤2 cm）');
  assert.equal(preserveReportPopulation('慢性肾病文献综述', '对于eGFR≥20 mL/min/1.73m²的人群查证。'), '慢性肾病文献综述（eGFR≥20 mL/min/1.73m²）');
  assert.equal(preserveReportPopulation('分层研究', '比较肿瘤直径≤2 cm与肿瘤直径>2 cm两组。'), '分层研究');
});

test('Chinese numbering applies to main sections only and does not duplicate existing numerals', () => {
  const initial = '# 稿件\n## 一、结论\n正文\n### 专题\n## 3. 依据\n## 3.5% 的差异\n';
  const numbered = '# 稿件\n## 一、结论\n正文\n### 专题\n## 二、依据\n## 三、3.5% 的差异\n';
  assert.equal(numberReportSections(initial), numbered);
  assert.equal(numberReportSections(numbered), numbered);
  assert.match(numberReportSections('## 章节\n'.repeat(11)), /十、章节\n## 十一、章节\n$/u);
});

test('the explicit thoracic comparison keeps its population and uses a topic heading', () => {
  const prompt = '请生成循证文献报告：\n对于肿瘤直径≤2 cm 的周围型早期非小细胞肺癌患者，\n亚肺叶切除与肺叶切除在生存和复发方面有哪些证据？';
  const oldTitle = '小肺癌切除范围的循证比较（肿瘤直径≤2 cm）';
  const oldHeading = '生存支持缩小切除，局部控制仍需权衡';
  assert.equal(literatureReportTitle(oldTitle, prompt),
    '肿瘤直径≤2 cm的周围型早期非小细胞肺癌——亚肺叶切除与肺叶切除的循证比较');
  assert.equal(literatureOpeningHeading(prompt, oldHeading), '两种术式的主要发现');
  assert.match(literatureReportTitle(oldTitle, prompt.replace('≤2 cm', '<20mm')), /^肿瘤直径<20 mm的周围型/u);
  const other = '对于肿瘤直径≤2 cm的周围型早期非小细胞肺癌患者，肺段切除与楔形切除在复发方面有哪些证据？';
  assert.equal(literatureReportTitle('肺段切除与楔形切除的比较', other), '肺段切除与楔形切除的比较（肿瘤直径≤2 cm）');
  assert.equal(literatureOpeningHeading(other), '主要发现');
  assert.equal(literatureOpeningHeading(other, '复发结果'), '复发结果');
});

test('the broad resection question reserves both primary trials and respects an exclusion', () => {
  assert.deepEqual(sublobarResectionQueries(question), [{ field: 'pmid', value: '35461558' }, { field: 'pmid', value: '36780674' }]);
  assert.deepEqual(sublobarResectionQueries(question + '排除 CALGB 140503。'), []);
  assert.deepEqual(sublobarResectionQueries('准备可切除非小细胞肺癌新辅助免疫联合化疗的开题。'), []);
});

test('the main resection trials retain located lung function data with different measures and times', () => {
  const paper = (pmid: string, text: string): Source => ({ id: 'S' + pmid, name: 'Primary trial ' + pmid, text, sha256: digest(text),
    acquired: 'abstract', research: { kind: 'paper', pmid, nctIds: [] } });
  const jcog = paper('35461558', 'METHODS: Additional outcomes were prespecified. FINDINGS: At 1 year follow-up, the difference in the reduction of median forced expiratory volume in 1 sec was 3·5%, below the threshold of 10%. Local relapse was observed in 10·5% and 5·4% of patients. 52 other events were noted.');
  const calgb = paper('36780674', 'RESULTS: At 6 months postoperatively, the difference of 2 percentage points in median percent predicted forced expiratory volume in 1 second, favoring the sublobar-resection group, was recorded.');
  const findings = sublobarPulmonaryFields([jcog, calgb]);
  assert.equal(findings.length, 2);
  assert.match(findings[0]!.finding!, /术后 1 年.*3\.5%.*10%/u);
  assert.match(findings[1]!.finding!, /术后 6 个月.*2 个百分点/u);
  assert.deepEqual(findings.map(f => f.refs[0]?.location?.snapshotSha256), [jcog.sha256, calgb.sha256]);
  assert.equal(resultPassages(jcog,'复发')[0]?.quote, 'Local relapse was observed in 10·5% and 5·4% of patients.');
  assert.deepEqual(sublobarPulmonaryFields([paper('36780674', 'RESULTS: Survival was similar.')]), []);
});

import { checkedCoverageField } from './research-coverage-audit.ts';
import { evidenceRef } from './source-evidence.ts';
import type { Source } from './types.ts';

// Link the two different FEV1 measures to the actual primary reports and keep their time points separate.
export function sublobarPulmonaryFields(sources: Source[]) {
  return sources.flatMap(source => {
    if (source.acquired !== 'abstract' || source.research?.kind !== 'paper') return [];
    const pmid = source.research.pmid;
    const body = source.text.split(/\b(?:RESULTS|FINDINGS):\s*/iu)[1]?.split(/\b(?:CONCLUSIONS?|INTERPRETATION|FUNDING):/iu)[0] ?? '';
    const jcog = pmid === '35461558' ? /\bAt (\d+) year follow-up, [^.!?]{0,220}?reduction of median forced expiratory volume in 1 sec[^.!?]{0,90}?was (\d+(?:[·.]\d+)?)%[^。]{0,150}?threshold[^.!?]{0,65}?of (\d+)%/iu.exec(body) : undefined;
    const calgb = pmid === '36780674' ? /\bAt (\d+) months postoperatively, [^.!?]{0,45}?difference of (\d+(?:\.\d+)?) percentage points[^.!?]{0,135}?predicted forced expiratory volume in 1 second, favoring the sublobar-resection group/iu.exec(body) : undefined;
    const match = jcog ?? calgb;
    const ref = match && evidenceRef(source, match[0]);
    if (!ref?.location) return [];
    const label = jcog ? 'JCOG0802 肺功能' : 'CALGB 140503 肺功能';
    const finding = jcog
      ? `肺段切除试验在术后 ${jcog[1]} 年的 FEV1 中位下降幅度组间相差 ${jcog[2]!.replace('·', '.')}%，低于预设的 ${jcog[3]}% 临床意义阈值。`
      : `亚肺叶切除试验在术后 ${calgb![1]} 个月的 FEV1 占预计值百分比中位数相差 ${calgb![2]} 个百分点，方向有利于亚肺叶切除。`;
    const field = checkedCoverageField(label, finding, [ref]);
    return field.status === '已核对' ? [field] : [];
  });
}

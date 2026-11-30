import { hfpefSupportingEvidence } from './research-outcomes.ts';
import { evidenceRef } from './source-evidence.ts';
import type { EvidenceRef, Source } from './types.ts';

export interface ResearchRelation {
  targetId: string;
  targetTitle: string;
  kind: '共享试验人群' | '同一试验登记' | '纳入综述' | '原文引用';
  detail: string;
  refs: EvidenceRef[];
}

const normalizeTitle = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const trialNames: Record<string, string> = { '37622681': 'STEP-HFpEF', '38587233': 'STEP-HFpEF DM', '39555826': 'SUMMIT',
  '32970396': 'DAPA-CKD', '36331190': 'EMPA-KIDNEY', '35403841': 'CheckMate 816', '37272513': 'KEYNOTE-671', '37870974': 'AEGEAN' };
const trialTitle = (source: Source) => trialNames[source.research?.pmid ?? ''] ?? source.name;
const identified = (source: Source, requested: string) => {
  const ref = evidenceRef(source, requested);
  return ref?.location ? ref : undefined;
};

function registryRef(source: Source, id: string) {
  if (!/^NCT\d{8}$/u.test(id)) return;
  // Include original punctuation when present. A bare numeric suffix followed
  // by a period can be rejected by the shared decimal-fragment guard.
  const quote = new RegExp(`\\b${id}\\b[.,;)]?`, 'iu').exec(source.text)?.[0];
  return quote ? identified(source, quote) : undefined;
}

const participantMethods = /(?:prespecified subgroup analysis of the [^\n.]{12,170}|prespecified pooled analysis of individual patient data from [^\n.]{12,150}|all willing surviving participants from participating centers were eligible for post-trial follow-up|Of the [\d,]+ patients who had undergone randomi[sz]ation in the active trial, [^\n.]{12,155}the post-trial period|Here, we report the results of the planned analysis of overall survival)/iu;

export function studyRelations(source: Source, targets: Source[], kind: string): ResearchRelation[] {
  const secondary = kind === '合并或亚组分析' || kind === '原试验随访';
  const context = secondary && source.research?.nctIds.length === 1 ? participantMethods.exec(source.text)?.[0] : undefined;
  const pooled = secondary && ['38599221', '39222642'].includes(source.research?.pmid ?? '') ? hfpefSupportingEvidence(source)?.ref : undefined;
  const population = pooled ?? (context ? identified(source, context) : undefined);
  const blocks = kind === '综述' && source.acquired === 'fulltext' ? source.evidence?.blocks ?? [] : [];
  const studyTables = new Set(blocks.filter(block => block.table && !block.tableRow &&
    /(?:characteristics|list) of (?:the )?included (?:studies|trials)/iu.test(block.text)).map(block => block.table));
  return targets.flatMap((target): ResearchRelation[] => {
    if (source.id === target.id || !target.research?.pmid || target.research.pmid === source.research?.pmid) return [];
    const shared = target.research.nctIds.find(id => source.research?.nctIds.includes(id));
    const parent = shared && registryRef(target, shared);
    const child = shared && registryRef(source, shared);
    const targetTitle = trialTitle(target);
    if (secondary && shared && parent && child) {
      return [{ targetId: target.id, targetTitle, kind: population ? '共享试验人群' : '同一试验登记',
        detail: population ? `来源交代了分析设计及 ${shared}，按该试验的受试者来源解读。` : `两份论文均列 ${shared}，具体分析集和重叠比例需从方法确认。`,
        refs: [...(population ? [population] : []), child, parent] }];
    }
    const included = blocks.find(block => block.table && studyTables.has(block.table) && block.tableRow &&
      block.text.split('|').some(cell => normalizeTitle(cell.replace(/\[\d+\]/gu, '')) === normalizeTitle(targetTitle)));
    if (included) {
      const list = identified(source, included.text);
      const original = identified(target, target.name);
      if (list && original) return [{ targetId: target.id, targetTitle, kind: '纳入综述', detail: '综述的研究特征表列出该试验，综合时保留与原始报告的重叠。', refs: [list, original] }];
    }
    return [];
  });
}

export function guidelineRelations(source: Source | undefined, targets: Source[]): ResearchRelation[] {
  if (!source) return [];
  return (source.evidence?.blocks ?? []).flatMap((block): ResearchRelation[] => {
    const number = /^参考文献 (\d+)$/u.exec(block.heading ?? '')?.[1];
    if (!number) return [];
    const mentioned = source.evidence?.blocks.find(item => item.heading === `陈述 12 · 证据 ${number}` && item.text.includes(`[${number}]`));
    if (!mentioned) return [];
    const citation = normalizeTitle(block.text);
    const target = targets.find(paper => paper.research?.doi && paper.name.length >= 30 && citation.includes(normalizeTitle(paper.name)) &&
      (!paper.research.year || block.text.includes(paper.research.year)));
    if (!target?.research?.doi) return [];
    const listedDoi = /DOI:\s*(10\.\d{4,9}\/\s*[\w.-]+)/iu.exec(block.text)?.[1]?.replace(/\s+/gu, '').replace(/\.$/u, '').toLowerCase();
    const context = identified(source, mentioned.text), entry = identified(source, block.text);
    const original = identified(target, `PMID：${target.research.pmid}；DOI：${target.research.doi}`);
    if (!context || !entry || !original) return [];
    const conflict = listedDoi && listedDoi !== target.research.doi.toLowerCase();
    return [{ targetId: target.id, targetTitle: trialTitle(target), kind: '原文引用', refs: [context, entry, original],
      detail: `条文证据讨论及参考文献 ${number} 指向该试验。` + (conflict ? '原文所印 DOI 与论文索引不一致，链接按原论文题名、年份及 PMID 核对。' : '') }];
  });
}

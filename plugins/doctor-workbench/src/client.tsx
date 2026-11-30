import { articleOpening, guidelineSection, timelineSection, trialComparisonLabels } from './types.ts';
import { sourceEvidenceLink } from './source-access.ts';
import React, { useEffect, useRef, useState } from 'react';
import type { SessionReference } from '@deepseek-ai/dsh-api-session-controller/client';
import type { PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots';
import { MarkdownText } from '@deepseek-ai/dsh-client-ui-primitives';
import { FormButton, FormSelect, TextInput, TextArea } from '../../_shared/ui/controls.tsx';
import { ArrowRight, ArrowUp, BookOpen, Stethoscope, GraduationCap, Pill, MessagesSquare, FileText, ClipboardList, RefreshCw, Plus, X, Paperclip, Square, ShieldCheck } from '../../_shared/ui/icons.ts';
import '../../_shared/ui/controls.css';
import css from './workbench.module.css';
import { CaseWorkflow } from './case-workflow.tsx';
import { ResearchProjectPage } from './research-project-ui.tsx';
import { builtinDoctorId, revisionCount } from './types.ts';
import { modelName } from './chat.ts';
import { coverageStatus, type OutcomeCoverage } from './research-coverage.ts';
import { verifiedPublicLink } from './research-intent.ts';
import { milestoneDateLabel, researchSearchSummary } from './research-reading-labels.ts';
import { editorialLinks, editorialParagraphs, editorialSectionsWithGaps, researchLayoutSections } from './research-layout.ts';
import { savedGapParagraphs } from './research-gap.ts';
import { literatureReportLabel } from './research-entry.ts';
import type { ResearchEditorial } from './research-editorial.ts';
import type { BriefDraft, BriefRevision, CaseDraft, DoctorAgent, EvidenceRef, Job, Revision, TaskKind, TrialComparison } from './types.ts';
import { NativeHome, registerNativeMedical } from './native-ui.tsx';
import type { NativeUiContext } from './native-ui.tsx';

interface Bootstrap { workspaces: { id: string; title: string }[]; agents: DoctorAgent[]; }
interface Props { retainConversation(id: string, signal: AbortSignal, draft?: string): Promise<SessionReference>; }
type ChatKind = 'chat' | 'literature' | 'clinical' | 'teaching' | 'medication' | 'patient';
const freeChat = { kind: 'chat', title: '自由对话', short: '自由对话', icon: MessagesSquare, output: '直接回复 · 连续追问', placeholder: '直接和医生助手聊一聊，例如：你好，介绍一下你能帮我做什么。需要专业成果时，可以选择上方的功能模块。', examples: ['你好，简单介绍一下你能帮我做什么。', '我想准备一次科室学习，应该从哪个功能开始？'] } as const;
const markdownLabels = { code: { copyLabel: '复制', copiedLabel: '已复制' }, footnotes: '参考资料' };
const modules = [
  { kind: 'literature', title: '检索解读文献', short: '文献研读', icon: BookOpen, output: '文献证据表 · 研究解读', placeholder: '描述研究主题、时间范围或论文问题，助手会检索并整理实际取得的文献依据。', examples: ['检索近三年SGLT2抑制剂与慢性肾病的综述，列出研究发现和局限', '帮我比较上传论文的研究设计、主要结果与适用范围'] },
  { kind: 'clinical', title: '临床诊疗与循证', short: '临床循证', icon: Stethoscope, output: '循证简报 · 待核对清单', placeholder: '提出通用临床问题，或附上公开、虚构资料，整理依据、适用范围和需要核对的信息。', examples: ['一次eGFR降低能确认慢性肾病吗？请查官方指南并列出核对项', '把上传指南的适用人群、推荐依据和限制整理成一页简报'] },
  { kind: 'teaching', title: '医学教学与汇报总结', short: '教学汇报', icon: GraduationCap, output: '教学提纲 · 逐页讲稿 · PPT', placeholder: '告诉我讲给谁、讲什么、讲多久，例如：为住院医师准备5分钟的随机试验教学课件。', examples: ['给住院医师做一份5分钟的随机试验教学提纲，附讲稿和资料依据', '把上传公开材料整理为科室学习汇报，保留出处和待复核事项'] },
  { kind: 'medication', title: '用药查询与处方审核', short: '用药核查', icon: Pill, output: '说明书依据 · 风险核查清单', placeholder: '输入药品通用名和需要核查的问题。当前提供说明书与风险线索整理，供医生或药师复核。', examples: ['模拟用药核查：华法林与布洛芬合用需核对什么？请查说明书，只列核查项', '整理上传说明书中的禁忌、相互作用和需要药师确认的事项'] },
  { kind: 'patient', title: '医学科普与患者沟通', short: '患者沟通', icon: MessagesSquare, output: '通俗说明 · 患者问答', placeholder: '描述想解释的医学问题、读者和表达方式，形成可供医护审核的患教说明与问答。', examples: ['用患者听得懂的话解释HbA1c与当天血糖的区别，附权威依据和常见问答', '把上传的公开检查须知改成通俗说明，保留需要医护确认的内容'] },
] as const;
const active = (job: Job | null) => Boolean(job && ['starting', 'running', 'input-required'].includes(job.phase));
const label = (kind: TaskKind) => kind === 'chat' ? '自由对话' : modules.find(m => m.kind === kind)?.short ?? (kind === 'case' ? '病例教学' : '科研汇报');
const statusLabel = (job: Job) => job.cancelled ? '已停止 · 已有内容保留' : job.kind === 'chat' && job.phase === 'draft' ? '已回复' : ({ ready: '待开始', starting: '正在连接助手', running: '正在整理', 'input-required': '需要确认', failed: '尚未完成', draft: '已保存 · 待复核' })[job.phase];
async function request<T>(path: string, payload?: unknown, signal?: AbortSignal): Promise<T> {
  const r = await fetch('/doctor-workbench' + path, { credentials: 'same-origin', signal, ...(payload === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }) });
  const data = await r.json().catch(() => ({ error: '工作台接口暂时不可用，请刷新或检查插件状态' })) as T & { error?: string };
  if (!r.ok) throw Error(data.error || '操作未完成，请稍后重试');
  return data;
}
const query = (workspace: string, tail = '') => '?workspaceId=' + encodeURIComponent(workspace) + tail;
async function fileData(file: File) {
  if (file.size > 8 * 1024 * 1024) throw Error('每份资料需小于8 MB');
  const bytes = new Uint8Array(await file.arrayBuffer()); let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { name: file.name, base64: btoa(binary) };
}
function Evidence({ refs, job, compact }: { refs: EvidenceRef[]; job: Job; compact?: boolean }) {
  if (!refs.length) return null;
  const ids = [...new Set(refs.map(r => r.sourceId))];
  return <details className={compact ? css.evidence + ' ' + css.compactEvidence : css.evidence}>
    <summary aria-label={compact ? '查看原文依据 ' + ids.join('、') : undefined}>{compact ? ids.map(id => '[' + id + ']').join(' ') : '查看原文依据 · ' + ids.join('、')}</summary>
    {refs.map((r, i) => { const s = job.sources.find(x => x.id === r.sourceId); const href = sourceEvidenceLink(s, r.location?.page, r.location?.anchor); return <blockquote key={i}><p>{r.quote}</p><small>{s?.name ?? r.sourceId}{r.location ? ` · ${r.location.page ? `PDF 第${r.location.page}页 · ` : ''}${r.location.heading ? r.location.heading + ' · ' : ''}${r.location.table ? r.location.table + (r.location.tableRow ? ' 第' + r.location.tableRow + '行' : '') + ' · ' : ''}段落${r.location.paragraph}` : ''}{s?.evidence?.edition ? ' · ' + s.evidence.edition : ''}{s?.acquired === 'abstract' ? ' · 摘要' : ''}</small>{href && <a href={href} target="_blank" rel="noreferrer">打开来源 <ArrowRight size={12}/></a>}</blockquote>; })}
  </details>;
}
function TrialComparisonTable({ comparison, job }: { comparison: TrialComparison; job: Job }) {
  const { title, note } = trialComparisonLabels(comparison);
  return <section className={css.answerSection}>
    <h3>{title}</h3>
    <div className={css.tableWrap + ' ' + css.trialComparison} role="region" aria-label={title} tabIndex={0}>
      <table aria-label={title}>
        <thead><tr><th scope="col">结局与时点</th>{comparison.columns.map(column => <th scope="col" key={column.name}>{column.name}</th>)}</tr></thead>
        <tbody>
          <tr><th scope="row">试验人群与干预</th>{comparison.columns.map(({ name, population }) => <td key={name}>
            {population?.claim ?? '人群待核对'}{population && <Evidence refs={population.refs} job={job} compact/>}
          </td>)}</tr>
          {comparison.rows.map(row => <tr key={row.outcome}><th scope="row">{row.outcome}{row.measure && <small>{row.measure}</small>}</th>
            {row.cells.map((cell, index) => {
              const ref = comparison.kind && cell?.refs[0];
              const href = ref && sourceEvidenceLink(job.sources.find(source => source.id === ref.sourceId), ref.location?.page, ref.location?.anchor);
              return <td key={comparison.columns[index]?.name ?? index}>{cell ? <>
                <strong>{href ? <a href={href} target="_blank" rel="noreferrer" title={ref && ref.location?.table}>{cell.value}</a> : cell.value}</strong>
                {cell.interval && <small>{cell.interval}</small>}<small>{cell.label}</small><Evidence refs={cell.refs} job={job} compact/>
              </> : '本次未核对到估计'}</td>;
            })}
          </tr>)}
        </tbody>
      </table>
    </div>
    <p className={css.trialComparisonNote}>{note}</p>
  </section>;
}
function CoverageCards({ title, rows, job }: { title: string; rows: OutcomeCoverage[]; job: Job }) {
  if (!rows.length) return null;
  return <section className={css.answerSection}>
    <h3>{title}</h3>
    {rows.map(row => {
      const status = coverageStatus(row);
      return <article key={row.question} className={css.faq}>
        <div className={css.coverageHeading}>
          <h4>{row.question}</h4>
          <small data-complete={status === '完整回答'}>{status}</small>
        </div>
        {row.answer && <p>{row.answer}</p>}
        <p className={css.coverageBoundary}>{row.boundary}</p>
        <Evidence refs={row.refs} job={job}/>
        {!!row.fields?.length && <ul className={css.coverageFields}>
          {row.fields.map(field => <li key={field.label}>
            <p><strong>{field.label}</strong> · {field.status}</p>
            {field.finding && <p>{field.finding}</p>}
            {field.needed && <p className={css.coverageBoundary}>所需材料 · {field.needed}</p>}
            <Evidence refs={field.refs} job={job} compact/>
          </li>)}
        </ul>}
      </article>;
    })}
  </section>;
}
function BriefContent({ draft: d, job, version, layout, editorial }: { draft: BriefDraft; job: Job; version: number; layout?: ReturnType<typeof researchLayoutSections>; editorial?: ResearchEditorial }) {
  const article = d.kind === 'literature' && !d.readingLayout && d.sections[0]?.title === articleOpening;
  const appendix = d.sections.filter(s => s.title === guidelineSection || s.title === timelineSection);
  const chapters = article ? d.sections.filter(s => !appendix.includes(s)) : d.sections;
  const gapParagraphs = savedGapParagraphs(job, version);
  const gapText = (title: string) => gapParagraphs.filter(row => row.sectionTitle === title)
    .map(row => <div className={css.faq} key={row.text}><p>{row.text}</p><Evidence refs={row.refs} job={job} compact/></div>);
  const otherGapSections = (titles: string[]) => [...new Set(gapParagraphs.map(row => row.sectionTitle))].filter(title => !titles.includes(title))
    .map(title => <section className={css.answerSection} key={title}><h3>{title}</h3>{gapText(title)}</section>);
  const sop = job.researchSop?.release?.version === version ? job.researchSop : undefined;
  const reader = sop?.reading;
  const comparison = reader?.comparison;
  const fourOutcomes = d.readingLayout === 'narrative' && Boolean(d.outcomes?.length);
  const coverage = sop?.coverage ?? [];
  const highlights = <CoverageCards title={fourOutcomes ? '四项结局与依据' : '逐问回答与证据边界'}
    rows={fourOutcomes ? coverage.slice(0, 4) : coverage} job={job}/>;
  const extraCoverage = fourOutcomes && <CoverageCards title="补充问题与证据边界" rows={coverage.slice(4)} job={job}/>;
  const guideTable = !!sop?.guidelineComparison?.length && <section className={css.answerSection}>
    <h3>中外指南对照</h3>
    {sop.guidelineComparison.map(row => <article key={row.url + row.location} className={css.faq}>
      <h4><a href={row.url} target="_blank" rel="noreferrer">{row.name}</a></h4>
      <small>{[row.documentType, row.date, row.status, row.location, row.grade].filter(Boolean).join(' · ')}</small>
      <p>{row.population}。{row.recommendation}</p><Evidence refs={row.refs} job={job}/>
    </article>)}</section>;
  const sections = (items: BriefDraft['sections']) => items.map((s, index) => (
    <section className={css.answerSection} key={index}>
      <h3>{s.title}</h3>
      {article || d.readingLayout ? s.content.split('\n\n').map((paragraph, paragraphIndex) => <p key={paragraphIndex}>{paragraph}</p>) : <p>{s.content}</p>}
      {d.kind !== 'patient' && <Evidence refs={s.refs} job={job}/>}
      {gapText(s.title)}
      {d.kind === 'literature' && !article && Boolean(s.claimEvidence?.length) && <details className={css.review}><summary>逐项引文对应 · {s.claimEvidence!.length}项</summary>{s.claimEvidence!.map((claim, n) => <article className={css.faq} key={n}><p>{claim.claim}</p>{claim.reviewWarnings?.map((warning, m) => <p key={m}>待核实：{warning}</p>)}{claim.refs.length ? <Evidence refs={claim.refs} job={job}/> : <p>尚无直接引文，需继续核查。</p>}</article>)}<p>原文匹配不等于医学结论已审核</p></details>}
    </section>
  ));
  const timeline = !!reader?.milestones.length && <section className={css.answerSection}>
    <h3>{timelineSection}</h3>{reader.milestones.map(row => <article className={css.faq} key={row.date + row.title}>
      <small>{milestoneDateLabel(row)} · {row.kind}</small>
      <h4>{row.url ? <a href={row.url} target="_blank" rel="noreferrer">{row.title}</a> : row.title}</h4>
      <p>{row.contribution}</p>
      {row.relations?.map(relation => {
        const href = verifiedPublicLink(job.sources.find(source => source.id === relation.targetId)?.url);
        return <div className={css.faq} key={relation.targetId + relation.kind}>
          <strong>{relation.kind} · {href ? <a href={href} target="_blank" rel="noreferrer">{relation.targetTitle}</a> : relation.targetTitle}</strong>
          <p>{relation.detail}</p><Evidence refs={relation.refs} job={job} compact/>
        </div>;
      })}
      {row.relations === undefined && !!row.related?.length && <small>同一登记号的其他报告 · {row.related.join('、')}</small>}
      <Evidence refs={row.refs} job={job}/>
    </article>)}
  </section>;
  const questions = !!reader?.questions.length && <section className={css.answerSection}>
    <h3>优先研究问题</h3>{reader.questions.map(row => <article className={css.faq} key={row.question}>
      <h4>{row.question}</h4>{row.gapType && <small>{row.gapType}</small>}<p>{row.gap}</p>
      <p><strong>拟议设计　</strong>{row.design}</p><p><strong>所需数据　</strong>{row.data}</p>
      {row.bias && <p><strong>偏倚控制　</strong>{row.bias}</p>}
      <Evidence refs={row.refs} job={job}/>
    </article>)}
  </section>;
  const discussion = !!reader?.discussion?.length && <section className={css.answerSection}>
    <h3>读书会讨论与分工</h3>{reader.discussion.map(row => <article className={css.faq} key={row.role}>
      <small>{row.role}</small><h4>{row.topic}</h4><p>{row.action}</p><Evidence refs={row.refs} job={job}/>
    </article>)}
  </section>;
  const searchSummary = sop && researchSearchSummary(job);
  const directedReading = !!sop?.fullTextTargets?.length && <section className={css.answerSection}>
    <h3>按缺口补取正文</h3>{sop.fullTextTargets.map(target => {
      const paper = job.sources.find(source => source.id === target.paperSourceId);
      const attempt = job.fullTextAttempts?.find(item => item.paperSourceId === target.paperSourceId);
      const body = job.sources.find(source => source.literatureDocument?.paperSourceId === target.paperSourceId && source.literatureDocument.part === 'article');
      const url = verifiedPublicLink(body?.url ?? attempt?.publisherUrl ?? paper?.url);
      return <article className={css.faq} key={target.paperSourceId}><h4>{url ? <a href={url} target="_blank" rel="noreferrer">{paper?.name ?? target.paperSourceId}</a> : paper?.name ?? target.paperSourceId}</h4>
        <small>{body ? '已取得正文或选段' : attempt?.status ?? '尚未完成取得检查'}</small><p>{target.fields.join('、')}</p>
      </article>;
    })}
  </section>;
  const evidence = <>
    {!!d.outcomes?.length && <section className={css.answerSection}><h3>{fourOutcomes && coverage.length ? '逐试验结局核查' : '四项结局证据表'}</h3><div className={css.tableWrap}><table>
      <thead><tr><th scope="col">结局</th><th scope="col">研究与人群</th><th scope="col">发现与依据</th></tr></thead>
      <tbody>{d.outcomes.map((row, i) => <tr key={i}><th scope="row">{row.outcome}<small>{row.status}</small></th><td>{row.studyType}<small>{row.population} · {row.followUp}</small></td><td>{row.finding}<Evidence refs={row.refs} job={job}/></td></tr>)}</tbody>
    </table></div></section>}
    {d.kind === 'literature' && <section className={css.answerSection}><h3>文献证据表</h3>{d.papers.length ? <div className={css.tableWrap}><table><thead><tr><th>文献与类型</th><th>主要发现</th><th>局限与依据</th></tr></thead><tbody>{d.papers.map((p, i) => <tr key={i}><td><strong>{p.title}</strong><small>{p.year} · {p.studyType}</small></td><td>{p.finding}</td><td>{p.limitation}<Evidence refs={p.refs} job={job}/></td></tr>)}</tbody></table></div> : <p>本次尚未取得可列入的文献，请查看检索限制或补充资料。</p>}</section>}
    {d.checks.length > 0 && <section className={css.answerSection}><h3>{d.kind === 'medication' ? '用药资料核查清单' : '循证与待核对事项'}</h3><div className={css.checks}>{d.checks.map((c, i) => <article key={i}><div className={css.checkHeading}><h4>{c.item}</h4><span>{c.status}</span></div><p>{c.detail}</p><Evidence refs={c.refs} job={job}/></article>)}</div></section>}
    {d.faqs.length > 0 && <section className={css.answerSection}><h3>患者常见问题</h3>{d.faqs.map((f, i) => <article className={css.faq} key={i}><h4>{f.question}</h4><p>{f.answer}</p></article>)}</section>}
    {d.missing.length > 0 && <section className={css.answerSection}><h3>{gapParagraphs.length ? '原报告核对记录' : '需要补充或确认'}</h3><ul>{d.missing.map((x, i) => <li key={i}>{x}</li>)}</ul></section>}
    {d.evidenceReview && <details className={css.review}><summary>需求覆盖与数值依据 · {d.evidenceReview.quantities.length}条数值</summary><ul>{d.evidenceReview.coverage.map((c, i) => <li key={i}>{c.status === 'gap' ? '待补充' : '已对应正文'}：{c.requirement} · {c.note}</li>)}</ul>{d.evidenceReview.quantities.map((q, i) => <article className={css.faq} key={i}><h4>{q.claim}</h4><p>原文数值：{q.valueText}</p><p>适用条件：{q.conditions}</p><p>例外与待核对：{q.exceptions}</p><Evidence refs={q.refs} job={job}/></article>)}{d.evidenceReview.warnings.length > 0 && <ul>{d.evidenceReview.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>}<p>引用与数值来源检查不等于医学审核通过</p></details>}
    <details className={css.review}><summary>医务人员复核事项 · {d.reviewNotes.length}项</summary><ul>{d.reviewNotes.map((x, i) => <li key={i}>{x}</li>)}</ul>{d.kind === 'patient' && [...d.sections, ...d.faqs].map((f, i) => <Evidence key={i} refs={f.refs} job={job}/>)}</details>
  </>;
  if (editorial) {
    const full = editorial.purpose === 'full';
    return <>
      {editorialSectionsWithGaps(editorial, job, version).map((section, index) => <React.Fragment key={section.title}>
        <section className={css.answerSection}><h3>{section.title}</h3>{editorialParagraphs(section).map((paragraph, ordinal) => <div className={css.faq} key={ordinal}>
          <p>{paragraph.map((sentence, sentenceIndex) => <React.Fragment key={sentenceIndex}>
            {sentenceIndex > 0 && ' '}{sentence.text}{editorialLinks(job, sentence.refs).map(link => <React.Fragment key={link.key}>
              {' '}{link.href ? <a href={link.href} target="_blank" rel="noreferrer" title={link.title}>[{link.label}]</a> : <span>[{link.label}]</span>}
            </React.Fragment>)}
          </React.Fragment>)}</p>
          <Evidence refs={paragraph.flatMap(sentence => sentence.refs)} job={job} compact/>
        </div>)}</section>
        {full && index === 0 && comparison && <TrialComparisonTable comparison={comparison} job={job}/>}
        {full && index === 1 && guideTable}
      </React.Fragment>)}
      {full && searchSummary && <section className={css.answerSection}><h3>检索策略与证据范围</h3><p>{searchSummary}</p></section>}
      {!full && <p className={css.scopeNote}>完整检索、逐篇核查和引文定位可下载依据档案</p>}
      <details className={css.review}><summary>附录 · 原文、结局与证据表</summary>
        {!full && comparison && <TrialComparisonTable comparison={comparison} job={job}/>}{highlights}{extraCoverage}
        {timeline}{(!full || editorial.sections.length < 2) && guideTable}{directedReading}{evidence}
        {!full && searchSummary && <section className={css.answerSection}><h3>检索策略与证据范围</h3><p>{searchSummary}</p></section>}
      </details>
    </>;
  }
  if (layout) return <>
    {layout.sections.map(section => <section className={css.answerSection} key={section.title}>
      <h3>{section.title}</h3>{section.blocks.map((block, index) => <div className={css.faq} key={index}>
        {block.heading && <h4>{block.heading}</h4>}<p>{block.text}</p><Evidence refs={block.refs} job={job} compact/>
      </div>)}{gapText(section.title)}
    </section>)}
    {otherGapSections(layout.sections.map(section => section.title))}
    <details className={css.review}><summary>附录 · 原文、结局与证据表</summary>
      {comparison && <TrialComparisonTable comparison={comparison} job={job}/>}{highlights}{extraCoverage}
      {timeline}{guideTable}{directedReading}{evidence}
      {searchSummary && <section className={css.answerSection}><h3>检索策略与证据范围</h3><p>{searchSummary}</p></section>}
    </details>
  </>;
  if (reader) return <>
    {!!reader.lead.length && <section className={css.answerSection}><h3>{comparison && !comparison.kind ? articleOpening : '报告要点'}</h3>{reader.lead.map(row =>
      <div key={row.claim}><p>{row.claim}</p><Evidence refs={row.refs} job={job} compact={Boolean(comparison)}/></div>)}
    </section>}
    {comparison && <TrialComparisonTable comparison={comparison} job={job}/>}
    {!comparison && !!reader.highlights.length && <section className={css.answerSection}><h3>结局速览</h3>{reader.highlights.map(row =>
      <article className={css.faq} key={row.outcome}><h4>{row.outcome}</h4><p>{row.claim}</p><Evidence refs={row.refs} job={job}/></article>)}
    </section>}
    {sections(chapters.slice(comparison && reader.lead.length ? 1 : 0, 2))}{!fourOutcomes && highlights}
    {timeline}{guideTable}{sections(chapters.slice(2))}{questions}{discussion}
    {otherGapSections(chapters.slice(comparison && reader.lead.length ? 1 : 0).map(section => section.title))}
    {searchSummary && <section className={css.answerSection}><h3>检索策略与证据范围</h3><p>{searchSummary}</p></section>}
    <details className={css.review}><summary>附录 · 原文、结局与证据表</summary>{fourOutcomes && highlights}{extraCoverage}{directedReading}{evidence}</details>
  </>;
  return <>
    {sections(chapters.slice(0, 1))}{highlights}{extraCoverage}{sections(chapters.slice(1, 2))}{guideTable}{sections(chapters.slice(2))}
    {otherGapSections(d.sections.map(section => section.title))}
    {article ? <details className={css.review}><summary>附录 · 指南条文、时间线和证据表</summary>{sections(appendix)}{evidence}</details> : evidence}
  </>;
}
function LessonContent({ draft: d, job }: { draft: CaseDraft; job: Job }) {
  return <>
    {d.timeline.length > 0 && <section className={css.answerSection}><h3>病程时间线</h3>{d.timeline.map((entry, i) => <article className={css.faq} key={i}><h4>{entry.date}</h4><p>{entry.event}</p><Evidence refs={entry.refs} job={job}/></article>)}</section>}
    {d.conflicts.length > 0 && <section className={css.answerSection}><h3>资料冲突</h3>{d.conflicts.map((entry, i) => <article className={css.faq} key={i}><p>{entry.description}</p><Evidence refs={entry.refs} job={job}/></article>)}</section>}
    {Boolean(d.discussion?.length) && <section className={css.answerSection}><h3>病例讨论</h3><ol>{d.discussion!.map((question, i) => <li key={i}>{question}</li>)}</ol></section>}
    {d.slides.length > 0 && <section className={css.answerSection}><h3>教学提纲与逐页讲稿</h3>{d.slides.map((s, i) => <article className={css.lesson} key={i}><small>第 {i + 1} 页</small><h4>{s.title}</h4><ul>{s.bullets.map((b, n) => <li key={n}>{b}</li>)}</ul><details><summary>展开本页讲稿</summary><p>{s.notes}</p></details></article>)}</section>}
    {d.missing.length > 0 && <section className={css.answerSection}><h3>待补充资料</h3><ul>{d.missing.map((x, i) => <li key={i}>{x}</li>)}</ul></section>}
    <details className={css.review}><summary>复核事项与资料范围</summary><ul>{d.reviewNotes.map((x, i) => <li key={i}>{x}</li>)}</ul><p>本次已取得{job.sources.length}份来源，课件仍需医务人员复核。</p></details></>;
}
function BriefEditor({ value, change }: { value: BriefDraft; change(value: BriefDraft): void }) {
  return <div className={css.editor}><label>成果标题<TextInput value={value.title} onChange={e => change({ ...value, title: e.target.value })}/></label><label>摘要<TextArea rows={3} value={value.summary} onChange={e => change({ ...value, summary: e.target.value })}/></label>
    {value.sections.map((s, i) => <label key={'s' + i}>{s.title}<TextArea rows={4} value={s.content} onChange={e => change({ ...value, sections: value.sections.map((row, n) => n === i ? { ...row, content: e.target.value } : row) })}/></label>)}
    {value.papers.map((p, i) => <label key={'p' + i}>{p.title} · 主要发现<TextArea rows={3} value={p.finding} onChange={e => change({ ...value, papers: value.papers.map((row, n) => n === i ? { ...row, finding: e.target.value } : row) })}/></label>)}
    {value.checks.map((c, i) => <label key={'c' + i}>{c.item}<TextArea rows={3} value={c.detail} onChange={e => change({ ...value, checks: value.checks.map((row, n) => n === i ? { ...row, detail: e.target.value } : row) })}/></label>)}
    {value.faqs.map((f, i) => <label key={'f' + i}>{f.question}<TextArea rows={3} value={f.answer} onChange={e => change({ ...value, faqs: value.faqs.map((row, n) => n === i ? { ...row, answer: e.target.value } : row) })}/></label>)}
    <label>需要补充或确认 · 每行一项<TextArea rows={3} value={value.missing.join('\n')} onChange={e => change({ ...value, missing: e.target.value.split('\n').filter(Boolean) })}/></label>
  </div>;
}
type SavedRevision = Revision | BriefRevision;
function Reply({ revision, job, workspace, editable, edit }: { revision: SavedRevision; job: Job; workspace: string; editable: boolean; edit(draft: BriefDraft): void }) {
  const d = revision.draft; const brief = 'kind' in d;
  const sop = job.researchSop?.release?.version === revision.version ? job.researchSop.release : undefined;
  const editorial = 'researchEditorial' in revision ? revision.researchEditorial : undefined;
  const editorialIssue = !editorial && ((sop && job.researchSop?.editorialIssue) ||
    ('researchEditorialIssue' in revision ? revision.researchEditorialIssue : undefined));
  const layout = brief && !editorial ? ('researchLayout' in revision ? revision.researchLayout : undefined) ?? (sop ? researchLayoutSections(job, d) : undefined) : undefined;
  const reportLabel = editorial ? literatureReportLabel(editorial.purpose === 'full' ? undefined : editorial.purpose) : layout?.label;
  const formats = (brief && 'formats' in revision ? revision.formats : undefined) ?? sop?.formats ?? (brief ? ['docx', 'md', ...(d.evidenceReview ? ['json'] : []), ...(d.kind === 'patient' ? [] : ['csv'])] : ['docx', 'pptx', 'md', ...('design' in revision && revision.design ? ['html'] : [])]);
  return <article className={css.answer} aria-label="医学任务成果">
    <div className={css.answerMeta}><span><Stethoscope size={16}/>{reportLabel ?? '医生助手'}</span><small>v{revision.version} · {revision.author === 'doctor' ? '手动修订' : '助手生成'} · 待复核</small></div>
    <h2>{d.title}</h2>{!editorial && !layout && !(sop && job.researchSop?.reading?.lead.length) && <p className={css.summary}>{d.summary}</p>}
    {editorialIssue && <p className={css.scopeNote} role="status">{editorialIssue}</p>}
    {brief ? <BriefContent draft={d} job={job} version={revision.version} layout={layout} editorial={editorial}/> : <LessonContent draft={d} job={job}/>}
    <div className={css.resultActions}>{brief && <FormButton disabled={!editable} onClick={() => edit(structuredClone(d))}><FileText size={14}/>{editorial ? '编辑证据底稿' : '编辑内容'}</FormButton>}
      {formats.map(format => <a key={format} href={'/doctor-workbench/jobs/' + job.id + '/export' + query(workspace, '&version=' + revision.version + '&format=' + format)} download>下载{format === 'club.docx' ? '读书会短稿' : format === 'xlsx' ? 'Excel' : format === 'html' ? brief ? '证据时间线' : 'Design 源稿' : format === 'json' ? '依据档案' : format === 'docx' ? 'Word' : format === 'pptx' ? 'PPT' : format === 'csv' ? '表格CSV' : '文稿'}</a>)}</div>
  </article>;
}
function Panel({ retainConversation, renderSlot, SessionProvider }: Props & PropsRenderSlots<'doctor-workbench.conversation'>) {
  const [conversation, setConversation] = useState<SessionReference | null>(null);
  const held = useRef<SessionReference | null>(null);
  const opening = useRef<AbortController | null>(null);
  useEffect(() => () => {
    opening.current?.abort();
    held.current?.release();
  }, []);
  async function openNative(id: string, draft?: string) {
    opening.current?.abort();
    const pending = new AbortController();
    opening.current = pending;
    try {
      const reference = await retainConversation(id, pending.signal, draft);
      if (pending.signal.aborted) {
        reference.release();
        return;
      }
      held.current?.release();
      held.current = reference;
      setConversation(reference);
    } finally {
      if (opening.current === pending) opening.current = null;
    }
  }
  function back() {
    const reference = held.current;
    held.current = null;
    setConversation(null);
    reference?.release();
  }
  return <>
    <div className={css.workspacePage} hidden={conversation !== null}>
      <WorkbenchPages conversationOpen={conversation !== null} openNative={openNative}/>
    </div>
    {conversation && <SessionProvider key={conversation.sessionId} session={conversation}>
      {renderSlot('doctor-workbench.conversation', { back })}
    </SessionProvider>}
  </>;
}

function WorkbenchPages({ openNative, conversationOpen }: { openNative(id: string, draft?: string): Promise<void>; conversationOpen: boolean }) {
  const [boot, setBoot] = useState<Bootstrap>({ workspaces: [], agents: [] });
  const [workspace, setWorkspace] = useState('');
  const [kind, setKind] = useState<ChatKind>('chat');
  const [jobs, setJobs] = useState<Job[]>([]); const [job, setJob] = useState<Job | null>(null);
  const [text, setText] = useState(''); const [files, setFiles] = useState<File[]>([]);
  const [scope, setScope] = useState('public'); const [confirmed, setConfirmed] = useState(false);
  const [loading, setLoading] = useState(true); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const [casePage, setCasePage] = useState<{ workspaceId: string; jobId?: string } | null>(null);
  const [researchPage, setResearchPage] = useState(false);
  const [editing, setEditing] = useState<BriefDraft | null>(null); const [preview, setPreview] = useState(0);
  const lifetime = useRef<AbortController | null>(null); const epoch = useRef(0);
  const container = useRef<HTMLElement>(null); const composer = useRef<HTMLTextAreaElement | null>(null); const fileInput = useRef<HTMLInputElement>(null); const confirmInput = useRef<HTMLInputElement>(null);
  const running = active(job); const selected = (job?.kind ?? kind) === 'chat' ? freeChat : modules.find(m => m.kind === (job?.kind ?? kind)) ?? freeChat;
  const currentAgent = boot.agents.find(a => a.id === (job?.agentId ?? builtinDoctorId));
  const currentModel = job?.model ?? currentAgent?.model;
  const allRevisions: SavedRevision[] = job ? [...job.revisions, ...(job.briefRevisions ?? [])].sort((a, b) => a.version - b.version) : [];
  const latest = allRevisions.at(-1);
  useEffect(() => {
    const abort = new AbortController(); lifetime.current = abort;
    request<Bootstrap>('/bootstrap', undefined, abort.signal).then(data => {
      setBoot(data); setWorkspace(data.workspaces[0]?.id ?? '');
    }).catch(e => { if (!abort.signal.aborted) setError(e instanceof Error ? e.message : '工作台读取失败'); }).finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => { abort.abort(); epoch.current++; };
  }, []);
  useEffect(() => {
    if (!workspace || conversationOpen) return;
    const abort = new AbortController();
    request<{ jobs: Job[] }>('/jobs' + query(workspace), undefined, abort.signal).then(data => { if (!abort.signal.aborted) setJobs(data.jobs); }).catch(e => { if (!abort.signal.aborted) setError(e.message); });
    return () => abort.abort();
  }, [workspace, casePage, conversationOpen]);
  useEffect(() => { container.current?.scrollTo({ top: 0 }); }, [job?.id, workspace, casePage]);
  useEffect(() => {
    if (!job || !running) return;
    const abort = new AbortController(); let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try { const next = await request<Job>('/jobs/' + job.id + query(workspace), undefined, abort.signal); if (!abort.signal.aborted) accept(next); }
      catch (e) { if (!abort.signal.aborted) setError(e instanceof Error ? e.message : '状态读取失败'); }
      if (!abort.signal.aborted) timer = setTimeout(poll, 2000);
    };
    timer = setTimeout(poll, 500);
    return () => { abort.abort(); clearTimeout(timer); };
  }, [job?.id, job?.phase, workspace]);
  function accept(next: Job) { setJob(next); setJobs(rows => [next, ...rows.filter(x => x.id !== next.id)]); }
  async function run(action: () => Promise<void>) {
    const generation = epoch.current; setBusy(true); setError('');
    try { await action(); } catch (e) { if (generation === epoch.current) setError(e instanceof Error ? e.message : '操作未完成'); }
    finally { if (generation === epoch.current) setBusy(false); }
  }
  function home(next?: ChatKind) {
    setJob(null); setText(''); setFiles([]); setEditing(null); setPreview(0); setError(''); if (next) setKind(next);
    container.current?.scrollTo({ top: 0 }); composer.current?.focus();
  }
  function switchWorkspace(id: string) { epoch.current++; setWorkspace(id); setJobs([]); setConfirmed(false); home(); }
  function load(id: string) {
    void run(async () => {
      const generation = epoch.current; const next = await request<Job>('/jobs/' + id + query(workspace), undefined, lifetime.current?.signal);
      if (generation !== epoch.current) return;
      if (next.native && next.sessionId) { await openNative(next.sessionId); return; }
      if (next.flow !== 'conversation' || next.kind === 'case') { setCasePage({ workspaceId: workspace, jobId: id }); return; }
      accept(next); setKind(modules.find(m => m.kind === next.kind)?.kind ?? 'chat'); setText(''); setFiles([]); setEditing(null); setPreview(0);
    });
  }
  const canSend = !busy && !running && !editing && Boolean(workspace && currentAgent && text.trim() && (job || confirmed));
  const sendHint = !job && text.trim() && !confirmed ? '请先勾选输入框内的资料范围确认，再发送' : !currentAgent ? '该任务的助手暂不可用' : '';
  function send() {
    if (!job && text.trim() && !confirmed) { setError('请先确认本次仅使用公开或虚构资料'); confirmInput.current?.focus(); return; }
    if (!canSend) return;
    const message = text.trim(); const generation = epoch.current;
    void run(async () => {
      if (job) {
        const updated = await request<Job>('/jobs/' + job.id + '/revise' + query(workspace), { agentId: job.agentId ?? builtinDoctorId, instruction: message }, lifetime.current?.signal);
        if (generation === epoch.current) { accept(updated); setText(''); setPreview(0); }
      } else {
        const created = await request<Job>('/jobs' + query(workspace), { flow: 'conversation', kind, notes: message, scope, confirmed, files: await Promise.all(files.map(fileData)) }, lifetime.current?.signal);
        if (generation !== epoch.current) return; accept(created); setText(''); setFiles([]);
        const started = await request<Job>('/jobs/' + created.id + '/start' + query(workspace), { agentId: builtinDoctorId }, lifetime.current?.signal);
        if (generation === epoch.current) accept(started);
      }
    });
  }
  function action(name: string) {
    if (!job) return;
    void run(async () => { const updated = await request<Job>('/jobs/' + job.id + '/' + name + query(workspace), name === 'start' ? { agentId: job.agentId ?? builtinDoctorId } : {}, lifetime.current?.signal); accept(updated); });
  }
  async function openProjectConversation(kind: 'chat' | 'literature', draft: string) {
    const prepared = await request<Job>('/native' + query(workspace), { kind, agentId: builtinDoctorId, scope: 'synthetic', confirmed: true }, lifetime.current?.signal);
    await openNative(prepared.sessionId!, draft);
  }
  if (researchPage) return <ResearchProjectPage key={workspace} workspaceId={workspace}
    workspaceTitle={boot.workspaces.find(entry => entry.id === workspace)?.title ?? '工作区'} onExit={() => setResearchPage(false)}
    onLiterature={draft => openProjectConversation('literature', draft)} onWriting={draft => openProjectConversation('chat', draft)}
    openEvidence={async id => {
      const linked = await request<Job>('/jobs/' + id + query(workspace), undefined, lifetime.current?.signal);
      if (!linked.sessionId) throw Error('这份历史报告可通过对应版本下载');
      await openNative(linked.sessionId);
    }}/>;
  if (casePage) return <CaseWorkflow {...casePage} openSession={openNative} onExit={id => { setCasePage(null); if (id !== workspace) switchWorkspace(id); home(); }}/>;
  if (!loading && !job) return <NativeHome boot={boot} workspace={workspace} setWorkspace={switchWorkspace} jobs={jobs} open={load} openCase={() => setCasePage({ workspaceId: workspace })} openResearch={() => setResearchPage(true)} openNative={openNative} problem={error} reload={() => void run(async () => { const data = await request<Bootstrap>('/bootstrap'); setBoot(data); if (!workspace) setWorkspace(data.workspaces[0]?.id ?? ''); })}/>;
  const turns = job?.turns ?? [];
  return <section className={css.workbench} aria-label="医生工作台" ref={container}>
    <header className={css.header}><div className={css.identity}><span className={css.identityIcon}><Stethoscope size={22}/></span><div><h1>医生工作台</h1><p>iPolloWork · 医学资料与专业成果</p></div></div>
      <div className={css.context}><label>工作区<FormSelect aria-label="工作区" value={workspace} disabled={busy || Boolean(editing)} onChange={e => switchWorkspace(e.target.value)}>{boot.workspaces.map(w => <option key={w.id} value={w.id}>{w.title}</option>)}{!boot.workspaces.length && <option value="">请先创建工作区</option>}</FormSelect></label>
        <FormButton aria-label="刷新工作台" disabled={busy} onClick={() => void run(async () => { const b = await request<Bootstrap>('/bootstrap'); setBoot(b); if (workspace) setJobs((await request<{ jobs: Job[] }>('/jobs' + query(workspace))).jobs); })}><RefreshCw size={16}/></FormButton></div>
    </header>
    {error && <p role="alert" className={css.error}>{error}</p>}
    {loading ? <div className={css.loading} role="status">正在连接医生工作台…</div> : <main className={css.main}>
      {!job ? <>
        <section className={css.hero}><div className={css.heroCopy}><span className={css.eyebrow}>医学专业工作空间</span><h2>iPolloWork 医生工作台</h2><p>查资料、做教学、写患教，从一句话开始</p></div><div className={css.medicalMotif} aria-hidden="true"><Stethoscope size={58} strokeWidth={1.2}/><Plus size={21}/><span/><Plus size={15}/></div></section>
        <div className={css.modules} aria-label="医学功能模块">{modules.map(m => <button key={m.kind} aria-pressed={kind === m.kind} className={css.module} disabled={busy || !workspace} onClick={() => { setKind(m.kind); composer.current?.focus(); }}><m.icon size={20}/><span>{m.title}<small>{m.output}</small></span></button>)}</div>
        <div className={css.modeRow}><FormButton variant={kind === 'chat' ? 'primary' : undefined} aria-pressed={kind === 'chat'} onClick={() => { setKind('chat'); composer.current?.focus(); }}><MessagesSquare size={15}/>自由对话</FormButton><span>日常问答直接聊，需要专业成果时选择对应模块</span></div>
      </> : <div className={css.conversationHeading}><FormButton onClick={() => home()} disabled={busy || Boolean(editing)}><Plus size={15}/>新对话</FormButton><span>{selected.title}</span><div className={css.headingActions}><small>{statusLabel(job)}</small>{job.sessionId && <FormButton disabled={busy} onClick={() => void run(() => openNative(job.sessionId!))}>查看工作台对话<ArrowRight size={14}/></FormButton>}</div></div>}
      {job && <div className={css.conversation} aria-label="医学对话">
        {turns.map((turn, i) => {
          const revisions = allRevisions.filter(r => r.turnId === turn.id); const response = revisions.at(-1); const current = i === turns.length - 1;
          return <React.Fragment key={turn.id}><div className={css.userMessage}><small>{selected.short}</small><p>{turn.text}</p></div>
            {job.kind === 'chat' && turn.reply && <article className={css.answer} aria-label="医生助手回复"><div className={css.answerMeta}><span><Stethoscope size={16}/>医生助手</span><small>模型：{modelName(turn.model ?? currentModel)}</small></div><div className={css.chatBody}><MarkdownText text={turn.reply} labels={markdownLabels} omitHtml/></div></article>}
            {response && (current ? <Reply revision={response} job={job} workspace={workspace} editable={!busy && !running && response.version === latest?.version} edit={setEditing}/> : <details className={css.previousAnswer}><summary><Stethoscope size={15}/>{response.draft.title}<small>v{response.version} · 已保存</small></summary><Reply revision={response} job={job} workspace={workspace} editable={false} edit={setEditing}/></details>)}
          </React.Fragment>;
        })}
        {!turns.length && latest && <Reply revision={latest} job={job} workspace={workspace} editable={!busy && !running} edit={setEditing}/>}
        {running && <div className={css.execution} role="status"><Stethoscope size={18}/><div><strong>{job.phase === 'input-required' ? '助手需要你确认' : job.kind === 'chat' ? '医生助手正在回复' : '医生助手正在整理'}</strong><p>{job.phase === 'input-required' ? '打开原生对话处理确认后，任务会继续。' : job.message ?? (job.kind === 'chat' ? '正在等待模型回复，回复会直接显示在当前对话中。' : job.sources.length ? '已取得' + job.sources.length + '份资料，正在形成' + selected.output : '正在读取需求并取得所需依据，成果将在这里显示。')}</p></div><FormButton disabled={busy} onClick={() => action('cancel')}><Square size={12}/>停止</FormButton></div>}
        {job.cancelled && <div className={css.execution} role="status"><div><strong>已请求停止本轮生成</strong><p>原有资料与成果版本已保留，可以继续提问或修改。</p></div></div>}
        {!running && !job.cancelled && job.phase === 'failed' && <div className={css.execution}><div><strong>本次任务尚未完成</strong><p>{job.message ?? '可打开原生对话查看原因，已有资料与成果会保留。'}</p></div><FormButton disabled={busy} onClick={() => action('start')}>继续生成</FormButton></div>}
        {!running && job.phase === 'ready' && <FormButton onClick={() => action('start')} disabled={busy || !currentAgent}>开始处理已保存的问题</FormButton>}
        {job.sources.length > 0 && <details className={css.sourceDrawer}><summary><BookOpen size={15}/>本次资料与实际取得的依据 · {job.sources.length}份</summary>{job.sources.map(s => <details key={s.id}><summary>[{s.id}] {s.name}{s.acquired ? ' · ' + ({ abstract: '摘要', metadata: '题录', fulltext: '正文片段', label: '说明书节选', results: '试验已发布结果' })[s.acquired] : ''}</summary>{s.url && <a href={s.url} target="_blank" rel="noreferrer">打开原始来源</a>}<pre>{s.text}</pre></details>)}</details>}
        {allRevisions.length > 1 && <details className={css.versionHistory}><summary>查看历史成果 · {allRevisions.length}个版本</summary><div className={css.versionButtons}>{allRevisions.map(r => <FormButton key={r.version} onClick={() => setPreview(preview === r.version ? 0 : r.version)}>v{r.version} · {r.author === 'doctor' ? '手动修订' : '助手生成'}</FormButton>)}</div>{preview > 0 && allRevisions.find(r => r.version === preview) && <Reply revision={allRevisions.find(r => r.version === preview)!} job={job} workspace={workspace} editable={false} edit={setEditing}/>}</details>}
      </div>}
      {editing && job ? <section className={css.editPanel}><div className={css.sectionHeading}><h2>编辑当前成果</h2><small>保存后生成新版本，原稿保留</small></div><BriefEditor value={editing} change={setEditing}/><div className={css.resultActions}><FormButton variant="primary" disabled={busy} onClick={() => void run(async () => { const updated = await request<Job>('/jobs/' + job.id + '/save' + query(workspace), { baseVersion: revisionCount(job), draft: editing }, lifetime.current?.signal); accept(updated); setEditing(null); })}>保存新版本</FormButton><FormButton disabled={busy} onClick={() => setEditing(null)}>取消修改</FormButton></div></section> :
      <section className={css.composerArea} aria-label="医学问题输入">
        {!job && <div className={css.moduleIntro}><selected.icon size={17}/><strong>{selected.title}</strong><span>{kind === 'chat' ? '交流方式：' : '将形成：'}{selected.output}</span></div>}
        <div className={css.composer} ref={node => { composer.current = node?.querySelector("textarea") ?? null; }}><TextArea aria-label={job ? '继续提问或修改要求' : '描述医学问题'} value={text} rows={job ? 3 : 4} maxLength={6000} disabled={busy || running} onChange={e => setText(e.target.value)} placeholder={job ? '继续追问，或告诉助手需要怎样修改…' : selected.placeholder} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }}/>
          {files.length > 0 && <div className={css.attachments}>{files.map((f, i) => <span key={f.name + i}><FileText size={13}/>{f.name}<button aria-label={'移除资料 ' + f.name} disabled={busy} onClick={() => setFiles(rows => rows.filter((_, n) => n !== i))}><X size={12}/></button></span>)}</div>}
          {!job && <label className={css.scopeConfirm}><input ref={confirmInput} type="checkbox" checked={confirmed} onChange={e => { setConfirmed(e.target.checked); if (error === '请先确认本次仅使用公开或虚构资料') setError(''); }}/>我确认本次仅使用公开或虚构资料</label>}
          <div className={css.composerFooter}><div className={css.composerTools}>{!job && <><input ref={fileInput} type="file" hidden multiple accept=".pdf,.docx,.txt,.md,.csv,.tsv,.json" aria-label="附加公开或虚构资料" onChange={e => { const incoming = Array.from(e.target.files ?? []); if (files.length + incoming.length > 10) { setError('每个任务最多附加10份资料'); return; } if (incoming.some(f => f.size > 8 * 1024 * 1024)) { setError('每份资料需小于8 MB'); return; } setFiles(rows => [...rows, ...incoming]); e.target.value = ''; }}/><FormButton aria-label="附加资料" disabled={busy} onClick={() => fileInput.current?.click()}><Paperclip size={16}/><span>附加资料</span></FormButton></>}<div className={css.assistantInfo}><small><Stethoscope size={13}/>{currentAgent?.name ?? '尚未配置医生助手'}</small><span title={currentModel ? currentModel.provider + ' / ' + currentModel.model : undefined}>模型：<strong>{modelName(currentModel)}</strong></span></div></div><FormButton variant="primary" aria-label="发送医学问题" aria-describedby={sendHint ? 'medical-send-hint' : undefined} disabled={!canSend} onClick={send}><ArrowUp size={16}/>发送</FormButton></div>
          {sendHint && <p className={css.sendHint} id="medical-send-hint" role="status">{sendHint}</p>}
        </div>
        {!job && <div className={css.composerSettings}><small>沿用主软件的模型</small><details><summary>资料设置</summary><div><label>资料范围<FormSelect value={scope} onChange={e => setScope(e.target.value)}><option value="public">公开资料与通用问题</option><option value="synthetic">虚构或合成资料</option></FormSelect></label></div></details></div>}
        {!job && <div className={css.examples}>{selected.examples.map(example => <button key={example} onClick={() => { setText(example); composer.current?.focus(); }} disabled={busy}>{example}<ArrowRight size={13}/></button>)}</div>}
        {job && <p className={css.scopeNote}>{job.kind === 'chat' ? '自由对话支持连续追问。需要文件成果时，可在新对话中选择对应模块。' : '成果依据实际取得的资料整理，仍需医务人员复核。'}</p>}
      </section>}
      {!job && <><section className={css.workflowEntry}><span className={css.workflowIcon}><ClipboardList size={23}/></span><div><h3>病例教学 · 完整流程</h3><p>导入资料 → 时间线与冲突核对 → 教学课件与讲稿 → 编辑、留存版本</p></div><FormButton disabled={!workspace || busy} onClick={() => setCasePage({ workspaceId: workspace })}>进入病例教学<ArrowRight size={14}/></FormButton></section>
        <section className={css.recent}><div className={css.sectionHeading}><h2>最近对话与任务</h2><span>按工作区保留资料与成果</span></div>{jobs.length ? <div className={css.jobs}>{jobs.slice(0, 8).map(j => <button key={j.id} onClick={() => load(j.id)} disabled={busy}><FileText size={16}/><span>{j.title}<small>{label(j.kind)} · {statusLabel(j)}</small></span><small>{j.kind === 'chat' ? '对话' : revisionCount(j) ? 'v' + revisionCount(j) : '待生成'}</small><ArrowRight size={14}/></button>)}</div> : <p className={css.empty}>从一个医学问题开始，资料和成果将保留在当前工作区。</p>}</section>
        <p className={css.policy}><ShieldCheck size={14}/>当前使用所选助手的模型和工具，仅用于公开或虚构资料。真实敏感资料需完成院内部署与授权配置。</p></>}
    </main>}
  </section>;
}
interface ClientContext extends NativeUiContext {
  effect(fn: () => (() => void)): unknown;
  slots: { inject(name: string, fn: () => unknown): unknown; register(meta: Record<string, unknown>, component: unknown): () => void; };
  layout: { selectPanel(panel: string): void };
  locale: { register(name: string, language: string, labels: Record<string, string>): () => void };
}
export const inject = ['slots', 'layout', 'locale', 'sessions', 'conversation', 'sidebarRight', 'sidebarRightTabs'];
export function apply(ctx: ClientContext): void {
  const retainConversation = registerNativeMedical(ctx, Reply, BriefEditor, LessonContent);
  ctx.effect(() => ctx.locale.register('@local/doctor-workbench', 'zh', { title: '医生工作台' }));
  ctx.effect(() => ctx.locale.register('@local/doctor-workbench', 'en', { title: 'Doctor Workbench' }));
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: 'doctor-workbench',
    children: { 'doctor-workbench.conversation': { kind: 'single', scope: 'session' } },
    inject: (): Props => ({ retainConversation }),
  }, Panel));
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: 'doctor-workbench', order: 9, locale: '@local/doctor-workbench', label: () => '医生工作台' }, () => <Stethoscope size={18} strokeWidth={1.65}/>));
  ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({ name: 'plugins.bundle.config', key: '@local/doctor-workbench' }, () => <FormButton onClick={() => ctx.layout.selectPanel('doctor-workbench')}>打开医生工作台</FormButton>));
}

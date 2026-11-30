import React, { useId, useState } from 'react';
import { FormButton, TextInput } from '../../_shared/ui/controls.tsx';
import { researchWorkflow, researchWorkflowActions, type ResearchGap } from './research-workflow.ts';
import { verifiedPublicLink } from './research-intent.ts';
import { sourceEvidenceLink, sourceReadingLevel } from './source-access.ts';
import { canSaveResearchGap, gapPreviewSources, matchesGapPreview, researchGapPrompt, type ResearchGapPreview } from './research-gap.ts';
import { scopeComparisonGroups, scopeDecisionLabel } from './research-scope-comparison.ts';
import type { EvidenceRef, Job, Source } from './types.ts';
import css from './research-workflow.module.css';

const searchStatus: Record<string, string> = {
  found: '已取得新来源', duplicate: '已入库，复用', empty: '无匹配', failed: '查询失败',
  capacity: '容量已满', partial: '部分服务失败', 'link-only': '仅确认入口', 'no-new': '旧记录无新增',
};

function SourceReferences({ refs, sources, label }: { refs: EvidenceRef[]; sources: Map<string, Source>; label: string }) {
  if (!refs.length) return null;
  return <details className={css.records}><summary>{label}</summary><ul>{refs.map((ref, index) => {
    const source = sources.get(ref.sourceId);
    const location = ref.location;
    const href = sourceEvidenceLink(source, location?.page);
    return <li key={index}>
      {href ? <a href={href} target="_blank" rel="noreferrer">[{ref.sourceId}] {source?.name}</a> : <span>[{ref.sourceId}] {source?.name}</span>}
      {location && <p>{[sourceReadingLevel(source), location.heading, location.page ? `第 ${location.page} 页` : undefined, `第 ${location.paragraph} 段`,
        location.table && (location.tableRow ? `${location.table} 第 ${location.tableRow} 行` : location.table)].filter(Boolean).join(' · ')}</p>}
      <blockquote className={css.quote}>{ref.quote}</blockquote>
    </li>;
  })}</ul></details>;
}

function GapItem({ gap, sources, disabled, canAct, prepare }: {
  gap: ResearchGap; sources: Map<string, Source>; disabled: boolean; canAct: boolean; prepare(prompt: string): Promise<void>;
}) {
  const [pmid, setPmid] = useState('');
  const target = gap.target;
  const validPmid = !pmid.trim() || /^[0-9]{6,9}$/u.test(pmid.trim());
  const sourceIds = [...new Set(target?.sourceIds ?? gap.sourceIds)];
  return <li><details className={css.gapItem}>
    <summary>{gap.title}</summary>
    <p>{gap.status}{gap.detail && <> · {gap.detail}</>}</p>
    {target?.kind === 'field' && !gap.refs?.length && Boolean(sourceIds.length) && <p>所属结局的参考来源</p>}
    <ul className={css.sourceLinks}>{sourceIds.map(id => {
      const source = sources.get(id);
      const href = verifiedPublicLink(source?.url);
      return <li key={id}>{href ? <a href={href} target="_blank" rel="noreferrer">[{id}] {source?.name}</a> : `[${id}] ${source?.name ?? ''}`}</li>;
    })}</ul>
    <SourceReferences refs={gap.refs ?? []} sources={sources} label="查看已定位原文"/>
    {gap.url && <a href={gap.url} target="_blank" rel="noreferrer">查看原始出处</a>}
    {canAct && target && <div className={css.gapActions}>
      {target.kind === 'field' && !target.trial && <label>指定 PMID（可选）<TextInput value={pmid} inputMode="numeric" maxLength={9}
        onChange={event => setPmid(event.target.value)} disabled={disabled} aria-invalid={!validPmid}/></label>}
      <FormButton size="sm" disabled={disabled || !validPmid} onClick={() => void prepare(researchGapPrompt(target.id, pmid.trim() || undefined))}>定向补取</FormButton>
      {!validPmid && <span role="status">请输入 6 至 9 位数字 PMID</span>}
    </div>}
  </details></li>;
}

function GapGroup({ label, gaps, sources, disabled, canAct, prepare }: {
  label: string; gaps: ResearchGap[]; sources: Map<string, Source>; disabled: boolean; canAct: boolean; prepare(prompt: string): Promise<void>;
}) {
  if (!gaps.length) return null;
  return <details className={css.details}>
    <summary>{label} · {gaps.length} 项</summary>
    <ul className={css.gaps}>{gaps.map((gap, index) => <GapItem key={gap.target?.id ?? index} gap={gap}
      sources={sources} disabled={disabled} canAct={canAct} prepare={prepare}/>)}</ul>
  </details>;
}

function GapPreview({ preview, sources, canSave, disabled, confirm }: {
  preview: ResearchGapPreview; sources: Map<string, Source>; canSave: boolean; disabled: boolean; confirm(): Promise<void>;
}) {
  return <section className={css.preview} aria-label="补证差异">
    <h4>补证差异</h4>
    <p className={css.gapTitle}>{preview.title}</p>
    <dl className={css.diff}>
      <div><dt>原报告 v{preview.baseVersion}</dt><dd>{preview.field ? [preview.field.before.status, preview.field.before.finding ?? preview.field.before.needed].filter(Boolean).join(' · ')
        : preview.newSourceIds.length ? '目标材料在该版本尚未入库' : '沿用该版的材料取得记录'}</dd></div>
      <div><dt>补证预览</dt><dd>{[preview.field?.after.status ?? preview.status, preview.field?.after.finding ?? preview.detail].filter(Boolean).join(' · ')}</dd></div>
    </dl>
    {preview.paragraph && <p className={css.state}>正文将补入「{preview.paragraph.sectionTitle}」，并同步更新该项证据表。</p>}
    {preview.newSourceIds.length > 0 && <ul className={css.sourceLinks}>{preview.newSourceIds.map(id => {
      const source = sources.get(id);
      const href = verifiedPublicLink(source?.url);
      return <li key={id}>{href ? <a href={href} target="_blank" rel="noreferrer">新增 [{id}] {source?.name}</a> : `新增 [${id}] ${source?.name ?? ''}`}</li>;
    })}</ul>}
    <SourceReferences label="查看预览所用原文" refs={preview.field?.after.refs ?? []} sources={sources}/>
    {canSave ? <FormButton size="sm" variant="primary" disabled={disabled} onClick={() => void confirm()}>核对后另存</FormButton>
      : <p className={css.state}>当前报告版本保留</p>}
  </section>;
}

export function ResearchWorkflowPanel({ job, running, canAct, viewVersion, onPrepare, onConfirm }: {
  job: Job; running: boolean; canAct: boolean; viewVersion?: number;
  onPrepare(prompt: string): Promise<'applied' | 'preserved' | 'blocked'>;
  onConfirm(preview: ResearchGapPreview): Promise<void>;
}) {
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const sop = job.researchSop;
  const workflow = researchWorkflow(job);
  const card = sop?.card;
  const preview = job.researchGapPreview;
  const currentPreview = preview?.baseVersion === sop?.release?.version && viewVersion === preview?.baseVersion ? preview : undefined;
  const canSavePreview = Boolean(currentPreview && matchesGapPreview(job, currentPreview) && canSaveResearchGap(job, currentPreview));
  const savedChange = sop?.gapChanges?.find(change => change.version === viewVersion);
  const scopeComparison = job.briefRevisions?.find(revision => revision.version === viewVersion)?.researchScopeComparison;
  const sources = new Map((currentPreview ? gapPreviewSources(job, currentPreview) : job.sources).map(source => [source.id, source]));
  const sourceName = (id: string) => {
    const source = sources.get(id);
    const label = `[${id}]${source?.name ? ` ${source.name}` : ''}`;
    const href = verifiedPublicLink(source?.url);
    return href ? <a href={href} target="_blank" rel="noreferrer">{label}</a> : label;
  };
  const cardFields: [string, string | undefined][] = card ? [
    ['调研目的', card.purpose], ['人群', card.population], ['干预或暴露', card.intervention], ['比较', card.comparison],
    ['结局或关注点', card.outcomes.join('、')], ['检索范围', [card.period, card.languages].filter(Boolean).join(' · ')],
    ['纳入条件', card.include.join('；')], ['排除条件', card.exclude.join('；')], ['待确认假设', card.assumptions.join('；')],
    ...Object.entries(sop?.frameworkDetails ?? {}),
  ] : [];

  async function prepare(prompt: string) {
    setBusy(true);
    setFeedback('');
    try {
      const result = await onPrepare(prompt);
      setFeedback(result === 'applied' ? '操作指令已填入对话输入框，确认后发送' : result === 'preserved'
        ? '已保留输入框里的草稿和附件。处理完当前草稿后可再试' : '当前对话正在提交，请稍后重试');
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : '暂时无法填入对话，请重试');
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    if (!currentPreview || !canSavePreview || !canAct || running || busy) return;
    setBusy(true);
    setFeedback('');
    try {
      await onConfirm(currentPreview);
      setFeedback(`补证结果已另存为 v${currentPreview.baseVersion + 1}`);
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : '补证结果暂未保存，请重试');
    } finally {
      setBusy(false);
    }
  }

  return <section className={css.panel} aria-labelledby={id}>
    <header className={css.header}><h3 id={id}>文献调研流程</h3>{sop && <span>{workflow.completed} / {workflow.stages.length} 步完成</span>}</header>
    {!sop && <p className={css.state}>{running ? '正在处理本次文献问题，七步流程建立后可在此查看进度'
      : job.briefRevisions?.length ? '这份文献报告没有七步调研记录，可以继续查看报告、来源和导出'
        : '在对话中提出公开医学问题并要求生成循证调研报告，即可建立调研任务卡'}</p>}
    {sop && <>
      <p className={css.state} aria-live="polite">{sop.release ? `任务当前已保存 v${sop.release.version}`
        : sop.pause && !running ? `第 ${sop.pause.step} 步已暂停 · ${sop.pause.reason}。已有资料已保留，可切换模型后继续`
          : workflow.next ? `${job.phase === 'input-required' ? '等待对话确认' : running ? '调研进行中' : '等待继续'} · 下一环节 ${workflow.next.name}` : '已保存全部阶段记录，等待确认导出'}
        {running && sop.release ? ' · 正在处理本轮请求' : ''}
        {!running && job.phase === 'failed' && job.message && <> · {job.message}</>}</p>
      {workflow.snapshotChanged && <p className={css.state}>本任务的来源已更新，可以补取原始材料并重新核对后另存</p>}
      {scopeComparison && <details className={css.details}>
        <summary>范围复筛差异 · v{scopeComparison.baseVersion} → v{scopeComparison.currentVersion}</summary>
        <p className={css.state}>原范围 {scopeComparison.beforePeriod ?? '未记录'} · 新范围 {scopeComparison.afterPeriod}
          {scopeComparison.restriction && <> · {scopeComparison.restriction}</>}</p>
        {scopeComparisonGroups(scopeComparison).map(({ status, rows }) => rows.length ? <details key={status} className={css.records}>
          <summary>{status} · {rows.length} 篇或项</summary>
          <ul>{rows.map(row => <li key={row.after?.sourceId ?? row.before?.sourceId}>
            <div>{sourceName(row.after?.sourceId ?? row.before!.sourceId)}</div>
            <p>原版 · {scopeDecisionLabel(row.before)}{row.before && <> · {row.before.reason}</>}</p>
            <p>新版 · {scopeDecisionLabel(row.after)}{row.after && <> · {row.after.reason}</>}</p>
          </li>)}</ul>
        </details> : <p key={status} className={css.state}>{status} · 0 篇或项</p>)}
      </details>}
      {card && <details className={css.details}><summary>任务卡与 {sop.intent?.framework ?? 'PICO'}</summary>
        <p className={css.question}>{sop.question}</p>
        <dl className={css.card}>{cardFields.filter(([, value]) => value).map(([label, value], index) =>
          <div key={index}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      </details>}
      <details className={css.details}><summary>查看七步记录</summary>
        <ol className={css.steps}>{workflow.stages.map(stage => <li key={stage.step}>
          <div className={css.stepTitle}><strong>{stage.name}</strong><span>{stage.record?.status ?? (stage === workflow.next ? '待继续' : '待开始')}</span></div>
          {stage.record?.summary && <p>{stage.record.summary}</p>}
          {stage.step === 2 && Boolean(sop.searches?.length) && <details className={css.records}><summary>分层检索记录 · {sop.searches!.length} 次</summary>
            <ul>{sop.searches!.map((row, index) => <li key={index}><div>{row.layer} · {searchStatus[row.status] ?? '状态待核对'}</div>
              <p>{row.query.value}{row.recall ? ` · ${row.recall}` : ''}{row.followUpFrom ? ` · 来自 [${row.followUpFrom}]` : ''}</p>
              {row.sourceIds.length > 0 && <p>{row.sourceIds.map(id => `[${id}]`).join(' ')}</p>}
              {row.message && <p>{row.message}</p>}</li>)}</ul>
          </details>}
          {stage.step === 3 && workflow.screeningCounts && <details className={css.records}>
            <summary>逐篇{ sop.screening ? '复筛' : '初筛' } · {workflow.screeningCounts.map(({ decision, count }) => `${decision} ${count}`).join('、')}</summary>
            <ul>{(sop.screening ?? sop.preliminaryScreening ?? []).map(row => <li key={row.sourceId}><div>{row.decision} · {sourceName(row.sourceId)}</div><p>{row.reason}</p></li>)}</ul>
          </details>}
          {stage.step === 4 && sop.quality && <details className={css.records}><summary>质量评价 · {sop.quality.length} 份</summary>
            {sop.qualitySummary && <p>完成研究初评 {sop.qualitySummary.appraised} 份 · 资料不足 {sop.qualitySummary.unresolved} 份 · 登记 {sop.qualitySummary.registry} 项 · 官方文件 {sop.qualitySummary.official} 份</p>}
            <ul>{sop.quality.map(row => <li key={row.sourceId}><div>{sourceName(row.sourceId)}</div>
              <p>{row.certainty} · {row.design}</p><p>{row.role}</p><p>{row.limitation}</p>
              {row.methodRefs?.length || row.limitationRefs?.length ? <>
                <SourceReferences refs={row.methodRefs ?? []} sources={sources} label="设计与用途依据"/>
                <SourceReferences refs={row.limitationRefs ?? []} sources={sources} label="局限依据"/>
              </> : <SourceReferences refs={[row.basis]} sources={sources} label="查看评价依据"/>}
            </li>)}</ul>
          </details>}
          {stage.step === 5 && sop.comparisons && <details className={css.records}><summary>跨研究核查 · {sop.comparisons.length} 个维度</summary>
            <ul>{sop.comparisons.map(row => <li key={row.aspect}><div>{row.aspect} · {row.status}</div><p>{row.explanation}</p><p>{row.handling}</p>
              {row.refs.length > 0 && <p>{[...new Set(row.refs.map(ref => `[${ref.sourceId}]`))].join(' ')}</p>}</li>)}</ul>
          </details>}
        </li>)}</ol>
      </details>
      {currentPreview && <GapPreview preview={currentPreview} sources={sources} canSave={canSavePreview}
        disabled={!canAct || running || busy} confirm={confirm}/>}
      {savedChange && <p className={css.state}>本版已按「{savedChange.title}」补证另存 · 原报告 v{savedChange.baseVersion}</p>}
      <GapGroup label="原始材料待补或待查" gaps={workflow.materials} sources={sources} canAct={canAct} disabled={running || busy} prepare={prepare}/>
      <GapGroup label="有依据待核对与证据不足" gaps={workflow.evidence} sources={sources} canAct={canAct} disabled={running || busy} prepare={prepare}/>
      {canAct && !canSavePreview && workflow.actions.length > 0 && <div className={css.actions} aria-label="继续文献调研">
        {workflow.actions.map(key => <FormButton key={key} size="sm" disabled={running || busy} onClick={() => void prepare(researchWorkflowActions[key].prompt)}>{researchWorkflowActions[key].label}</FormButton>)}
      </div>}
      {feedback && canAct && <p className={css.state} role="status">{feedback}</p>}
    </>}
  </section>;
}

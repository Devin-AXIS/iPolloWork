import type { Job } from './types.ts';

export function patientRequest(job: Job): string {
  return job.turns?.at(-1)?.text || job.notes;
}

// A conversion names the former deliverable too; only its requested destination sets the format.
function patientFormatRequest(job: Job): string {
  return patientRequest(job).split(/改成|改为|转换成|整理成|换成|写成/).at(-1)!
    .replace(/(?:不要|不用|无需|不需要|不必|不再|不附|取消|删除|去掉)[^，。；\n]{0,12}(?:问答|FAQs?)/gi, '');
}

export function patientCommunication(job: Job): boolean {
  return /共同决策|共同做决定|沟通话术|沟通脚本|对话脚本|门诊话术|医患对话|shared[ -]decision|communication script/i.test(patientFormatRequest(job));
}

export function patientFaqRequested(job: Job): boolean {
  const text = patientFormatRequest(job).replace(/《[^》]*》/g, '').replace(/(?:官方|指南|附件|原文|资料)(?:的)?问答/g, '资料');
  return /(?:^|写|生成|制作|整理|输出|提供|附上|附|补充|列出|给我|给出|要)(?:\s|一份|一组|一些|[\d一二两三四五六七八九十]+(?:个|条|组)?|患者|常见|简短|通俗|的|关于[^，。；\n]{1,24}的)*(?:问答|FAQs?)/i.test(text)
    || /(?:以|用|采用)(?:问答|FAQs?)(?:形式|方式)?|(?:列|写|给出|提供)[^，。；\n]{0,24}问题(?:及|和|与)(?:回答|答案)|(?:回答|解答)(?:以下|下列|这些|上述)问题/i.test(text);
}

export function requestedPatientFaqCount(job: Job): number | undefined {
  if (!patientFaqRequested(job)) return undefined;
  const text = patientFormatRequest(job).replace(/《[^》]*》/g, '');
  // A list of questions the patient may ask is not a count for a separate FAQ appendix.
  const qaText = text.replace(/([\d]{1,2}|十一|十二|[一二两三四五六七八九十])\s*(?:个|条)\s*[^，。；\n]{0,18}?问题(?!\s*(?:及|和|与)(?:回答|答案))/g, '患者提问清单');
  return requestedCount({ ...job, notes: qaText, turns: [] }, 'faqs');
}

export function patientArticle(job: Job): boolean {
  return /公众号|文章|科普文|宣教文案/.test(patientFormatRequest(job)) && !patientCommunication(job) && !patientFaqRequested(job);
}

/** Explicit deliverable sizes come from user turns, never retrieved source text. */
export function requestedCount(job: Job, type: 'slides' | 'faqs'): number | undefined {
  const chinese: Record<string, number> = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10, 十一: 11, 十二: 12 };
  const pattern = type === 'slides' ? /([\d]{1,2}|十一|十二|[一二两三四五六七八九十])\s*页/ : /([\d]{1,2}|十一|十二|[一二两三四五六七八九十])\s*(?:个|条)\s*(?:简短|常见|患者|通俗)?\s*(?:问答|问题|FAQ)/i;
  const turns = [job.notes, ...(job.turns ?? []).map(t => t.text)].reverse();
  for (const turn of turns) {
    const text = type === 'slides' ? turn.replace(/第\s*(?:\d+|[一二两三四五六七八九十]+)\s*页/g, '') : turn;
    const match = text.match(pattern);
    if (match) { const value = Number(match[1]) || chinese[match[1]!]; if (value && value <= 12) return value; }
  }
  return undefined;
}

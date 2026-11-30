import type { Job } from './types.ts';

/** Native tool history already carries the acquired text; do not repeat every full source on every step. */
export function sourceContext(job: Job): string {
  if (!job.native) return JSON.stringify(job.sources.map(s => ({ sourceId: s.id, name: s.name, sha256: s.sha256, url: s.url, acquired: s.acquired, text: s.text })), null, 2);
  return JSON.stringify(job.sources.map(s => ({ sourceId: s.id, name: s.name, url: s.url, acquired: s.acquired, characters: s.text.length, ...(s.evidence ? { publisher: s.evidence.publisher, region: s.evidence.region, edition: s.evidence.edition, selection: s.evidence.selection, currentness: s.evidence.currentness } : {}) })))
    + '\n以上仅为已取得来源目录，不是引文正文。原文在本会话的检索/导入工具结果中；需要核对或历史中已无原文时，用medical_sources_read只读取所需sourceIds。不能根据目录或模型记忆补写引文。';
}

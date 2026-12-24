export const casePublishJsonGuidance = '工具参数必须是合法 JSON。字符串中的普通双引号、反斜杠和换行必须按 JSON 规则转义，引用保留原文。';
export const casePublishRetryPrompt = '上一请求提交病例教学成果时，medical_case_publish 的参数未能解析为 JSON，工具尚未执行。请保留当前任务、版本、材料和用户要求，重新调用这个工具，输出完整且合法的 JSON 参数。' + casePublishJsonGuidance;
export const casePublishFailureMessage = '模型提交病例教学成果时返回了无效的 JSON，本次提交未保存。';

export function isCasePublishJsonFailure(failure?: { code?: unknown; message?: unknown }): boolean {
  // DSH 0.2.3-alpha.3 reports invalid tool arguments under their own code; sessions recorded earlier keep MALFORMED_RESPONSE.
  return (failure?.code === 'INVALID_TOOL_ARGUMENTS' || failure?.code === 'MALFORMED_RESPONSE') && typeof failure.message === 'string' &&
    failure.message.startsWith('Tool call "medical_case_publish":');
}

/** The case form reports only the latest settled turn belonging to this submission. */
export function latestCasePublishJsonFailure(page: unknown, submittedAt: string): boolean {
  const records = (page as { records?: { event?: { type?: string; time?: number; data?: {
    reason?: { kind?: string; error?: { code?: unknown; message?: unknown } };
  } } }[] } | undefined)?.records;
  const end = records?.filter(record => record.event?.type === 'turn/end').at(-1)?.event;
  return end?.time !== undefined && end.time >= Date.parse(submittedAt) &&
    end.data?.reason?.kind === 'error' && isCasePublishJsonFailure(end.data.reason.error);
}

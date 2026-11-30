export interface WorkbenchAiTask {
  sessionId: string;
  text: string;
  state: 'queued' | 'running' | 'needs-input' | 'completed' | 'stopped' | 'failed';
}

export const workbenchAiStatus = {
  queued: ['AI 任务已排队', 'AI task queued'],
  running: ['AI 正在处理', 'AI is working'],
  'needs-input': ['AI 任务需要确认', 'AI task needs your input'],
  completed: ['AI 已完成处理', 'AI task completed'],
  stopped: ['AI 任务已停止', 'AI task stopped'],
  failed: ['AI 任务未完成', 'AI task did not finish'],
} satisfies Record<WorkbenchAiTask['state'], readonly [string, string]>

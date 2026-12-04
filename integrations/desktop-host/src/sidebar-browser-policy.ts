import type { ToolExecution } from '@deepseek-ai/dsh-tools'

const inspectionActions = new Set(['help', 'snapshot', 'read', 'screenshot', 'wait', 'waitForSelector',
  'waitForLoadState', 'waitForURL', 'waitForNavigation'])

function readsPage(args: unknown): boolean {
  return args !== null && typeof args === 'object' && 'action' in args &&
    typeof args.action === 'string' && inspectionActions.has(args.action)
}

/** General tab inspection is enabled by default. Dedicated plugins perform business actions. */
export function sidebarBrowserGuard(exec: Pick<ToolExecution, 'name' | 'arguments'>): string | undefined {
  if (exec.name !== 'sidebar_page') return
  const args = exec.arguments
  if (readsPage(args)) return
  if (args && typeof args === 'object' && 'action' in args && args.action === 'batch' &&
    'batch' in args && Array.isArray(args.batch) && args.batch.length > 0 && args.batch.every(readsPage)) return
  return '通用侧栏工具用于读取当前标签。视频号发布、同步和回复请使用已绑定账号的视频号工具。'
}

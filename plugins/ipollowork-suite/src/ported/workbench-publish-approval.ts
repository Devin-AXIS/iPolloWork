import { AsyncLocalStorage } from 'node:async_hooks'
import type { Context } from '@deepseek-ai/cordis'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-user-approval'

/** An authenticated workbench click gets one decision for its exact tool call. */
export function workbenchPublishApproval() {
  let pending: { details: string; resolve: (allowed: boolean) => void } | undefined
  let asked = false
  const answer = (allowed: boolean): boolean => {
    if (!pending) return false
    const { resolve } = pending
    pending = undefined
    resolve(allowed)
    return true
  }
  return {
    get details() { return pending?.details },
    answer,
    async request(details: string, signal: AbortSignal): Promise<boolean> {
      if (asked || signal.aborted) return false
      asked = true
      const decision = Promise.withResolvers<boolean>()
      pending = { details, resolve: decision.resolve }
      const cancel = () => { answer(false) }
      signal.addEventListener('abort', cancel, { once: true })
      try { return await decision.promise }
      finally { signal.removeEventListener('abort', cancel) }
    },
  }
}

interface PublishQuestions {
  ask(input: {
    agent: NonNullable<ToolExecution['agent']>
    signal: AbortSignal
    questions: {
      id: string
      question: string
      detail: string
      options: { label: string }[]
      intent: { kind: 'approval'; approve: string; reject: string }
    }[]
  }): Promise<{ answers: { id: string; selected: string[] }[] }>
}

type WorkbenchApproval = ReturnType<typeof workbenchPublishApproval>
const currentApproval = new AsyncLocalStorage<{ callId: ToolCallId; approval: WorkbenchApproval }>()

/** Only the owner workbench route supplies this context. It is absent in model tool arguments. */
export function withWorkbenchPublishApproval<T>(callId: ToolCallId, approval: WorkbenchApproval, run: () => T): T {
  return currentApproval.run({ callId, approval }, run)
}

export async function confirmSocialWrite(
  ctx: Context, exec: ToolExecution, toolName: string, reason: string, details: string, signal: AbortSignal,
  publication = false,
): Promise<boolean> {
  const workbench = currentApproval.getStore()
  if (workbench && workbench.callId === exec.callId) return workbench.approval.request(details, signal)
  if (publication) {
    // Final publication requires the owning UI's decision, including in sessions with automatic tool approval.
    const questions: PublishQuestions | undefined = ctx.get('userQuestions')
    if (!exec.agent || !questions || signal.aborted) return false
    const approve = '确认发布'
    const reject = '取消'
    const response = await questions.ask({ agent: exec.agent, signal, questions: [{
      id: exec.callId,
      question: reason,
      detail: details,
      options: [{ label: approve }, { label: reject }],
      intent: { kind: 'approval', approve, reject },
    }] }).catch(() => undefined)
    return !signal.aborted && response?.answers.length === 1 && response.answers[0]?.id === exec.callId
      && response.answers[0].selected.length === 1 && response.answers[0].selected[0] === approve
  }
  return Boolean(exec.agent && await ctx.get('approval')?.request({
    agent: exec.agent, callId: exec.callId, toolName, reason, displayReason: { en: details, 'zh-CN': details }, signal,
  }) === 'allowed-once')
}

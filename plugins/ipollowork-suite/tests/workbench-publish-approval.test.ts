import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import { confirmSocialWrite, withWorkbenchPublishApproval, workbenchPublishApproval } from '../src/ported/workbench-publish-approval.ts'

const callId = 'publish-call' as ToolCallId
const exec = { callId, agent: {} } as ToolExecution
const tool = 'ipollo_douyin_browser'
const text = '核对测试账号和作品'

test('a verified workbench publication needs one matching user decision', async () => {
  const ctx = { get: () => { throw Error('DSH asks only inside an AI turn') } } as unknown as Context
  const approval = workbenchPublishApproval()
  assert.equal(approval.answer(true), false)
  const waiting = withWorkbenchPublishApproval(callId, approval, () => confirmSocialWrite(
    ctx, exec, tool, '发布作品', text, new AbortController().signal,
  ))
  assert.equal(approval.details, text)
  assert.equal(approval.answer(true), true)
  assert.equal(await waiting, true)
  assert.equal(approval.answer(true), false)
  assert.equal(await approval.request(text, new AbortController().signal), false)
})

test('publication in an AI conversation demands the owning UI decision even with automatic tool approval', async () => {
  let answer = { id: callId, selected: ['取消'] }
  const ctx = {
    get: (name: string) => {
      assert.equal(name, 'userQuestions', 'automatic tool approval cannot grant publication')
      return { ask: async ({ questions }: { questions: { detail: string; id: string }[] }) => {
        assert.equal(questions[0]?.id, callId)
        assert.equal(questions[0]?.detail, text)
        return { answers: [answer] }
      } }
    },
  } as unknown as Context
  const signal = new AbortController().signal
  assert.equal(await confirmSocialWrite(ctx, exec, tool, '发布作品', text, signal, true), false)
  answer = { id: 'other-call' as ToolCallId, selected: ['确认发布'] }
  assert.equal(await confirmSocialWrite(ctx, exec, tool, '发布作品', text, signal, true), false)
  answer = { id: callId, selected: ['确认发布'] }
  assert.equal(await confirmSocialWrite(ctx, exec, tool, '发布作品', text, signal, true), true)
})

test('disconnecting cancels confirmation and unrelated tools use DSH approval', async () => {
  let agentRequests = 0
  const ctx = { get: () => ({ request: async () => { agentRequests++; return 'rejected' } }) } as unknown as Context
  const approval = workbenchPublishApproval()
  const disconnected = new AbortController()
  const waiting = withWorkbenchPublishApproval(callId, approval, () => confirmSocialWrite(ctx, exec, tool, '发布作品', text, disconnected.signal))
  const independent = await confirmSocialWrite(ctx, exec, tool, '发布作品', text, new AbortController().signal)
  assert.equal(independent, false)
  assert.equal(agentRequests, 1)
  disconnected.abort()
  assert.equal(await waiting, false)
  assert.equal(approval.details, undefined)
  assert.equal(approval.answer(true), false)
})

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { latestChatReply, modelName } from '../src/chat.ts';

const event = (seq: number, content: unknown[], rest = {}) => ({ type: 'event', event: { type: 'assistant/message', seq, surfaceOp: 'append', data: { message: { role: 'assistant', content, source: { kind: 'model', provider: 'ipollo-official-deepseek', model: 'deepseek-v4-pro', secret: 'do-not-expose' } }, ...rest } } });

test('shows only visible committed assistant replies after this user turn', () => {
  const page = { records: [
    event(2, [{ type: 'text', text: '旧轮回复' }]),
    { type: 'event', event: { type: 'user/message', seq: 5, data: { message: { role: 'user', content: [{ type: 'text', text: '内部完整任务提示词' }] } } } },
    event(6, [{ type: 'thinking', text: '隐藏推理' }]),
    event(7, [{ type: 'text', text: '中间工具规划' }, { type: 'tool-call', name: 'a-tool' }]),
    event(8, [{ type: 'text', text: '你好，我是医生助手。' }, { type: 'thinking', text: '隐藏内容' }]),
    { type: 'event', event: { type: 'tool/result', seq: 9, data: { secret: 'do-not-expose' } } },
    event(10, [{ type: 'text', text: '已中断的残稿' }], { interrupted: true }),
  ] };
  assert.deepEqual(latestChatReply(page, 4), { reply: '你好，我是医生助手。', replySeq: 8, model: { provider: 'ipollo-official-deepseek', model: 'deepseek-v4-pro' } });
  assert.equal(latestChatReply(page, 8), undefined);
  assert.equal(modelName(latestChatReply(page, 4)?.model), 'DeepSeek V4 Pro');
});

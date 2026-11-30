import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sourceQuote } from '../src/source-quote.ts';

test('aligns typographic quotation marks to exact source characters without accepting paraphrases or changed numbers', () => {
  const original = 'The average doesn’t match a “single” reading—see 7.6%.\nPlease check.';
  assert.equal(sourceQuote(original, 'The average doesn\'t match a "single" reading—see 7.6%.'), 'The average doesn’t match a “single” reading—see 7.6%.');
  assert.equal(sourceQuote(original, '7.6%. Please check.'), '7.6%.\nPlease check.');
  assert.equal(sourceQuote(original, 'The average doesn’t match a “single” reading—see 7.8%.'), undefined);
  assert.equal(sourceQuote(original, 'The mean is unlike one measurement'), undefined);
  assert.equal(sourceQuote('−5 mg', '-5 mg'), undefined, 'do not rewrite mathematical signs');
  assert.equal(sourceQuote('−5 mg', '5 mg'), undefined, 'do not drop a negative sign');
  assert.equal(sourceQuote('95 mg', '5 mg'), undefined, 'do not match the end of another number');
  assert.equal(sourceQuote('−5 mg and later 5 mg', '5 mg'), '5 mg', 'continue to a later valid match');
  assert.equal(sourceQuote('😀 原文：Ａ１Ｃ 7.6%', 'A1C 7.6%'), 'Ａ１Ｃ 7.6%');
});

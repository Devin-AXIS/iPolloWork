import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../business/service/server.mjs';

test('serves selected Douyin draft media through signed playback URLs', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ipw-douyin-preview-'));
  const service = await startServer({ dataDir: directory, workspaceRoot: directory });
  const { origin, token, operations } = service;
  const authorization = 'Bearer ' + token;
  const video = Buffer.from('0000ftypisom-test-preview');
  const png = Buffer.from('89504e470d0a1a0a0000000049454e44ae426082', 'hex');
  const upload = async (name, contentType, body) => {
    const response = await fetch(origin + '/api/media', {
      method: 'POST', headers: { authorization, 'content-type': contentType, 'x-file-name': name }, body,
    });
    assert.equal(response.status, 200);
    return (await response.json()).asset;
  };
  try {
    const { account } = operations.browser.connect({});
    const movie = await upload('preview.mp4', 'video/mp4', video);
    assert.equal(movie.extension, undefined, 'video records keep the original stored shape');
    const cover = await upload('cover.png', 'image/png', png);
    const { draft } = operations.saveDraft({ accountId: account.id, title: '预览', text: '', assetId: movie.id, previewCoverId: cover.id });
    assert.equal(draft.previewCoverId, cover.id);
    assert.throws(() => operations.saveDraft({ accountId: account.id, title: '', text: '', assetId: cover.id }), /请选择已导入的视频/);
    const updated = operations.saveDraft({ ...draft, previewCoverId: undefined }).draft;
    assert.equal(updated.previewCoverId, cover.id, 'editing an existing draft preserves its cover');
    assert.equal(operations.saveDraft({ ...draft, previewCoverId: '' }).draft.previewCoverId, undefined);

    const state = await fetch(origin + '/api/state', { headers: { authorization } }).then(response => response.json());
    const urlFor = asset => new URL(state.assets.find(item => item.id === asset.id).previewUrl, origin);
    const movieUrl = urlFor(movie), coverUrl = urlFor(cover);
    const response = await fetch(movieUrl, { headers: { range: 'bytes=4-7' } });
    assert.equal(response.status, 206);
    assert.equal(response.headers.get('content-range'), 'bytes 4-7/' + video.length);
    assert.equal(response.headers.get('content-type'), 'video/mp4');
    assert.equal(await response.text(), 'ftyp');
    assert.equal((await fetch(movieUrl, { headers: { range: 'bytes=' + video.length + '-' } })).status, 416);
    const image = await fetch(coverUrl);
    assert.equal(image.status, 200);
    assert.equal(image.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
    assert.equal((await fetch(new URL(movieUrl.pathname, origin))).status, 401);
    movieUrl.searchParams.set('expires', '9999999999999');
    assert.equal((await fetch(movieUrl)).status, 401);
  } finally {
    await service.close();
    await rm(directory, { recursive: true, force: true });
  }
});

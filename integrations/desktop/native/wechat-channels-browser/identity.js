(() => {
  if (location.origin !== 'https://channels.weixin.qq.com' || !document.body) return null;
  if (/^\/(?:login\.html|platform\/login(?:\/.*)?)$/.test(location.pathname)) {
    // Chromium's top-level navigation can briefly pass through login before restoring a session.
    if (document.body.innerText.includes('扫码') || document.querySelector('img[src*="qrcode"]')) return { kind: 'qr' };
    return null;
  }
  if (!/^\/platform(?:\/home)?\/?$/.test(location.pathname)) return null;
  const lines = document.body.innerText.slice(0, 24_000).split('\n').map(line => line.trim()).filter(Boolean);
  const marker = lines.findIndex(line => /^视频号\s*ID\s*[:：]/i.test(line));
  if (marker < 1 || !lines.some(line => line === '发表视频' || line === '昨日数据')) return null;
  const id = lines[marker].replace(/^视频号\s*ID\s*[:：]\s*/i, '') || lines[marker + 1];
  const name = lines[marker - 1] === '申请认证' ? lines[marker - 2] : lines[marker - 1];
  if (!name || name.length > 100 || !id || !/^[A-Za-z0-9_-]{1,100}$/.test(id)) return null;
  return { kind: 'identity', id, name };
})();

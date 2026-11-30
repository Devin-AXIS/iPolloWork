import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findOpenVersions } from '../src/open-versions.ts';

const doi = '10.1234/article';
const pdf = 'https://repository.test/article.pdf';
const email = 'robot@library.test';

test('DOI discovery keeps licensed and unverified candidates separate from actual full text', async () => {
  const requests: URL[] = [];
  const fetcher: typeof fetch = async input => {
    const url = new URL(input instanceof Request ? input.url : input);
    requests.push(url);
    if (url.hostname === 'api.crossref.org') return Response.json({ message: { DOI: doi.toUpperCase(),
      license: [{ URL: 'https://creativecommons.org/licenses/by/4.0/', 'content-version': 'vor' }],
      link: [
        { URL: 'https://publisher.test/subscription', 'content-version': 'tdm' },
        { URL: 'https://127.0.0.1/private', 'content-version': 'vor' },
        { URL: pdf, 'content-version': 'vor' },
      ] } });
    if (url.hostname === 'api.unpaywall.org') return Response.json({ doi, oa_locations: [
      { url_for_pdf: pdf, version: 'publishedVersion' },
      { url_for_landing_page: 'https://repository.test/author-manuscript', version: 'acceptedVersion' },
    ] });
    throw Error('候选地址不得自动打开');
  };
  const found = await findOpenVersions(doi, AbortSignal.timeout(3000), fetcher, email);
  assert.deepEqual(requests.map(url => url.searchParams.get('email')), [null, email]);
  assert.deepEqual(found.locations, [
    { provider: 'Crossref', url: pdf, version: '出版版', license: 'CC BY 4.0' },
    { provider: 'Unpaywall', url: 'https://repository.test/author-manuscript', version: '录用稿' },
  ]);
  assert.deepEqual(found.services.map(x => x.status), ['已查询', '已查询']);
  assert.ok(!JSON.stringify(found).includes(email));
});

test('an unconfigured service and mismatched DOI cannot supply evidence candidates', async () => {
  let calls = 0;
  const check = await findOpenVersions(doi, AbortSignal.timeout(1000), async () => {
    calls++;
    return Response.json({ message: { DOI: '10.1234/wrong', link: [{ URL: pdf }] } });
  });
  assert.equal(calls, 1);
  assert.deepEqual(check.locations, []);
  assert.deepEqual(check.services.map(x => x.status), ['读取失败', '未配置']);
});

test('Crossref can identify an open publisher landing page with an unspecified version', async () => {
  const primary = 'https://publisher.test/record';
  const check = await findOpenVersions(doi, AbortSignal.timeout(3000), async () => Response.json({
    message: { DOI: doi, resource: { primary: { URL: primary } },
      license: [{ URL: 'http://creativecommons.org/licenses/by/4.0/', 'content-version': 'unspecified' }],
      link: [{ URL: 'https://publisher.test/deposit', 'content-version': 'vor', 'intended-application': 'similarity-checking' }] },
  }));
  assert.deepEqual(check.locations, [
    { provider: 'Crossref', url: primary, version: '版本待核', license: 'CC BY 4.0' },
  ]);
  assert.equal(check.services[1]?.status, '未配置');
});

import { expect, it } from 'vitest'
import { sidebarBrowserGuard } from '../src/sidebar-browser-policy.ts'

it('allows page inspection and dedicated account tasks while keeping generic browser writes off by default', () => {
  for (const request of [{ action: 'snapshot' }, { action: 'read' },
    { action: 'batch', batch: [{ action: 'snapshot' }, { action: 'read' }] }]) {
    expect(sidebarBrowserGuard({ name: 'sidebar_page', arguments: request })).toBeUndefined()
  }
  for (const request of [{ action: 'upload' }, { action: 'download' }, { action: 'eval' }, { action: 'click' },
    { action: 'batch', batch: [{ action: 'snapshot' }, { action: 'type' }] }]) {
    expect(sidebarBrowserGuard({ name: 'sidebar_page', arguments: request })).toBeDefined()
  }
  expect(sidebarBrowserGuard({ name: 'ipollo_wechat_channels_browser', arguments: { jobId: 'publish' } })).toBeUndefined()
})

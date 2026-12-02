import { z } from 'zod'

export const enterpriseDesktopMessage = z.object({
  type: z.literal('ipollo-enterprise-desktop'),
  id: z.uuid(),
  operation: z.enum(['seal', 'unseal', 'open', 'close', 'clear', 'wechat-channels-open', 'wechat-channels-close',
    'xiaohongshu-browser', 'xiaohongshu-browser-cancel', 'social-video-browser', 'social-video-browser-cancel']),
  value: z.unknown().optional(),
})
export type EnterpriseDesktopMessage = z.infer<typeof enterpriseDesktopMessage>

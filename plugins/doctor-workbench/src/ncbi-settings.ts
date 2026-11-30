import type { NativeContext } from './types.ts';

export interface NcbiSettings { email?: string; apiKey?: string }
/** Resolve through the native provider at call time; never include values in errors. */
export async function ncbiSettings(ctx: Pick<NativeContext, 'get'>): Promise<NcbiSettings> {
  const provider = ctx.get?.('credentials') as { resolve(ref: string): Promise<{ value: string } | undefined> } | undefined;
  let email: string | undefined; let apiKey: string | undefined;
  try {
    email = (await provider?.resolve('NCBI_EMAIL'))?.value ?? process.env.NCBI_EMAIL;
    apiKey = (await provider?.resolve('NCBI_API_KEY'))?.value ?? process.env.NCBI_API_KEY;
  } catch { throw Error('无法读取 NCBI 联系配置，请检查本地凭据服务'); }
  email = email?.trim(); apiKey = apiKey?.trim();
  if (email && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || /@example\.(?:com|org|net)$/i.test(email))) throw Error('NCBI 联系邮箱格式无效或仍为示例值');
  if (apiKey && (/\s/.test(apiKey) || apiKey.length > 256)) throw Error('NCBI API Key 格式无效');
  return { ...(email ? { email } : {}), ...(apiKey ? { apiKey } : {}) };
}

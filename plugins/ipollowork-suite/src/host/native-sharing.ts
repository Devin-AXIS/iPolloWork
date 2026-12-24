/** Delegate session sharing to the mounted DSH service; no transcript copies or relay implementation. */
import { z } from 'zod'
import { SuiteError } from './errors.ts'
import type { AccountService } from './account.ts'
import type { ProjectRoster } from '../shared/enterprise.ts'
const audienceSchema=z.discriminatedUnion('kind',[z.object({kind:z.literal('link')}),z.object({kind:z.literal('team'),enterpriseId:z.string()}),z.object({kind:z.literal('departments'),enterpriseId:z.string(),departmentIds:z.array(z.string()).min(1).max(500)}),z.object({kind:z.literal('members'),enterpriseId:z.string(),userIds:z.array(z.string()).min(1).max(500)})])
export interface NativeSharing {
  identity(request: Record<string,never>):Promise<{state:string;relay:string;subjectId?:string}>
  setRelay(request:{relayUrl:string}):Promise<unknown>
  list():Promise<{shares:readonly {shareId:string;sessionTitle:string;link:string;online:boolean}[]}>
  create(request:{sessionId:string;sessionTitle:string;sessionMode:'view'|'write';allowsFork:boolean;accessMode:'selected';allowedSubjectIds:string[]}):Promise<{link:string;shareId:string}>
  stop(request:{shareId:string}):Promise<unknown>
}
/**
 * Select the account's sharing server and inspect its native owner credential.
 * @param service - Native sharing service, absent when its plugin is disabled.
 * @param account - Current account whose server and identity sharing must use.
 * @returns Whether native sharing already verifies the same account.
 */
export async function configureNativeSharing(service: NativeSharing | undefined, account: Pick<AccountService, 'state'>): Promise<{ok: true; ready: boolean}> {
  if (!service) throw new SuiteError('NATIVE_SHARING_DISABLED', 409)
  const owner = await account.state()
  if (owner.status !== 'signed-in') throw new SuiteError('IPW_SIGN_IN_REQUIRED', 401)
  await service.setRelay({relayUrl: owner.origin})
  const identity = await service.identity({})
  return {ok: true, ready: identity.state === 'verified' && identity.subjectId === owner.user.id}
}
export async function sharingStatus(service:NativeSharing|undefined,account:Pick<AccountService,'request'>) {
  if(!service)return{ready:false,reason:'NATIVE_SHARING_DISABLED',shares:[]}
  return{ready:true,reason:null,...await account.request('/api/v1/liveshare/shares') as {shares:unknown[]}}
}
export async function createNativeShare(service:NativeSharing|undefined,input:unknown,account:Pick<AccountService,'request'|'state'>){
  const request=z.object({projectId:z.string().min(1).max(200),sessionId:z.string().min(1).max(200),title:z.string().trim().min(1).max(120),role:z.enum(['view','participate'])}).parse(input)
  if(!service)throw new SuiteError('NATIVE_SHARING_DISABLED',409)
  const identity=await service.identity({})
  const owner=await account.state()
  if(owner.status!=='signed-in'||identity.state!=='verified'||identity.relay!==owner.origin||identity.subjectId!==owner.user.id)throw new SuiteError('NATIVE_SHARING_LOGIN_REQUIRED',409)
  const intent=z.object({intent:z.string()}).parse(await account.request('/api/v1/liveshare/intents',request))
  const created=await service.create({sessionId:request.sessionId,sessionTitle:request.title,sessionMode:request.role==='view'?'view':'write',allowsFork:request.role==='participate',accessMode:'selected',allowedSubjectIds:[intent.intent]})
  return {...created,link:owner.origin+'/s/'+encodeURIComponent(created.shareId)}
}

/** Redeem only the native host's PKCE challenge against the currently connected account. */
export async function authorizeNativeShare(account:Pick<AccountService,'state'|'request'>,input:unknown){
  const {authorizeUrl}=z.object({authorizeUrl:z.url()}).parse(input)
  const owner=await account.state(),url=new URL(authorizeUrl)
  if(owner.status!=='signed-in'||url.origin!==owner.origin||url.pathname!=='/__liveshare/owner-authorize')throw new SuiteError('IPW_INVALID_INPUT',400)
  const state = z.string().regex(/^[A-Za-z0-9_-]{22}$/).parse(url.searchParams.get('state'))
  return account.request('/api/v1/liveshare/authorize',{state,challenge:url.searchParams.get('code_challenge'),instanceKey:url.searchParams.get('instance')})
}

/** Stop an owned native share without leaving the relay link active. */
export async function stopNativeShare(service:NativeSharing|undefined,account:Pick<AccountService,'state'>,shareId:string){
  if(!service)throw new SuiteError('NATIVE_SHARING_DISABLED',409)
  const identity=await service.identity({}),owner=await account.state()
  if(owner.status!=='signed-in'||identity.relay!==owner.origin||identity.subjectId!==owner.user.id)throw new SuiteError('NATIVE_SHARING_LOGIN_REQUIRED',409)
  return service.stop({shareId:z.string().regex(/^[\w-]{1,200}$/).parse(shareId)})
}

/** Prepare recipients for the native dialog without replacing its permission controls. */
export async function prepareNativeShare(service:NativeSharing|undefined,input:unknown,account:Pick<AccountService,'request'|'state'>){
  const data=z.object({request:z.object({sessionId:z.string().min(1),sessionTitle:z.string().optional(),sessionMode:z.enum(['view','write']).optional(),allowsFork:z.boolean().optional(),ttlMinutes:z.number().positive().optional(),accessMode:z.enum(['open','selected']).optional(),allowedSubjectIds:z.array(z.string()).optional()}),projectId:z.string().optional(),audience:audienceSchema}).parse(input)
  if(!service)throw new SuiteError('NATIVE_SHARING_DISABLED',409)
  const identity=await service.identity({}),owner=await account.state()
  if(data.audience.kind==='link'&&identity.relay!==owner.origin)return data.request
  if(owner.status!=='signed-in'||identity.state!=='verified'||identity.relay!==owner.origin||identity.subjectId!==owner.user.id)throw new SuiteError('NATIVE_SHARING_LOGIN_REQUIRED',409)
  const {intent}=z.object({intent:z.string()}).parse(await account.request('/api/v1/liveshare/intents',{
    projectId:data.projectId,audience:data.audience,sessionId:data.request.sessionId,title:data.request.sessionTitle||data.request.sessionId,role:data.request.sessionMode==='write'?'participate':'view',allowsFork:data.request.allowsFork??false,
  }))
  return {...data.request,accessMode:'selected' as const,allowedSubjectIds:[intent]}
}

/** Create one view-only native share for people explicitly selected on the board. */
export async function shareBoardConversation(service: NativeSharing | undefined, account: AccountService,
  sessionId: string, sessionTitle: string, userIds: readonly string[], roster: ProjectRoster | null) {
  if (!service) throw new SuiteError('NATIVE_SHARING_DISABLED', 409)
  const eligible = new Set(roster?.members.map(member => member.userId))
  if (!roster?.canAssign || userIds.some(id => !eligible.has(id) || id === roster.viewerId))
    throw new SuiteError('LIVESHARE_FORBIDDEN', 403)
  const generation = account.generation
  const owner = await account.state()
  if (owner.status !== 'signed-in' || owner.user.id !== roster.viewerId)
    throw new SuiteError('IPW_ACCOUNT_CHANGED', 409)
  const request = { sessionId, sessionTitle, sessionMode: 'view' as const, allowsFork: false }
  const prepared = await prepareNativeShare(service, {
    request, projectId: roster.projectId,
    audience: { kind: 'members', enterpriseId: roster.enterpriseId, userIds },
  }, account)
  if (generation !== account.generation) throw new SuiteError('IPW_ACCOUNT_CHANGED', 409)
  if (prepared.accessMode !== 'selected' || !prepared.allowedSubjectIds?.length)
    throw new SuiteError('LIVESHARE_FORBIDDEN', 403)
  const created = await service.create({ ...request, accessMode: prepared.accessMode, allowedSubjectIds: prepared.allowedSubjectIds })
  return { link: owner.origin + '/s/' + encodeURIComponent(created.shareId) }
}

/** Read or update the connected owner's audience without replacing native permissions. */
export async function nativeShareAudience(service:Pick<NativeSharing,'identity'>|undefined,account:Pick<AccountService,'request'|'state'>,shareId:string,input?:unknown){
  if(!service)throw new SuiteError('NATIVE_SHARING_DISABLED',409)
  const id=z.string().regex(/^[\w-]{1,200}$/).parse(shareId)
  const identity=await service.identity({}),owner=await account.state()
  if(identity.relay!==owner.origin){if(input!==undefined)throw new SuiteError('NATIVE_SHARING_LOGIN_REQUIRED',409);return{audience:null}}
  if(owner.status!=='signed-in'||identity.state!=='verified'||identity.subjectId!==owner.user.id)throw new SuiteError('NATIVE_SHARING_LOGIN_REQUIRED',409)
  const path='/api/v1/liveshare/shares/'+encodeURIComponent(id)+'/audience'
  const request=input===undefined?undefined:z.object({audience:audienceSchema}).parse(input)
  const result=await account.request(path,request,request===undefined?'GET':'PUT')
  return z.object({audience:audienceSchema.or(z.object({kind:z.literal('project')}))}).parse(result)
}

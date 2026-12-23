/** iPollo Better Auth adapter. Durable session tokens remain in DSH's credential provider. */
import type {
  AccountState,
  AccountUser,
  CredentialStore,
} from "../shared/types.ts";
import type { ResolvedConfig } from "./config.ts";
import { setTimeout as delay } from "node:timers/promises";
import { AppDataRejection, InvitationRosterRejection, ModelServiceError, StageRejection, SuiteError } from "./errors.ts";
import { desktopEnterprise, hasEnterpriseDesktop } from "./desktop-enterprise.ts";

const KEY = "ipollowork-suite/account";
const signInPath = "/api/auth/sign-in/email";
type Grant = { version: 1; origin: string; token: string };
type HostAccountState = AccountState & { origin: string };

/** Keep the account service address out of renderer responses. */
export function publicAccountState({ origin: _origin, ...state }: HostAccountState): AccountState {
  return state;
}
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const gatewayErrors: Readonly<Record<number, string>> = {
  502: "IPW_ACCOUNT_HTTP_502",
  503: "IPW_ACCOUNT_HTTP_503",
  504: "IPW_ACCOUNT_HTTP_504",
};
const retryableAccountReads = new Set([
  ...Object.values(gatewayErrors), "SERVICE_DRAINING", "SERVICE_BUSY", "SERVICE_QUEUE_TIMEOUT", "DATABASE_UNAVAILABLE",
]);
const catalogReads = new Set(["/api/auth/get-session", "/api/v1/enterprises", "/api/v1/projects"]);
const socketCodes = new Set(["ECONNABORTED", "ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH", "ENETDOWN",
  "ENETUNREACH", "EPIPE", "UND_ERR_SOCKET"]);
const timeoutCodes = new Set(["ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"]);

function connectionFailure(cause: unknown) {
  if (!(cause instanceof TypeError) || !["fetch failed", "terminated"].includes(cause.message)) return undefined;
  const underlying = cause.cause;
  if (underlying instanceof Error && underlying.message === "unexpected redirect")
    return { code: "IPW_INVALID_RESPONSE", retry: false };
  const failures = underlying instanceof AggregateError ? underlying.errors : [underlying];
  const codes: string[] = failures.flatMap(error => error instanceof Error && "code" in error && typeof error.code === "string" ? [error.code] : []);
  if (codes.length && codes.every(code => code === "ENOTFOUND" || code === "EAI_AGAIN"))
    return { code: "IPW_ACCOUNT_DNS_FAILED", retry: codes.includes("EAI_AGAIN") };
  if (codes.some(code => /^(?:CERT_|ERR_(?:TLS|SSL)_|DEPTH_ZERO_SELF_SIGNED_CERT$|SELF_SIGNED_CERT_IN_CHAIN$|UNABLE_TO_(?:GET_ISSUER_CERT|VERIFY_LEAF_SIGNATURE))/.test(code)))
    return { code: "IPW_ACCOUNT_TLS_FAILED", retry: false };
  if (codes.length && codes.every(code => timeoutCodes.has(code)))
    return { code: "IPW_ACCOUNT_TIMEOUT", retry: true };
  if (cause.message === "terminated" || codes.some(code => socketCodes.has(code))) {
    const beforeSecureConnection = cause.message === "fetch failed" && underlying instanceof Error
      && "code" in underlying && underlying.code === "ECONNRESET"
      && underlying.message === "Client network socket disconnected before secure TLS connection was established";
    return { code: "IPW_ACCOUNT_CONNECTION_FAILED", retry: true, beforeSecureConnection };
  }
  return { code: "IPW_ACCOUNT_UNAVAILABLE", retry: codes.length === 0 };
}

function accountRetryDelay(response?: Response): number {
  const header = response?.headers.get("retry-after");
  if (!header) return 250;
  const wait = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now();
  return Number.isNaN(wait) ? 250 : Math.max(0, wait);
}

/** Bounded JSON reader shared by the upstream account calls. */
export async function readJson(
  response: Response,
  maximum: number,
): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new SuiteError("IPW_INVALID_RESPONSE", 502);
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maximum) {
        await reader.cancel();
        throw new SuiteError("IPW_RESPONSE_TOO_LARGE", 502);
      }
      chunks.push(value);
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch (cause) {
      throw new SuiteError("IPW_INVALID_RESPONSE", 502, { cause });
    }
  } finally {
    reader.releaseLock();
  }
}
function userOf(value: unknown): AccountUser {
  if (
    !object(value) ||
    typeof value.id !== "string" ||
    typeof value.email !== "string"
  )
    throw new SuiteError("IPW_INVALID_RESPONSE", 502);
  return {
    id: value.id,
    email: value.email,
    name: typeof value.name === "string" ? value.name : "",
  };
}
export class AccountService {
  get cloudOnly():boolean {return Boolean(this.config.cloudRuntimeTokenEnv)}
  private revision = 0;
  get generation() {
    return this.revision;
  }
  constructor(
    private credentials: CredentialStore,
    private config: ResolvedConfig,
    private signal: AbortSignal,
    private fetcher: typeof fetch = fetch,
  ) {}
  private async send(
    path: string,
    token?: string,
    body?: unknown,
    method?: string,
    signal?: AbortSignal,
    timeoutMs = this.config.requestTimeoutMs,
    maximum=this.config.maxResponseBytes,
  ): Promise<unknown> {
    const requestMethod = method ?? (body === undefined ? "GET" : "POST");
    const read = requestMethod === "GET" && body === undefined;
    const revision = this.revision;
    const deadline = AbortSignal.timeout(timeoutMs);
    const requestSignal = AbortSignal.any([
      this.signal, ...(signal ? [signal] : []), deadline,
    ]);
    const init: RequestInit = {
      method: requestMethod,
      redirect: "error",
      headers: {
        Accept: "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    };
    for (let attempt = 0; ; attempt++) {
      if (signal?.aborted) throw signal.reason;
      this.signal.throwIfAborted();
      if (deadline.aborted) throw new SuiteError("IPW_ACCOUNT_TIMEOUT", 504, { cause: deadline.reason });
      if (attempt && revision !== this.revision) throw new SuiteError("IPW_ACCOUNT_CHANGED", 409);
      // Reserve time for one fresh catalog read if the first connection hangs.
      const first = read && attempt === 0 && timeoutMs >= 5000 && catalogReads.has(path)
        ? AbortSignal.timeout(Math.min(10_000, Math.floor(timeoutMs / 2))) : undefined;
      const attemptSignal = first ? AbortSignal.any([requestSignal, first]) : requestSignal;
      let response: Response | undefined;
      try {
        response = await this.fetcher(this.config.accountOrigin + path, { ...init, signal: attemptSignal });
        const result = await this.readResponse(path, response, maximum);
        attemptSignal.throwIfAborted();
        return result;
      } catch (cause) {
        if (signal?.aborted) throw signal.reason;
        this.signal.throwIfAborted();
        if (deadline.aborted) throw new SuiteError("IPW_ACCOUNT_TIMEOUT", 504, { cause });
        const attemptTimedOut = first?.aborted && attemptSignal.reason === first.reason;
        const connection = connectionFailure(cause);
        const retryRead = read && (attemptTimedOut || connection?.retry
          || (cause instanceof SuiteError && retryableAccountReads.has(cause.code)));
        // An HTTPS sign-in can be retried only when TLS failed before any credentials could be sent.
        const retrySignIn = path === signInPath && response === undefined && connection?.beforeSecureConnection;
        if (attempt === 0 && (retryRead || retrySignIn)) {
          const wait = accountRetryDelay(response);
          if (wait <= 2000) {
            await delay(wait, undefined, { signal: requestSignal }).catch(error => {
              if (!requestSignal.aborted) throw error;
            });
            continue;
          }
        }
        if (attemptTimedOut || connection?.code === "IPW_ACCOUNT_TIMEOUT")
          throw new SuiteError("IPW_ACCOUNT_TIMEOUT", 504, { cause });
        if (cause instanceof SuiteError) throw cause;
        throw new SuiteError(connection?.code ?? "IPW_ACCOUNT_UNAVAILABLE", 502, { cause });
      }
    }
  }

  private async readResponse(path: string, response: Response, maximum: number): Promise<unknown> {
    if (!response.ok) {
      if (path.startsWith("/api/data/v1/")) {
        const data = await readJson(response, maximum);
        const code =
          object(data) && typeof data.code === "string" && /^[A-Z_]+$/.test(data.code)
            ? data.code
            : response.status === 401
              ? "IPW_SIGN_IN_REQUIRED"
              : gatewayErrors[response.status] ?? "IPW_ACCOUNT_UNAVAILABLE";
        const reason =
          object(data) && typeof data.error === "string" ? data.error.slice(0, 300) : code;
        throw new AppDataRejection(code, response.status, reason);
      }
      if (path.startsWith("/api/v1/")) {
        const data = await readJson(response, maximum).catch(() => undefined);
        const code =
          object(data) &&
          typeof data.code === "string" &&
          /^[A-Z][A-Z0-9_]{0,79}$/.test(data.code)
            ? data.code
            : response.status === 401 ? 'IPW_SIGN_IN_REQUIRED'
              : response.status === 403 ? 'RESOURCE_FORBIDDEN'
                : response.status === 429 ? 'RATE_LIMITED' : gatewayErrors[response.status] ?? 'IPW_ACCOUNT_UNAVAILABLE';
        if(path.startsWith('/api/v1/stage/')&&object(data)&&typeof data.error==='string')throw new StageRejection(code,response.status,data.error.slice(0,500));
        if (path.endsWith("/join-codes/batch") && object(data) && typeof data.row === "number" && Number.isSafeInteger(data.row) && data.row > 0)
          throw new InvitationRosterRejection(code, response.status, data.row);
        throw new SuiteError(code, response.status);
      }
      if (path === "/api/auth/sign-up/email" && [400, 409, 422].includes(response.status)) {
        const failure = await readJson(response, maximum).catch(() => undefined);
        if (object(failure) && failure.code === "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL")
          throw new SuiteError("IPW_EMAIL_IN_USE", 409);
        if (object(failure) && failure.code === "EMAIL_PASSWORD_SIGN_UP_DISABLED")
          throw new SuiteError("IPW_SIGN_UP_DISABLED", 403);
        throw new SuiteError("IPW_REGISTRATION_REJECTED", 400);
      }
      if (path === signInPath && [400, 401].includes(response.status)) {
        const failure = await readJson(response, maximum).catch(() => undefined);
        if (object(failure) && ["INVALID_EMAIL_OR_PASSWORD", "INVALID_EMAIL"].some(code => failure.code === code))
          throw new SuiteError("IPW_INVALID_LOGIN", 401);
        throw new SuiteError("IPW_SIGN_IN_REQUIRED", response.status);
      }
      await response.body?.cancel();
      throw new SuiteError(
        response.status === 401 || response.status === 403
          ? "IPW_SIGN_IN_REQUIRED"
          : gatewayErrors[response.status] ?? "IPW_ACCOUNT_UNAVAILABLE",
        response.status === 401 || response.status === 403 ? 401 : gatewayErrors[response.status] ? response.status : 502,
      );
    }
    return readJson(response, maximum);
  }
  /** Public discovery metadata; no credential is sent. */
  async marketCatalog(): Promise<unknown> {
    return this.send('/api/market/catalog', undefined, undefined, undefined, undefined, 3000);
  }
  /** Call an account-owned business endpoint with the saved, origin-bound grant; `signal` cancels only this call. */
  async request(
    path: string,
    body?: unknown,
    method?: string,
    signal?: AbortSignal,
    options?:{timeoutMs?:number;maximum?:number},
  ): Promise<unknown> {
    const revision=this.revision;
    const grant = await this.grant();
    if(revision!==this.revision)throw new SuiteError("IPW_ACCOUNT_CHANGED",409);
    if (!grant) throw new SuiteError("IPW_SIGN_IN_REQUIRED", 401);
    const result=await this.send(path, grant.token, body, method, signal,options?.timeoutMs,options?.maximum);
    if(revision!==this.revision)throw new SuiteError('IPW_ACCOUNT_CHANGED',409);
    return result;
  }
  /** Forward the native MCP transport through the member's account grant. */
  async connectEnterpriseMcp(
    id: string,
    method: "GET" | "POST" | "DELETE",
    headers: Headers,
    body: Uint8Array<ArrayBuffer> | undefined,
    signal: AbortSignal,
  ): Promise<Response> {
    const revision = this.revision;
    const grant = await this.grant();
    if (!grant) throw new SuiteError("IPW_SIGN_IN_REQUIRED", 401);
    if (revision !== this.revision) throw new SuiteError("IPW_ACCOUNT_CHANGED", 409);
    headers.set("authorization", "Bearer " + grant.token);
    return this.fetcher(this.config.accountOrigin + "/api/v1/me/enterprise-mcp/" + encodeURIComponent(id) + "/connect", {
      method,
      headers,
      ...(body === undefined ? {} : { body }),
      redirect: "error",
      signal: AbortSignal.any([signal, this.signal, AbortSignal.timeout(125_000)]),
    });
  }
  /** Cloud startup is bounded independently from ordinary account reads. */
  async openCloudProject(projectId: string): Promise<unknown> {
    const generation=this.revision, grant=await this.grant();
    if(!grant)throw new SuiteError('IPW_SIGN_IN_REQUIRED',401);
    const result=await this.send('/api/v1/projects/'+encodeURIComponent(projectId)+'/cloud/open',grant.token,{},'POST',undefined,this.config.uploadTimeoutMs);
    if(generation!==this.revision)throw new SuiteError('IPW_ACCOUNT_CHANGED',409);
    return result;
  }
  /** Call a capability with the operation lifetime and keep the account token inside the Host.
   * @param path Allowlisted capability or receipt URL path.
   * @param body JSON input for POST, or undefined for GET.
   * @param signal Caller cancellation signal.
   * @returns Parsed server JSON; rejects if the account changes during the request.
   */
  async capability(path: string, body: unknown | undefined, signal: AbortSignal): Promise<unknown> {
    if (!/^\/api\/v1\/(capabilities(?:\/[^/]+(?:\/invoke)?)?(?:\?[^#]*)?|capability-tasks\/[^/?]+)$/.test(path))
      throw new SuiteError("IPW_INVALID_CAPABILITY_PATH", 400);
    const revision = this.revision;
    const grant = await this.grant();
    if (!grant) throw new SuiteError("IPW_SIGN_IN_REQUIRED", 401);
    if (revision !== this.revision) throw new SuiteError("IPW_ACCOUNT_CHANGED", 409);
    const response = await this.fetcher(this.config.accountOrigin + path, {
      method: body === undefined ? "GET" : "POST", redirect: "error",
      headers: { Authorization: `Bearer ${grant.token}`, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.any([this.signal, signal, AbortSignal.timeout(this.config.uploadTimeoutMs)]),
    });
    const result = await readJson(response, this.config.maxResponseBytes);
    if (revision !== this.revision) throw new SuiteError("IPW_ACCOUNT_CHANGED", 409);
    if (!response.ok) throw new SuiteError(object(result) && typeof result.code === "string" ? result.code : "IPW_CAPABILITY_FAILED", response.status);
    return result;
  }
  /** Stream a project file without buffering it or exposing the account token. */
  async uploadProject(
    projectId: string,
    metadata: string,
    body: ReadableStream<Uint8Array>,
    signal: AbortSignal,
  ): Promise<unknown> {
    return this.uploadFile(
      "/api/v1/projects/" + encodeURIComponent(projectId) + "/artifacts/upload",
      "POST",
      { "x-ipw-artifact": metadata },
      body,
      signal,
    );
  }
  /** Upload one selected publication file through the authenticated service. */
  async uploadPublication(
    id: string,
    path: string,
    body: ReadableStream<Uint8Array>,
    signal: AbortSignal,
  ): Promise<unknown> {
    return this.uploadFile(
      "/api/v1/publications/" +
        encodeURIComponent(id) +
        "/files/" +
        path.split("/").map(encodeURIComponent).join("/"),
      "PUT",
      {},
      body,
      signal,
    );
  }
  /** Stream app media to account-owned object storage without sending credentials to the client. */
  async uploadAppFile(id:string,metadata:string,mime:string,bytes:number,body:ReadableStream<Uint8Array>,signal:AbortSignal):Promise<unknown> {
    return this.uploadFile('/api/data/v1/apps/'+encodeURIComponent(id)+'/files','POST',{'x-data-file':metadata,'Content-Type':mime,'Content-Length':String(bytes)},body,signal);
  }
  private async uploadFile(
    path: string,
    method: string,
    headers: Record<string, string>,
    body: ReadableStream<Uint8Array>,
    signal: AbortSignal,
  ): Promise<unknown> {
    const revision = this.revision,
      grant = await this.grant();
    if (!grant) throw new SuiteError("IPW_SIGN_IN_REQUIRED", 401);
    if (revision !== this.revision)
      throw new SuiteError("IPW_ACCOUNT_CHANGED", 409);
    const init: RequestInit & { duplex: "half" } = {
      method,
      duplex: "half",
      redirect: "error",
      body,
      headers: {
        Authorization: `Bearer ${grant.token}`,
        "Content-Type": "application/octet-stream",
        ...headers,
      },
      signal: AbortSignal.any([
        this.signal,
        signal,
        AbortSignal.timeout(this.config.uploadTimeoutMs),
      ]),
    };
    const response = await this.fetcher(this.config.accountOrigin + path, init);
    const value = await readJson(response, this.config.maxResponseBytes);
    if (!response.ok)
      throw new SuiteError(
        object(value) && typeof value.code === "string"
          ? value.code
          : "IPW_FILE_TRANSFER_FAILED",
        response.status,
      );
    return value;
  }
  /** Transfer selected files through the Host; credentials never reach the browser. */
  async transfer(path: string, form?: FormData, signal?:AbortSignal): Promise<Response> {
    const revision = this.revision;
    const grant = await this.grant();
    if (revision !== this.revision)
      throw new SuiteError("IPW_ACCOUNT_CHANGED", 409);
    if (!grant) throw new SuiteError("IPW_SIGN_IN_REQUIRED", 401);
    const response = await this.fetcher(this.config.accountOrigin + path, {
      method: form ? "POST" : "GET",
      redirect: "error",
      headers: { Authorization: `Bearer ${grant.token}` },
      signal: AbortSignal.any([
        this.signal,
        AbortSignal.timeout(this.config.uploadTimeoutMs),
        ...(signal?[signal]:[]),
      ]),
      ...(form ? { body: form } : {}),
    });
    if(revision!==this.revision){await response.body?.cancel();throw new SuiteError("IPW_ACCOUNT_CHANGED",409);}
    if (!response.ok) {
      await response.body?.cancel();
      throw new SuiteError("IPW_FILE_TRANSFER_FAILED", response.status);
    }
    return response;
  }
  /** Execute an authenticated service request without exposing the account grant. */
  async execute(
    id: string,
    input: unknown,
    signal: AbortSignal,
    projectId?: string,
  ): Promise<Response> {
    const revision = this.revision;
    const grant = await this.grant();
    if (revision !== this.revision)
      throw new SuiteError("IPW_ACCOUNT_CHANGED", 409);
    if (!grant) throw new SuiteError("IPW_SIGN_IN_REQUIRED", 401);
    const response = await this.fetcher(
      this.config.accountOrigin +
        "/api/v1/services/" +
        encodeURIComponent(id) +
        "/invoke",
      {
        method: "POST",
        redirect: "error",
        headers: {
          Authorization: "Bearer " + grant.token,
          "Content-Type": "application/json",
          ...(projectId ? { "X-iPollo-Project": projectId } : {}),
        },
        body: JSON.stringify(input),
        signal: AbortSignal.any([this.signal, signal]),
      },
    );
    if (!response.ok) {
      const data = await readJson(response, this.config.maxResponseBytes);
      const code =
        object(data) && typeof data.code === "string"
          ? data.code
          : "IPW_SERVICE_UNAVAILABLE";
      const upstream = object(data) ? data.upstreamStatus : undefined;
      const upstreamStatus = typeof upstream === "number" && Number.isInteger(upstream) && upstream >= 400 && upstream <= 599
        ? upstream : undefined;
      throw new ModelServiceError(code, response.status, upstreamStatus);
    }
    return response;
  }
  private async grant(): Promise<Grant | undefined> {
    if(this.config.cloudRuntimeTokenEnv){
      const token=process.env[this.config.cloudRuntimeTokenEnv];
      if(!token)throw new SuiteError('IPW_SIGN_IN_REQUIRED',401);
      return {version:1,origin:this.config.accountOrigin,token};
    }
    const record = await this.credentials.readRecord(KEY);
    if (!record) return undefined;
    let value: unknown = record.payload;
    if (hasEnterpriseDesktop()) {
      if (record.kind === "grant" && object(value) && value.version === 1 && value.origin === this.config.accountOrigin) {
        const replacement = await this.credentials.modifyRecord(KEY, async current => {
          const payload = object(current) ? current.payload : undefined;
          if (!object(current) || current.kind !== "grant" || !object(payload) || payload.origin !== this.config.accountOrigin)
            throw new SuiteError("IPW_ACCOUNT_CHANGED", 409);
          if (payload.version === 2 && typeof payload.sealed === "string") return { kind: "grant", payload };
          if (payload.version !== 1 || typeof payload.token !== "string")
            throw new SuiteError("IPW_INVALID_SAVED_ACCOUNT", 500);
          return { kind: "grant", payload: await this.protectGrant({ version: 1, origin: payload.origin, token: payload.token }) };
        });
        if (!object(replacement) || replacement.kind !== "grant") return undefined;
        value = replacement.payload;
      }
      if (object(value) && value.version === 2 && typeof value.sealed === "string") {
        if (value.origin !== this.config.accountOrigin) return undefined;
        const decrypted = await desktopEnterprise("unseal", { origin: value.origin, payload: value.sealed });
        if (typeof decrypted !== "string") throw new SuiteError("IPW_INVALID_SAVED_ACCOUNT", 500);
        value = JSON.parse(decrypted) as unknown;
      }
    }
    if (
      record.kind !== "grant" ||
      !object(value) ||
      value.version !== 1 ||
      typeof value.origin !== "string" ||
      typeof value.token !== "string"
    )
      throw new SuiteError("IPW_INVALID_SAVED_ACCOUNT", 500);
    if (value.origin !== this.config.accountOrigin) return undefined;
    return { version: 1, origin: value.origin, token: value.token };
  }
  private async protectGrant(grant: Grant) {
    if (!hasEnterpriseDesktop()) return grant;
    const sealed = await desktopEnterprise("seal", { origin: grant.origin, payload: JSON.stringify(grant) });
    if (typeof sealed !== "string") throw new SuiteError("IPW_DESKTOP_VAULT_UNAVAILABLE", 503);
    return { version: 2, origin: grant.origin, sealed };
  }
  private async sessionUser(grant: Grant): Promise<AccountUser | null> {
    let session: unknown;
    try {
      session = await this.send("/api/auth/get-session", grant.token);
    } catch (error) {
      if (error instanceof SuiteError && error.status === 401)
        return null;
      throw error;
    }
    if (session === null) return null;
    if (!object(session)) throw new SuiteError("IPW_INVALID_RESPONSE", 502);
    return userOf(session.user);
  }

  /** Read the account identity without requesting its points balance. */
  async user(): Promise<AccountUser | null> {
    const revision = this.revision;
    const grant = await this.grant();
    const user = grant ? await this.sessionUser(grant) : null;
    if (revision !== this.revision) throw new SuiteError("IPW_ACCOUNT_CHANGED", 409);
    return user;
  }

  private registrationCache: { origin: string; expires: number; value: Promise<{ signUp: boolean }> } | undefined;
  /**
   * Whether the configured service accepts self sign-up, read only when the sign-in form is shown.
   * An older or unreachable service keeps registration visible; the service still enforces its setting.
   */
  registration(now = Date.now()): Promise<{ signUp: boolean }> {
    const origin = this.config.accountOrigin;
    const cached = this.registrationCache;
    if (cached && cached.origin === origin && cached.expires > now) return cached.value;
    const value = this.send("/.well-known/ipollowork", undefined, undefined, undefined, undefined, 3000).then(
      (discovery) => ({ signUp: !(object(discovery) && object(discovery.registration) && discovery.registration.signUp === false) }),
      (error: unknown) => {
        if (!(error instanceof SuiteError)) throw error;
        // Retry an unreachable service sooner than a successful answer.
        if (this.registrationCache?.value === value) this.registrationCache.expires = now + 60_000;
        return { signUp: true };
      },
    );
    this.registrationCache = { origin, expires: now + 10 * 60_000, value };
    return value;
  }
  /** Return only account identity and points; never the token or upstream session. */
  async state(): Promise<HostAccountState> {
    const grant = await this.grant();
    const user = grant ? await this.sessionUser(grant) : null;
    if (!grant || !user)
      return { status: "anonymous", origin: this.config.accountOrigin };
    let points: number | null = null;
    try {
      const summary = await this.send("/api/v1/me/summary", grant.token);
      if (
        object(summary) &&
        object(summary.points) &&
        typeof summary.points.balance === "number" &&
        Number.isFinite(summary.points.balance)
      )
        points = summary.points.balance;
    } catch (error) {
      // The identity service can be available while the optional points service is unavailable.
      if (!(error instanceof SuiteError)) throw error;
    }
    return {
      status: "signed-in",
      origin: this.config.accountOrigin,
      user,
      points,
      balanceStatus: points === null ? "unavailable" : "available",
    };
  }
  /** Authenticate with the configured service; a concurrent sign-out supersedes the result. */
  async signIn(input: unknown): Promise<HostAccountState> {
    if (
      !object(input) ||
      typeof input.email !== "string" ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email) ||
      input.email.length > 254 ||
      typeof input.password !== "string" ||
      !input.password ||
      input.password.length > 1024
    )
      throw new SuiteError("IPW_INVALID_LOGIN");
    return this.authenticate(signInPath, {
      email: input.email.trim(),
      password: input.password,
    });
  }
  /** Register through the configured service and persist only its verified session grant. */
  async signUp(input: unknown): Promise<HostAccountState> {
    if (
      !object(input) ||
      typeof input.name !== "string" ||
      !input.name.trim() ||
      input.name.trim().length > 120 ||
      typeof input.email !== "string" ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email) ||
      input.email.length > 254 ||
      typeof input.password !== "string" ||
      input.password.length < 10 ||
      input.password.length > 1024
    )
      throw new SuiteError("IPW_REGISTRATION_REJECTED");
    return this.authenticate("/api/auth/sign-up/email", {
      name: input.name.trim(),
      email: input.email.trim(),
      password: input.password,
    });
  }
  private async authenticate(
    path: string,
    input: { email: string; password: string; name?: string },
  ): Promise<HostAccountState> {
    const revision = ++this.revision;
    const result = await this.send(path, undefined, input);
    if (!object(result) || typeof result.token !== "string" || !result.token)
      throw new SuiteError("IPW_INVALID_RESPONSE", 502);
    const session = await this.send("/api/auth/get-session", result.token);
    if (!object(session)) throw new SuiteError("IPW_INVALID_RESPONSE", 502);
    userOf(session.user);
    if (revision !== this.revision || this.signal.aborted)
      throw new SuiteError("IPW_LOGIN_CANCELLED", 409);
    const grant: Grant = {
      version: 1,
      origin: this.config.accountOrigin,
      token: result.token,
    };
    const payload = await this.protectGrant(grant);
    if (hasEnterpriseDesktop()) await desktopEnterprise("close");
    await this.credentials.modifyRecord(KEY, async () => {
      if (revision !== this.revision || this.signal.aborted)
        throw new SuiteError("IPW_LOGIN_CANCELLED", 409);
      return { kind: "grant", payload };
    });
    return this.state();
  }
  /** Disconnect only this suite's local account. DSH provider credentials are untouched. */
  async signOut(): Promise<HostAccountState> {
    ++this.revision;
    await this.credentials.deleteRecord(KEY);
    if (hasEnterpriseDesktop()) await desktopEnterprise("clear");
    return { status: "anonymous", origin: this.config.accountOrigin };
  }
}

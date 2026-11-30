import { useEffect, useMemo, useState } from "react";
import { Button, Tooltip } from "@deepseek-ai/dsh-client-ui-primitives";
import { Modal } from "../../../_shared/ui/modal.tsx";
import { SearchInput } from "../../../_shared/ui/controls.tsx";
import type { MemberNotice, OrganizationActivity, OrganizationPublication, PublicationKind, PublicationVersion } from "../shared/enterprise.ts";
import { AccessDialog, AudiencePill, type AssetProps } from "./enterprise-assets.tsx";
import { EmptyState, Field, FormError, ListSkeleton, Notice, PageButtons, Row, Section, When, roleName, useRecord, useTask, type Call } from "./enterprise-ui.tsx";
import type { EnterpriseController, EnterpriseState } from "./enterprise-controller.ts";
import { format, type EnterpriseLabels } from "./enterprise-locale.ts";
import { BellGlyph } from "./glyphs.tsx";
import css from "./suite.module.css";
import { publicationInputError } from "../shared/publication-validation.ts";
import { enterpriseError } from "./enterprise-locale.ts";
import { maxSkillFileBytes, parseSkillFile } from './skill-upload.ts';
import { FilePicker } from './file-picker.tsx';

type PublicationProps = AssetProps & { kind: PublicationKind; install(spec: string): Promise<void>; target?: string | undefined; designAvailable?: boolean };

export function OrganizationPublications(props: PublicationProps) {
  const { enterpriseId, call, revision, language, t, kind } = props;
  const path = "/organizations/" + enterpriseId + "/publications/" + kind;
  const list = useRecord<{ items: OrganizationPublication[]; canManage: boolean }>(path, call, revision);
  const [selected, setSelected] = useState<string | undefined>(props.target);
  useEffect(() => { if (props.target) setSelected(props.target); }, [props.target]);
  const [editing, setEditing] = useState<OrganizationPublication | "new">();
  const zh = language.startsWith("zh");
  const fromList = list.data?.items.find(item => item.id === selected);
  const target = useRecord<OrganizationPublication>(props.target && selected === props.target && !fromList
    ? path + "/" + props.target : null, call, revision);
  if (!list.data) return list.error ? <Notice error={list.error} t={t} retry={list.reload}/> : <ListSkeleton/>;
  const available = target.data ? [target.data, ...list.data.items.filter(item => item.id !== target.data?.id)] : list.data.items;
  const items = kind === "mcp" && !list.data.canManage
    ? available.filter(item => item.canSubmit || item.id === props.target) : available;
  return <Section
    title={kind === "plugin" ? t.pluginsTab : kind === "skill" ? t.skillPublications :
      kind === "mcp" ? (list.data.canManage ? (zh ? "MCP 提交与审核" : "MCP review") :
        (zh ? "我的 MCP 提交" : "My MCP submissions")) : t.templatesTab}
    actions={<Button variant="primary" onClick={() => setEditing("new")}>{
      kind === "mcp" ? (zh ? "提交 MCP" : "Submit MCP") : (zh ? "提交资源" : "Submit resource")
    }</Button>}
  >
    <Notice error={list.error} t={t} retry={list.reload}/>
    <Notice error={target.error} t={t} retry={target.reload}/>
    {kind === "template" && props.designAvailable === false && <p className={css.muted}>
      {zh ? "启用 Design 后，可以在 Design 中使用已下发的模板。" : "Enable Design to use published templates in Design."}
    </p>}
    {items.length ? items.map(item => (
      <div key={item.id}>
        <Row title={item.title} meta={item.packageName
          ? [item.packageName, item.publishedVersion].filter(Boolean).join(" · ")
          : [item.description, item.publishedVersion].filter(Boolean).join(" · ")}
          onOpen={() => {
            if (selected === item.id && props.target === item.id) props.controller.clearNoticeTarget();
            setSelected(selected === item.id ? undefined : item.id);
          }}/>
        {selected === item.id && <PublicationDetails
          {...props} publication={item} path={path + "/" + item.id}
          edit={() => setEditing(item)} canManage={list.data!.canManage}
        />}
      </div>
    )) : <EmptyState title={zh ? "暂无共享资源" : "No shared resources yet"}/>}
    {editing && <PublicationForm {...props} publication={editing === "new" ? undefined : editing}
      path={path} close={() => setEditing(undefined)}/>}
  </Section>;
}

function PublicationForm({ publication, path, close, kind, language, t, call, controller }: PublicationProps & {
  publication: OrganizationPublication | undefined; path: string; close(): void;
}) {
  const [fileError, setFileError] = useState("");
  const [html, setHtml] = useState("");
  const [markdown, setMarkdown] = useState('');
  const [readingSkill, setReadingSkill] = useState(false);
  const task = useTask(t);
  const zh = language.startsWith("zh");
  return <Modal open title={publication ? (zh ? "提交新版本" : "Submit a new version") : (zh ? "提交资源" : "Submit resource")}
    closeLabel={t.close} className={css.enterpriseModal!} onClose={() => { if (!task.busy) close(); }}>
    <form className={css.enterpriseForm} onSubmit={event => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      const metadata = { title: String(form.get("title") ?? "").trim(), description: String(form.get("description") ?? "").trim(), version: String(form.get("version") ?? "").trim() };
      const invalid = publicationInputError(metadata, kind);
      if (invalid) { task.setError(enterpriseError(invalid, t)); return; }
      if (kind === 'skill' && (readingSkill || !markdown.trim())) { task.setError(t.skillFileRequired); return; }
      void task.run(async () => {
        await call(path, {
          ...(publication ? {id:publication.id} : {}),
          ...metadata,
          ...(kind === "plugin" ? { packageName: form.get("packageName") } : kind === "skill" ? {markdown} :
            kind === "mcp" ? {endpoint: form.get("endpoint")} : { html }),
        });
        close();
        await controller.load();
      });
    }}>
      <Field label={t.name}><input name="title" maxLength={120} required defaultValue={publication?.title}/></Field>
      <Field label={zh ? "说明" : "Description"}><textarea name="description" maxLength={kind === "skill" ? 1000 : 2000}
        required rows={2} defaultValue={publication?.description}/></Field>
      {kind === "plugin" ? <Field label={zh ? "插件包名" : "Plugin package name"}>
        <input name="packageName" required maxLength={214} placeholder="@team/plugin" readOnly={!!publication} defaultValue={publication?.packageName}/>
      </Field> : kind === "skill" ? <FilePicker label={t.skillFile} hint={t.skillFileHint} language={language}
        name="skillFile" accept=".md,.markdown" required disabled={task.busy} onSelect={(files, input) => {
          const file = files[0];
          setMarkdown(''); setFileError(''); setReadingSkill(false);
          if (!file) return;
          if (file.size > maxSkillFileBytes) { setFileError(t.skillFileTooLarge); return; }
          setReadingSkill(true);
          void file.arrayBuffer().then(bytes => {
            if (input.files?.[0] !== file) return;
            const result = parseSkillFile(file.name, new Uint8Array(bytes));
            if ('error' in result) setFileError(enterpriseError(result.error, t));
            else setMarkdown(result.markdown);
          }, () => {
            if (input.files?.[0] === file) setFileError(t.skillFileReadFailed);
          }).finally(() => { if (input.files?.[0] === file) setReadingSkill(false); });
        }}/>
        : kind === "mcp" ? <Field label={t.mcpEndpoint} hint={t.mcpEndpointHint}>
          <input name="endpoint" type="url" maxLength={2048} required />
        </Field>
        : <FilePicker label={zh ? "HTML 模板" : "HTML template"} language={language}
        hint={zh ? 'HTML 文件，最大 512 KB' : 'HTML file, up to 512 KB'} accept=".html,.htm,text/html" required disabled={task.busy} onSelect={(files, input) => {
          const file = files[0];
          setHtml("");
          setFileError("");
          if (!file) return;
          if (file.size > 512 * 1024) {
            setFileError(zh ? "HTML 文件不能超过 512 KB" : "Use an HTML file up to 512 KB");
            return;
          }
          void file.text().then(content => {
            if (input.files?.[0] !== file) return;
            if (new TextEncoder().encode(JSON.stringify(content)).length > 768 * 1024)
              setFileError(zh ? "模板内容过大" : "The template content is too large");
            else setHtml(content);
          }, () => {
            if (input.files?.[0] === file) setFileError(zh ? "无法读取模板" : "Could not read the template");
          });
        }}/>}
      <Field label={kind === 'mcp' ? t.mcpPublicationVersion : zh ? "版本" : "Version"}
        hint={kind === 'plugin' ? t.pluginPublicationVersionHint : kind === 'mcp' ? t.mcpPublicationVersionHint : t.customPublicationVersionHint}>
        <input name="version" placeholder={kind === 'plugin' ? '1.0.0' : zh ? '例如：初版' : 'e.g. first'} maxLength={64} required/>
      </Field>
      <FormError message={fileError || task.error}/>
      <div className={css.dialogFooter}>
        <Button type="button" variant="outline" disabled={task.busy} onClick={close}>{t.cancel}</Button>
        <Button type="submit" variant="primary" disabled={task.busy || (kind === "template" && !html.trim()) || (kind === 'skill' && (readingSkill || !markdown.trim()))}>{zh ? "提交审核" : "Submit for review"}</Button>
      </div>
    </form>
  </Modal>;
}

function PublicationDetails(props: PublicationProps & {
  publication: OrganizationPublication; path: string; canManage: boolean; edit(): void;
}) {
  const { publication, call, revision, t, path, kind, language, controller, canManage } = props;
  const versions = useRecord<{ items: PublicationVersion[] }>(path + "/versions", call, revision);
  const [access, setAccess] = useState<"edit" | { version: string }>();
  const [preview, setPreview] = useState<string>();
  const [review, setReview] = useState<{ version: string; decision: "approve" | "reject" }>();
  const task = useTask(t);
  const zh = language.startsWith("zh");
  const release = (version: string) => path + "/versions/" + encodeURIComponent(version);
  const read = (version: string) => void task.run(async () => {
    if (kind === "plugin") {
      const { spec } = await call<{spec:string}>(release(version));
      await props.install(spec);
    } else if (kind === "template") {
      const { html } = await call<{html:string}>(release(version));
      setPreview(html);
    } else if (kind === "mcp") {
      const { endpoint } = await call<{endpoint:string}>(release(version));
      setPreview(endpoint);
    } else {
      const { markdown } = await call<{markdown:string}>(release(version));
      setPreview(markdown);
    }
  });
  return <div className={css.enterpriseForm}>
    {publication.description && kind === "plugin" && <p>{publication.description}</p>}
    <div className={css.enterpriseActions}>
      {publication.canSubmit && <Button size="sm" variant="outline" onClick={props.edit}>{zh ? "提交新版本" : "Submit a new version"}</Button>}
      {canManage && publication.audience && <AudiencePill audience={publication.audience} t={t}
        detail={props.detail} onEdit={() => setAccess("edit")}/>}
      {canManage && publication.publishedVersion && <Button size="sm" variant="ghost" disabled={task.busy}
        onClick={() => controller.open({ kind:"confirm", title:zh ? "下架资源" : "Unpublish resource",
          description:zh ? "已提交的版本会保留，组织成员将无法获取此资源。" : "Versions stay in history. Members lose access to the publication.",
          confirmLabel:zh ? "下架" : "Unpublish", run: async () => { await call(path, undefined, "DELETE"); await controller.load(); } })}>
        {zh ? "下架" : "Unpublish"}
      </Button>}
    </div>
    <FormError message={task.error}/>
    {versions.error ? <Notice error={versions.error} t={t} retry={versions.reload}/> : !versions.data ? <ListSkeleton/> :
      versions.data.items.map(row => {
        const published = row.version === publication.publishedVersion;
        const status = published ? (zh ? "已发布" : "Published") : {
          pending: zh ? "待审核" : "Pending review", approved: zh ? "已通过" : "Approved", rejected: zh ? "已驳回" : "Rejected",
        }[row.status];
        return <Row key={row.version} title={row.version} meta={[status, row.title, row.description, row.note].filter(Boolean).join(" · ")} actions={<>
          {(published || kind !== "plugin") && <Button size="sm" variant="outline" disabled={task.busy} onClick={() => read(row.version)}>
            {kind === "plugin" ? (zh ? "在 iPolloWork 中安装" : "Install in iPolloWork") : (zh ? "预览" : "Preview")}
          </Button>}
          {canManage && publication.audience && !published && row.status === "approved" &&
            <Button size="sm" variant="primary" disabled={task.busy} onClick={() => setAccess({ version: row.version })}>
              {t.publishResource}
            </Button>}
          {canManage && !published && row.status === "pending" && <>
            <Button size="sm" variant="outline" onClick={() => setReview({version:row.version,decision:"approve"})}>{zh ? "通过" : "Approve"}</Button>
            <Button size="sm" variant="ghost" onClick={() => setReview({version:row.version,decision:"reject"})}>{zh ? "驳回" : "Reject"}</Button>
          </>}
        </>}/>;
      })}
    {access && publication.audience && <AccessDialog {...props} kind={kind} assetId={publication.id}
      title={publication.title} audience={publication.audience} close={() => setAccess(undefined)}
      {...(access === "edit" ? {} : { publishPath: release(access.version) })}/>}
    {review && <Modal open title={zh ? "版本审核" : "Review version"} closeLabel={t.close} onClose={() => { if (!task.busy) setReview(undefined); }}>
      <form className={css.enterpriseForm} onSubmit={event => {
        event.preventDefault();
        const note = new FormData(event.currentTarget).get("note");
        void task.run(async () => {
          await call(release(review.version), { decision: review.decision, note }, "PUT");
          setReview(undefined);
          await controller.load();
        });
      }}>
        <Field label={zh ? "审核说明" : "Review note"}><textarea name="note" rows={3} maxLength={1000}/></Field>
        <FormError message={task.error}/>
        <div className={css.dialogFooter}><Button type="submit" variant="primary" disabled={task.busy}>
          {review.decision === "approve" ? (zh ? "通过" : "Approve") : (zh ? "驳回" : "Reject")}
        </Button></div>
      </form>
    </Modal>}
    {preview !== undefined && <Modal open title={publication.title} closeLabel={t.close} className={css.enterpriseModal!} onClose={() => setPreview(undefined)}>
      {kind !== "template" ? <pre className={css.organizationSkillPreview}>{preview}</pre> : <iframe title={publication.title} className={css.organizationTemplatePreview} sandbox="" referrerPolicy="no-referrer" srcDoc={
        "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src data:; style-src 'unsafe-inline'\">" + preview
      }/>}
      {kind !== "mcp" && <Button variant="outline" onClick={() => {
        const url = URL.createObjectURL(new Blob([preview], {type:kind === "skill" ? "text/markdown" : "text/html"}));
        const link = document.createElement("a");
        link.href = url;
        link.download = kind === "skill" ? "SKILL.md" : "template.html";
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }}>{kind === "skill" ? (zh ? "下载 Skill" : "Download Skill") : (zh ? "下载 HTML" : "Download HTML")}</Button>}
    </Modal>}
  </div>;
}

const activityNames: Record<string, [string, string]> = {
  "enterprise.create": ["创建组织", "Created organization"],
  "enterprise.update": ["更新组织设置", "Updated organization settings"],
  "department.create": ["创建部门", "Created department"],
  "department.update": ["更新部门", "Updated department"],
  "department.remove": ["移除部门", "Removed department"],
  "invitation.create": ["生成邀请", "Created invitation"],
  "invitation.accept": ["加入组织", "Joined organization"],
  "invitation.revoke": ["撤销邀请", "Revoked invitation"],
  "member.update": ["更新成员", "Updated member"],
  "member.remove": ["移除成员", "Removed member"],
  "publication.submit": ["提交资源版本", "Submitted resource version"],
  "publication.approve": ["通过审核", "Approved resource version"],
  "publication.reject": ["驳回审核", "Rejected resource version"],
  "publication.publish": ["发布资源", "Published resource"],
  "publication.archive": ["下架资源", "Unpublished resource"],
  "grant.update": ["更新资源访问范围", "Updated resource access"],
  "organization.notification.configure": ["更新成员变更通知", "Updated membership notifications"],
  "skill.create": ["发布技能", "Published skill"],
  "skill.remove": ["移除技能", "Removed skill"],
  "mcp.create": ["添加 MCP", "Added MCP"],
  "mcp.update": ["更新 MCP", "Updated MCP"],
  "mcp.remove": ["移除 MCP", "Removed MCP"],
  "conversation.share": ["分享会话", "Shared conversation"],
  "conversation.revoke": ["撤回会话分享", "Withdrew shared conversation"],
  "project.create": ["创建项目", "Created project"],
  "project.update": ["更新项目归属", "Updated project ownership"],
  "project.move-out": ["移出组织项目", "Moved project out"],
  "project.access": ["更新项目权限", "Updated project access"],
  "project.delete": ["移除项目", "Removed project"],
  "project.publish": ["发布项目", "Published project"],
  "project.archive": ["上传项目成果", "Archived project output"],
  "project.archive-policy": ["更新项目上传设置", "Updated upload policy"],
  "project.withdraw": ["撤回项目改动", "Withdrew project changes"],
  "package.create": ["创建文件包", "Created file package"],
  "package.update": ["更新文件包", "Updated file package"],
  "package.remove": ["移除文件包", "Removed file package"],
  "package.file.add": ["上传文件包文件", "Added package file"],
  "package.file.remove": ["移除文件包文件", "Removed package file"],
  "project.submit": ["提交项目改动", "Submitted project changes"],
  "project.accept": ["接纳项目改动", "Accepted project changes"],
};

export function OrganizationActivityTab({ enterpriseId, call, revision, t, language }: AssetProps) {
  const zh = language.startsWith("zh");
  const [search, setSearch] = useState(""), [actor, setActor] = useState("");
  const [cursors, setCursors] = useState<string[]>([]);
  const before = cursors.at(-1);
  const filtered = useMemo<Call>(() => path => actor || before ? call(path, {actor,before}, "POST") : call(path), [call, actor, before]);
  const state = useRecord<{items:OrganizationActivity[];next?:string | null}>("/organizations/" + enterpriseId + "/activity", filtered, revision);
  return <Section title={t.activityTab} actions={
    <form className={css.activitySearch} onSubmit={event=>{event.preventDefault(); setActor(search.trim()); setCursors([]);}}>
      <SearchInput aria-label={zh ? "操作人" : "Operator"} maxLength={120} value={search}
        placeholder={zh ? "姓名或工号" : "Name or employee number"}
        onChange={event=>{setSearch(event.currentTarget.value); if (!event.currentTarget.value) { setActor(""); setCursors([]); }}}/>
      <Button type="submit" size="sm" variant="outline">{zh ? "搜索" : "Search"}</Button>
    </form>
  }>
    <Notice error={state.error} t={t} retry={state.reload}/>
    {!state.data ? (!state.error && <ListSkeleton/>) : state.data.items.length ? state.data.items.map(row => (
      <Row key={row.id} title={activityNames[row.action]?.[zh ? 0 : 1] ?? (zh ? "更新组织" : "Updated organization")}
        meta={row.actor} aside={<When at={row.createdAt} language={language}/>}/>
    )) : <EmptyState title={actor ? (zh ? "没有匹配该操作人的记录" : "No activity for this operator")
      : (zh ? "暂无操作记录" : "No organization activity yet")}/>}
    <PageButtons t={t} previous={before ? () => setCursors(current => current.slice(0,-1)) : undefined}
      next={state.data?.next ? () => setCursors(current => [...current, state.data!.next!]) : undefined}/>
  </Section>;
}

export function noticeMessage(row: MemberNotice, t: EnterpriseLabels, zh: boolean): string {
  const event = {
    "resource.approved": ["审核通过", "Approved"],
    "resource.rejected": ["审核未通过", "Rejected"],
    "resource.published": ["资源已下发", "Resource published"],
    "project.submitted": ["收到项目改动", "Project changes submitted"],
    "project.accepted": ["项目改动已接纳", "Project changes accepted"],
    "conversation.shared": ["收到会话分享", "Conversation shared with you"],
  }[row.kind];
  if (event) return event[zh ? 0 : 1] + (row.value ? " · " + row.value : "");
  if (row.kind === "status") return (zh ? "成员状态已变更为 " : "Membership status changed to ") +
    (row.value === "suspended" ? t.memberSuspended : t.memberActive);
  if (row.kind === "role") return (zh ? "身份已变更为 " : "Role changed to ") + roleName(row.value ?? "",t);
  if (row.kind === "department") return (zh ? "部门已变更为 " : "Department changed to ") + (row.value ?? t.unassigned);
  return zh ? "你已被移出此组织" : "Your access to this organization was removed";
}

export function MemberNoticeHistory({ controller, state, t, language }: {
  controller: EnterpriseController;
  state: Pick<EnterpriseState, "memberNotices" | "memberNoticeError">;
  t: EnterpriseLabels;
  language: string;
}) {
  const [open, setOpen] = useState(false);
  const count = state.memberNotices?.unreadCount ?? state.memberNotices?.items.filter(row => row.readAt === null).length ?? 0;
  const label = count ? format(t.memberNoticesUnread, { count }) : t.memberNotices;
  return <>
    <Tooltip side="bottom" label={label}>
      <Button variant="outline" className={css.memberNoticeButton} aria-label={label} aria-haspopup="dialog" aria-expanded={open}
        icon={<BellGlyph size={18} />} onClick={() => { setOpen(true); void controller.openNotices(); }}>
        {count > 0 && <span aria-hidden="true" className={css.memberNoticeBadge}>{count > 99 ? "99+" : count}</span>}
      </Button>
    </Tooltip>
    {open && <MemberNoticeDialog controller={controller} state={state} t={t} language={language} close={() => setOpen(false)}/>}
  </>;
}

export function MemberNoticeDialog({ controller, state, t, language, close, noticeId }: {
  controller: EnterpriseController;
  state: Pick<EnterpriseState, "memberNotices" | "memberNoticeError">;
  t: EnterpriseLabels;
  language: string;
  close(): void;
  noticeId?: string;
}) {
  const task = useTask(t);
  const { memberNotices: feed, memberNoticeError: error } = state;
  const zh = language.startsWith("zh");
  const items = noticeId ? feed?.items.filter(row => row.id === noticeId) : feed?.items;
  return <Modal open title={t.memberNotices} closeLabel={t.close} className={css.enterpriseModal!}
    contentClassName={css.memberNoticeContent!} onClose={close}>
    <Notice error={error} t={t} retry={() => void controller.openNotices()}/>
    <FormError message={task.error}/>
    {!feed && !error && <ListSkeleton/>}
    {items?.map(row => <Row key={row.id} title={row.name} meta={noticeMessage(row, t, zh)}
      aside={<When at={row.createdAt} language={language}/>} actions={<>
        {row.readAt === null && <Button size="sm" variant="ghost" disabled={task.busy}
          onClick={() => void task.run(async () => { await controller.readNotices({ids:[row.id]}); })}>{t.markNoticeRead}</Button>}
        {row.enterpriseId && row.tab && controller.getSnapshot().catalog?.enterprises.some(item => item.id === row.enterpriseId) &&
          <Button size="sm" variant="outline" disabled={task.busy} onClick={() => void task.run(async () => {
            await controller.openOrganizationNotice(row);
            close();
          })}>{t.openNotice}</Button>}
      </>}/>)}
    {items?.length === 0 && <p>{t.noMemberNotices}</p>}
    {!noticeId && !!(feed?.unreadCount ?? items?.filter(row => row.readAt === null).length) &&
      <div className={css.dialogFooter}><Button size="sm" variant="outline" disabled={task.busy}
        onClick={() => void task.run(async () => {
          await controller.readNotices(feed?.unreadCount === undefined
            ? { ids: (items ?? []).filter(row => row.readAt === null).map(row => row.id) } : { all: true });
        })}>{t.markAllNoticesRead}</Button></div>}
  </Modal>;
}

export function OrganizationNotices({ controller, t, language }: {
  controller:EnterpriseController; t:EnterpriseLabels; language:string;
}) {
  const zh = language.startsWith("zh");
  useEffect(() => {
    let active = true, pending = false;
    let visibilityGeneration = 0;
    const resetWhenHidden = () => {
      visibilityGeneration++;
      if (document.hidden) controller.resetNoticeToasts();
      else void receive();
    };
    const receive = async () => {
      if (!active || pending || document.hidden) return;
      pending = true;
      const generation = visibilityGeneration;
      try {
        const feed = await controller.loadNotices();
        if (!active || document.hidden || generation !== visibilityGeneration) return;
        if (!feed) {
          if (controller.getSnapshot().memberNoticeError) controller.resetNoticeToasts();
          return;
        }
        const row = controller.nextNoticeToast(feed);
        if (!row) return;
        controller.notify(row.name + " · " + noticeMessage(row, t, zh));
        if (row.kind === "status" || row.kind === "removed") void controller.load();
      } finally {
        pending = false;
        if (generation !== visibilityGeneration && active && !document.hidden) void receive();
      }
    };
    void receive();
    const timer = window.setInterval(receive, 15_000);
    window.addEventListener("focus", receive);
    document.addEventListener("visibilitychange", resetWhenHidden);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", receive);
      document.removeEventListener("visibilitychange", resetWhenHidden);
    };
  }, [controller, t, zh]);
  return null;
}

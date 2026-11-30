#!/usr/bin/env python3
"""Prepare shared medical evidence and validate three assistant-written drafts."""

import argparse
from datetime import datetime, timezone
import hashlib
import html
import importlib.util
import json
from pathlib import Path
import re
import sys
from urllib.error import URLError
from urllib.parse import urlparse

CHILDREN = ("medical-literature-review", "medical-teaching-report", "medical-patient-education")
ARTIFACTS = {
    "evidence_summary": ("证据简报", "01-证据简报.md"),
    "teaching": ("教学汇报", "02-教学汇报.md"),
    "patient": ("患者科普", "03-患者科普.md"),
}
MAX_JSON = 12 * 1024 * 1024
LEVEL_LABELS = {"abstract": "摘要", "metadata": "文献信息", "official_page": "官网正文"}


def now():
    return datetime.now(timezone.utc).isoformat()


def read_json(path):
    if path.is_symlink() or path.stat().st_size > MAX_JSON:
        raise ValueError("JSON file must be a regular, bounded-size file")
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise ValueError("Expected a JSON object")
    return data


def write_text(path, value, exclusive=False):
    if path.is_symlink():
        raise ValueError("Refusing to write through a symlink")
    with path.open("x" if exclusive else "w", encoding="utf-8") as stream:
        stream.write(value)


def write_json(path, value, exclusive=False):
    write_text(path, json.dumps(value, ensure_ascii=False, indent=2) + "\n", exclusive)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def safe_url(value):
    if not isinstance(value, str):
        return ""
    parsed = urlparse(value)
    if parsed.scheme != "https" or parsed.hostname not in {
        "pubmed.ncbi.nlm.nih.gov", "pmc.ncbi.nlm.nih.gov", "europepmc.org", "doi.org", "www.niddk.nih.gov", "medlineplus.gov"
    } or parsed.username or parsed.password:
        return ""
    return value


def build_evidence(raw, origin):
    rows = raw.get("records")
    if not isinstance(rows, list):
        raise ValueError("Retrieval result has no records list")
    sources = []
    for row in rows:
        if not isinstance(row, dict) or not isinstance(row.get("title"), str) or not row["title"].strip():
            raise ValueError("A source has no title")
        level = row.get("retrieval_level")
        if level not in ("metadata", "abstract") or row.get("full_text_read") is not False:
            raise ValueError("This workflow accepts metadata/abstract retrieval only; full text needs a separate verified evidence version")
        if row.get("source") not in ("PubMed", "Europe PMC") or not safe_url(row.get("url")):
            raise ValueError("A source has an unsupported origin or link")
        if level == "abstract" and not any(
            isinstance(part, dict) and isinstance(part.get("text"), str) and part["text"].strip()
            for part in (row.get("abstract_sections") or [])
        ):
            raise ValueError("An abstract-level source contains no readable abstract")
        copied = dict(row)
        copied["source_id"] = "S" + str(len(sources) + 1)
        sources.append(copied)
    ready = raw.get("status") == "ok" and any(s["retrieval_level"] == "abstract" for s in sources)
    return {
        "schema_version": "1.0", "prepared_at_utc": now(), "origin": origin,
        "retrieved_at_utc": raw.get("retrieved_at_utc"), "retrieval_status": raw.get("status"),
        "attempts": raw.get("attempts", []), "total_count": raw.get("total_count"),
        "ready_for_drafting": ready, "sources": sources,
        "limitations": raw.get("limitations", []) + ["Source identifiers and schema checks do not establish medical correctness"],
    }


def prepare_run(run_dir, request, raw, origin):
    evidence = build_evidence(raw, origin)
    run_dir.mkdir(parents=True, exist_ok=False)
    write_json(run_dir / "request.json", request, True)
    write_json(run_dir / "retrieval.json", raw, True)
    write_json(run_dir / "evidence.json", evidence, True)
    ready = evidence["ready_for_drafting"]
    manifest = {
        "schema_version": "1.0", "created_at_utc": now(),
        "status": "awaiting_drafts" if ready else "blocked_no_readable_evidence",
        "evidence_sha256": digest(run_dir / "evidence.json"),
        "steps": {"retrieval": "records_available" if evidence["sources"] else raw.get("status", "unavailable"),
                  "evidence_summary": "pending" if ready else "blocked",
                  "teaching": "pending" if ready else "blocked",
                  "patient": "pending" if ready else "blocked", "citation_check": "pending"},
        "human_review_required": True, "medical_facts_validated": False,
    }
    write_json(run_dir / "run.json", manifest, True)
    template = {
        "source_reading_levels": {s["source_id"]: s["retrieval_level"] for s in evidence["sources"]},
        "artifacts": {key: {"title": "", "body_markdown": "", "source_ids": [], "unverified_items": []} for key in ARTIFACTS},
    }
    write_json(run_dir / "deliverables.json", template, True)
    return manifest


def validate_drafts(manifest, evidence, drafts, evidence_hash):
    errors = []
    if manifest.get("evidence_sha256") != evidence_hash:
        errors.append("Evidence was changed after preparation; create a new evidence version")
    if not evidence.get("ready_for_drafting"):
        errors.append("No readable evidence: do not generate teaching or patient drafts")
    expected_levels = {s["source_id"]: s["retrieval_level"] for s in evidence.get("sources", [])}
    if drafts.get("source_reading_levels") != expected_levels:
        errors.append("Declared reading levels differ from the retrieved evidence")
    artifacts = drafts.get("artifacts")
    if not isinstance(artifacts, dict):
        return errors + ["Missing artifacts object"]
    for key in ARTIFACTS:
        item = artifacts.get(key)
        if not isinstance(item, dict):
            errors.append(key + ": missing draft")
            continue
        title, body = item.get("title"), item.get("body_markdown")
        if not isinstance(title, str) or not title.strip() or "\n" in title or len(title) > 240:
            errors.append(key + ": missing or invalid title")
        if not isinstance(body, str) or len(body.strip()) < 40:
            errors.append(key + ": substantive draft body is required")
            body = ""
        cited = set(re.findall(r"\[(S[1-9][0-9]*)\]", body))
        declared = item.get("source_ids")
        if not isinstance(declared, list) or not declared or any(not isinstance(s, str) for s in declared):
            errors.append(key + ": source_ids must be a non-empty string list")
            declared = []
        if cited != set(declared):
            errors.append(key + ": inline citations and source_ids differ")
        unknown = set(declared) - set(expected_levels)
        if unknown:
            errors.append(key + ": unknown source IDs " + ", ".join(sorted(unknown)))
        unresolved = item.get("unverified_items")
        if not isinstance(unresolved, list) or any(not isinstance(v, str) for v in unresolved):
            errors.append(key + ": unverified_items must be a string list")
    return errors


def add_official_page(run_dir, url, fetcher=None):
    manifest = read_json(run_dir / "run.json")
    evidence_path = run_dir / "evidence.json"
    evidence = read_json(evidence_path)
    if manifest.get("evidence_sha256") != digest(evidence_path):
        raise ValueError("Evidence changed outside the workflow; review before adding a source")
    if any(s.get("url") == url for s in evidence.get("sources", [])):
        return {"status": "already_present", "source_count": len(evidence["sources"])}
    if fetcher is None:
        path = Path(__file__).with_name("official_sources.py")
        spec = importlib.util.spec_from_file_location("ipollo_official_sources", path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        fetcher = module.fetch_official_page
    source = fetcher(url)
    if source.get("retrieval_level") != "official_page" or source.get("official_page_text_read") is not True or not safe_url(source.get("url")):
        raise ValueError("Official page retrieval did not produce a usable source")
    source["source_id"] = "S" + str(len(evidence.get("sources", [])) + 1)
    history = manifest.get("evidence_history", [])
    backup = run_dir / ("evidence-before-page-" + str(len(history) + 1) + ".json")
    if backup.exists() or backup.is_symlink():
        raise ValueError("Evidence backup already exists; preserve it and review the task")
    drafts = read_json(run_dir / "deliverables.json")
    for name in ["evidence.json", "deliverables.json", "run.json", "index.html"]:
        if (run_dir / name).is_symlink():
            raise ValueError("Task output must not be a symlink")
    write_text(backup, evidence_path.read_text(), exclusive=True)
    history.append({"sha256": manifest["evidence_sha256"], "backup": backup.name, "updated_at_utc": now()})
    evidence["sources"].append(source)
    evidence["ready_for_drafting"] = True
    evidence["prepared_at_utc"] = now()
    write_json(evidence_path, evidence)
    drafts["source_reading_levels"][source["source_id"]] = "official_page"
    write_json(run_dir / "deliverables.json", drafts)
    manifest["evidence_history"] = history
    manifest["evidence_sha256"] = digest(evidence_path)
    manifest["status"] = "awaiting_draft_revision"
    for key in ARTIFACTS:
        manifest["steps"][key] = "pending_revision"
    manifest["steps"]["citation_check"] = "pending"
    write_json(run_dir / "run.json", manifest)
    request = read_json(run_dir / "request.json")
    write_text(run_dir / "index.html", index_html(request["topic"], errors=["Evidence was expanded; revise all drafts against the new evidence version before delivery"]))
    return {"status": "source_added_revision_required", "source_id": source["source_id"], "title": source["title"], "last_reviewed_as_displayed": source.get("last_reviewed_as_displayed")}


def markdown_for(item, sources, evidence):
    lines = ["# " + item["title"].strip(), "", "> 初稿，待医护专业审核；引用及结构检查不等于医学事实审核。", "", item["body_markdown"].strip(), "", "## 资料来源", ""]
    for sid in item["source_ids"]:
        s = sources[sid]
        lines.append(f'- [{sid}] {s["title"]}；实际读取：{LEVEL_LABELS.get(s["retrieval_level"], s["retrieval_level"])}；PMID：{s.get("pmid") or "不适用/未取得"}；DOI：{s.get("doi") or "不适用/未取得"}；{s["url"]}')
        if s.get("last_reviewed_as_displayed"):
            lines.append('  官网标示复核时间：' + s["last_reviewed_as_displayed"] + '；不等于现行临床指南。')
    origin = {"live_public_retrieval": "本次公开查询", "imported_previous_retrieval_not_rechecked_online": "导入以往查询，本次未重新联网核验"}.get(evidence["origin"], evidence["origin"])
    lines.extend(["", "原始文献检索时间：" + str(evidence.get("retrieved_at_utc") or "未取得"), "来源方式：" + origin, "", "## 待核查事项", ""])
    lines.extend("- " + v for v in (item["unverified_items"] or ["由指定医护人员核对适用范围与表述后使用。 "]))
    return "\n".join(lines) + "\n"


def index_html(topic, drafts=None, evidence=None, errors=None):
    esc = lambda value: html.escape(str(value), quote=True)
    sections = []
    if errors:
        sections.append('<section><h2>本次校验未通过</h2><ul>' + "".join("<li>" + esc(e) + "</li>" for e in errors) + "</ul><p>没有确认本轮草稿完成；如目录已有旧稿，请以 run.json 的状态为准。</p></section>")
    elif drafts:
        for key, (label, filename) in ARTIFACTS.items():
            item = drafts["artifacts"][key]
            sections.append(f'<section><span class="tag">{esc(label)}</span><h2>{esc(item["title"])}</h2><pre>{esc(item["body_markdown"])}</pre><a href="{esc(filename)}">打开可编辑文稿 ↗</a></section>')
        sections.append('<section><h2>共用资料来源</h2><ul>' + "".join(f'<li>[{esc(s["source_id"])}] <a href="{esc(safe_url(s["url"]))}" target="_blank" rel="noopener noreferrer">{esc(s["title"])}</a><small>实际读取：{esc(LEVEL_LABELS.get(s["retrieval_level"], s["retrieval_level"]))}；{esc("已取得官网正文文本，需核对时效及适用范围" if s["retrieval_level"] == "official_page" else "论文全文未读取")}</small></li>' for s in evidence["sources"]) + "</ul></section>")
    return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>医生工作台成果</title><style>body{margin:0;background:#eef5fa;color:#172b3a;font:16px/1.75 system-ui,"PingFang SC",sans-serif}main{max-width:1040px;margin:50px auto;padding:0 24px 60px}h1{font-size:36px;line-height:1.3}h2{font-size:23px}section{background:white;border:1px solid #dbe7f0;border-radius:18px;padding:28px;margin:22px 0;box-shadow:0 7px 25px #214e7510}a{color:#1769a0;text-decoration:none}.tag{font-size:13px;color:#1769a0;background:#e7f3fc;padding:5px 10px;border-radius:8px}pre{font:inherit;white-space:pre-wrap;overflow-wrap:anywhere}small{display:block;color:#657b8c}li{margin:13px 0}.note{color:#657b8c}</style><main><span class="tag">iPolloWork 医生工作台</span><h1>' + esc(topic) + '</h1><p class="note">文献证据 → 教学汇报 ＋ 患者科普 · 初稿待专业审核</p>' + "".join(sections) + '<p class="note">此页面只查看本任务的本地成果，不向外部发送资料。</p></main></html>'


def finalize_run(run_dir):
    if run_dir.is_symlink():
        raise ValueError("Run directory must not be a symlink")
    manifest = read_json(run_dir / "run.json")
    evidence = read_json(run_dir / "evidence.json")
    request = read_json(run_dir / "request.json")
    drafts = read_json(run_dir / "deliverables.json")
    errors = validate_drafts(manifest, evidence, drafts, digest(run_dir / "evidence.json"))
    report = {"checked_at_utc": now(), "passed": not errors, "errors": errors,
              "checks": ["evidence integrity", "readable material", "required drafts", "source ID consistency", "reading level consistency"],
              "medical_facts_validated": False, "human_review_required": True}
    # Preflight all output paths before changing any existing generated artifact.
    for name in ["validation.json", "run.json", "index.html"] + [v[1] for v in ARTIFACTS.values()]:
        if (run_dir / name).is_symlink():
            raise ValueError("Generated artifact path must not be a symlink")
    write_json(run_dir / "validation.json", report)
    manifest["last_checked_at_utc"] = report["checked_at_utc"]
    manifest["status"] = "needs_revision" if errors else "drafts_generated_pending_review"
    manifest["steps"]["citation_check"] = "failed" if errors else "passed_structure_only"
    if not errors:
        sources = {s["source_id"]: s for s in evidence["sources"]}
        for key, (_, filename) in ARTIFACTS.items():
            write_text(run_dir / filename, markdown_for(drafts["artifacts"][key], sources, evidence))
            manifest["steps"][key] = "draft_ready"
        manifest["artifacts"] = [v[1] for v in ARTIFACTS.values()] + ["index.html"]
    write_text(run_dir / "index.html", index_html(request["topic"], drafts, evidence, errors))
    write_json(run_dir / "run.json", manifest)
    return report


def load_retriever(skill_root):
    missing = [name for name in CHILDREN if not (skill_root / name / "SKILL.md").is_file()]
    if missing:
        raise ValueError("Missing required skills: " + ", ".join(missing))
    path = skill_root / CHILDREN[0] / "scripts/search_literature.py"
    spec = importlib.util.spec_from_file_location("ipollo_medical_retriever", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    prepare = commands.add_parser("prepare")
    prepare.add_argument("--topic", required=True)
    group = prepare.add_mutually_exclusive_group(required=True)
    for mode in ("query", "pmid", "doi", "records"):
        group.add_argument("--" + mode)
    prepare.add_argument("--output-dir", type=Path, required=True)
    prepare.add_argument("--limit", type=int, choices=range(1, 21), default=5)
    finalize = commands.add_parser("finalize")
    finalize.add_argument("--run-dir", type=Path, required=True)
    add_page = commands.add_parser("add-official-page")
    add_page.add_argument("--run-dir", type=Path, required=True)
    add_page.add_argument("--url", required=True)
    args = parser.parse_args()
    try:
        if args.command == "add-official-page":
            result = add_official_page(args.run_dir, args.url)
            print(json.dumps(result, ensure_ascii=False, indent=2))
            return 0
        if args.command == "finalize":
            report = finalize_run(args.run_dir)
            print(json.dumps(report, ensure_ascii=False, indent=2))
            return 0 if report["passed"] else 1
        if not args.topic.strip() or len(args.topic) > 500:
            raise ValueError("Provide a non-empty topic of at most 500 characters")
        if args.output_dir.exists() or args.output_dir.is_symlink():
            raise ValueError("Choose a new task directory; existing tasks are preserved")
        retriever = load_retriever(Path(__file__).resolve().parents[2])
        if args.records:
            raw = read_json(Path(args.records))
            origin = "imported_previous_retrieval_not_rechecked_online"
            query = {"records_file": str(Path(args.records).resolve())}
        else:
            mode, value = next((m, getattr(args, m).strip()) for m in ("query", "pmid", "doi") if getattr(args, m) is not None)
            if not value or len(value) > 2000 or any(ord(c) < 32 for c in value):
                raise ValueError("Invalid or empty retrieval query")
            if mode == "pmid" and not re.fullmatch(r"[0-9]{1,10}", value):
                raise ValueError("PMID must contain 1 to 10 digits")
            if mode == "doi" and not re.fullmatch(r"10\.[0-9]{4,9}/[^\s\"<>]+", value):
                raise ValueError("Expected a DOI identifier")
            raw = retriever.retrieve(mode, value, args.limit)
            query = {"mode": mode, "value": value}
            origin = "live_public_retrieval"
        request = {"topic": args.topic.strip(), "created_at_utc": now(), "query": query,
                   "outputs": list(ARTIFACTS), "default_teaching_minutes": 5, "default_patient_words_zh": 300}
        manifest = prepare_run(args.output_dir, request, raw, origin)
        print(json.dumps({"run_dir": str(args.output_dir.resolve()), "status": manifest["status"],
                          "next": "Read evidence, write the three actual drafts into deliverables.json, then finalize" if manifest["status"] == "awaiting_drafts" else "Explain missing evidence; do not generate medical draft bodies"}, ensure_ascii=False, indent=2))
        return 0 if manifest["status"] == "awaiting_drafts" else 1
    except (ValueError, OSError, KeyError, TypeError, URLError, json.JSONDecodeError) as exc:
        print(json.dumps({"status": "error", "reason": str(exc)}, ensure_ascii=False), file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())

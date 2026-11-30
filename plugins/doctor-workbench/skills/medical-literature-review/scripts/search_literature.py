#!/usr/bin/env python3
"""Small, read-only PubMed/Europe PMC retriever; Python standard library only."""

import argparse
from datetime import datetime, timezone
from html import unescape
from html.parser import HTMLParser
import json
import os
from pathlib import Path
import re
import socket
import sys
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen
import xml.etree.ElementTree as ET

MAX_BYTES = 8 * 1024 * 1024
TIMEOUT = 18
_last_ncbi_request = 0.0


class RetrievalError(Exception):
    pass


class PlainText(HTMLParser):
    def __init__(self):
        super().__init__()
        self.parts = []

    def handle_data(self, data):
        self.parts.append(data)


def clean_html(value):
    parser = PlainText()
    parser.feed(value or "")
    return " ".join(unescape(" ".join(parser.parts)).split())


def node_text(node):
    return " ".join(" ".join(node.itertext()).split()) if node is not None else ""


def fetch(base, params):
    global _last_ncbi_request
    if base.startswith("https://eutils.ncbi.nlm.nih.gov/"):
        time.sleep(max(0.0, 0.4 - (time.monotonic() - _last_ncbi_request)))
        _last_ncbi_request = time.monotonic()
        params = dict(params, tool="ipollowork-medical-pilot")
        for env_name, key in [("NCBI_API_KEY", "api_key"), ("NCBI_EMAIL", "email")]:
            if os.getenv(env_name):
                params[key] = os.environ[env_name]
    request = Request(base + "?" + urlencode(params), headers={
        "User-Agent": "iPolloWork-Medical-Pilot/1.0", "Accept": "application/json, application/xml, text/xml"
    })
    try:
        with urlopen(request, timeout=TIMEOUT) as response:
            raw = response.read(MAX_BYTES + 1)
    except HTTPError as exc:
        raise RetrievalError("HTTP " + str(exc.code)) from None
    except (URLError, TimeoutError, socket.timeout, OSError) as exc:
        # Do not expose request URLs, environment credentials, or proxy details.
        raise RetrievalError("Connection unavailable (" + type(exc).__name__ + ")") from None
    if len(raw) > MAX_BYTES:
        raise RetrievalError("Response exceeds the 8 MiB limit")
    return raw


def parse_pubmed(raw):
    try:
        root = ET.fromstring(raw)
    except ET.ParseError:
        raise RetrievalError("Invalid PubMed XML response") from None
    if root.tag != "PubmedArticleSet":
        raise RetrievalError("Unexpected PubMed response; no article set returned")
    if root.find(".//ERROR") is not None:
        raise RetrievalError("PubMed returned an error")
    records = []
    for item in list(root.findall("PubmedArticle")) + list(root.findall("PubmedBookArticle")):
        pmid = node_text(item.find(".//PMID"))
        if not re.fullmatch(r"[0-9]{1,10}", pmid):
            continue
        # References have their own ArticleIdList: never treat a cited DOI as
        # the identifier of the article being retrieved.
        id_nodes = item.findall("./PubmedData/ArticleIdList/ArticleId")
        id_nodes += item.findall("./PubmedBookData/ArticleIdList/ArticleId")
        ids = {e.get("IdType"): node_text(e) for e in id_nodes}
        doi = ids.get("doi") or node_text(item.find("./MedlineCitation/Article/ELocationID[@EIdType='doi']"))
        title = node_text(item.find(".//ArticleTitle"))
        sections = [{"label": e.get("Label") or e.get("NlmCategory") or "", "text": node_text(e)}
                    for e in item.findall(".//Abstract/AbstractText") if node_text(e)]
        authors = []
        for author in item.findall(".//AuthorList/Author"):
            name = node_text(author.find("CollectiveName")) or " ".join(filter(None, [
                node_text(author.find("ForeName")), node_text(author.find("LastName"))]))
            if name:
                authors.append(name)
        pmcid = ids.get("pmc", "")
        records.append({
            "title": title, "authors": authors, "journal": node_text(item.find(".//Journal/Title")),
            "year": node_text(item.find(".//PubDate/Year")) or node_text(item.find(".//PubDate/MedlineDate")),
            "pmid": pmid, "doi": doi, "pmcid": pmcid,
            "url": "https://pubmed.ncbi.nlm.nih.gov/" + pmid + "/",
            "source": "PubMed", "publication_types": [node_text(e) for e in item.findall(".//PublicationType")],
            "abstract_sections": sections, "retrieval_level": "abstract" if sections else "metadata",
            "full_text_read": False,
        })
    return records


def pubmed(mode, value, limit):
    if mode == "pmid":
        ids, total = [value], None
    else:
        term = value if mode == "query" else '"' + value + '"[DOI]'
        try:
            payload = json.loads(fetch("https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi", {
                "db": "pubmed", "term": term, "retmode": "json", "retmax": limit,
            }))
            if payload.get("error"):
                raise RetrievalError("PubMed search returned an error")
            result = payload["esearchresult"]
            if result.get("errorlist"):
                raise RetrievalError("PubMed rejected part of the search expression")
            total, ids = int(result["count"]), result["idlist"]
            if not isinstance(ids, list) or any(not re.fullmatch(r"[0-9]{1,10}", str(v)) for v in ids):
                raise RetrievalError("Unexpected PubMed identifier list")
        except (ValueError, KeyError, TypeError, AttributeError):
            raise RetrievalError("Invalid PubMed search response") from None
    if not ids:
        return 0, []
    records = parse_pubmed(fetch("https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi", {
        "db": "pubmed", "id": ",".join(ids[:limit]), "retmode": "xml",
    }))
    if ids and not records:
        if mode == "pmid":
            return 0, []
        raise RetrievalError("Search returned identifiers but article records were unavailable")
    return total, records


def parse_europe_pmc(payload):
    try:
        total = int(payload["hitCount"])
        items = payload["resultList"]["result"]
    except (KeyError, TypeError, ValueError):
        raise RetrievalError("Invalid Europe PMC response") from None
    if not isinstance(items, list):
        raise RetrievalError("Unexpected Europe PMC result list")
    records = []
    for item in items:
        if not isinstance(item, dict):
            raise RetrievalError("Unexpected Europe PMC record")
        pmid = str(item.get("pmid") or (item.get("id") if item.get("source") == "MED" else "") or "")
        pmid = pmid if re.fullmatch(r"[0-9]{1,10}", pmid) else ""
        pmcid = str(item.get("pmcid") or "")
        doi = str(item.get("doi") or "")
        abstract = clean_html(item.get("abstractText"))
        author_list = item.get("authorList") or {}
        journal_info = item.get("journalInfo") or {}
        pub_types = item.get("pubTypeList") or {}
        authors = [v.get("fullName", "") for v in author_list.get("author", [])]
        url = ("https://pubmed.ncbi.nlm.nih.gov/" + pmid + "/") if pmid else ""
        if not url and re.fullmatch(r"PMC[0-9]+", pmcid):
            url = "https://pmc.ncbi.nlm.nih.gov/articles/" + pmcid + "/"
        if not url and doi:
            from urllib.parse import quote
            url = "https://doi.org/" + quote(doi, safe="/")
        records.append({
            "title": clean_html(item.get("title")), "authors": authors,
            "journal": (journal_info.get("journal") or {}).get("title", ""),
            "year": str(item.get("pubYear") or ""), "pmid": pmid, "doi": doi, "pmcid": pmcid,
            "url": url, "source": "Europe PMC", "publication_types": pub_types.get("pubType", []),
            "abstract_sections": [{"label": "", "text": abstract}] if abstract else [],
            "retrieval_level": "abstract" if abstract else "metadata", "full_text_read": False,
            "is_open_access": item.get("isOpenAccess") == "Y",
        })
    return total, records


def europe_pmc(mode, value, limit):
    query = value
    if mode == "pmid":
        query = "EXT_ID:" + value + " AND SRC:MED"
    elif mode == "doi":
        query = 'DOI:"' + value + '"'
    try:
        payload = json.loads(fetch("https://www.ebi.ac.uk/europepmc/webservices/rest/search", {
            "query": query, "format": "json", "resultType": "core", "pageSize": limit,
        }))
    except (ValueError, TypeError):
        raise RetrievalError("Invalid Europe PMC JSON response") from None
    return parse_europe_pmc(payload)


def retrieve(mode, value, limit=5, source="auto"):
    attempts, records, total = [], [], None
    providers = [("pubmed", pubmed), ("europepmc", europe_pmc)]
    for name, provider in providers:
        if source not in ("auto", name):
            continue
        # PubMed field syntax is not Europe PMC syntax; never silently reuse it.
        if name == "europepmc" and mode == "query" and re.search(r"\[[^\]]+\]", value):
            attempts.append({"source": name, "status": "skipped", "reason": "Translate PubMed field syntax before Europe PMC search"})
            continue
        try:
            provider_total, rows = provider(mode, value, limit)
            if mode == "pmid":
                rows = [r for r in rows if r["pmid"] == value]
            elif mode == "doi":
                rows = [r for r in rows if r["doi"].casefold() == value.casefold()]
            attempts.append({"source": name, "status": "ok" if rows else "no_results", "total_count": provider_total})
            if rows:
                seen = set()
                for row in rows:
                    key = row["pmid"] or row["doi"].casefold() or row["title"].casefold()
                    if key not in seen:
                        seen.add(key)
                        records.append(row)
                total = provider_total
                break
        except RetrievalError as exc:
            attempts.append({"source": name, "status": "unavailable", "reason": str(exc)})
    successful = [a for a in attempts if a["status"] in ("ok", "no_results")]
    uncertain = any(a["status"] in ("unavailable", "skipped") for a in attempts)
    status = "ok" if records else ("incomplete" if successful and uncertain else "no_results" if successful else "unavailable")
    return {
        "status": status, "retrieved_at_utc": datetime.now(timezone.utc).isoformat(),
        "input": {"mode": mode, "value": value, "limit": limit, "source": source},
        "attempts": attempts, "total_count": total if records else (0 if status == "no_results" else None),
        "returned_count": len(records), "records": records,
        "limitations": ["Exploratory retrieval; not an exhaustive review", "No full text downloaded or read", "Metadata and abstracts require human verification"],
        "source_policies": ["https://pubmed.ncbi.nlm.nih.gov/disclaimer/", "https://www.ncbi.nlm.nih.gov/home/about/policies/"],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group(required=True)
    for mode in ("query", "pmid", "doi"):
        group.add_argument("--" + mode)
    parser.add_argument("--source", choices=["auto", "pubmed", "europepmc"], default="auto")
    parser.add_argument("--limit", type=int, choices=range(1, 21), default=5, metavar="1..20")
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    mode, value = next((m, getattr(args, m).strip()) for m in ("query", "pmid", "doi") if getattr(args, m) is not None)
    if not value or len(value) > 2000 or any(ord(c) < 32 for c in value):
        parser.error("Input must be non-empty text, at most 2000 characters, without control characters")
    if mode == "pmid" and not re.fullmatch(r"[0-9]{1,10}", value):
        parser.error("PMID must contain 1 to 10 digits")
    if mode == "doi":
        value = re.sub(r"^https?://(?:dx\.)?doi\.org/", "", value, flags=re.I)
        if not re.fullmatch(r"10\.[0-9]{4,9}/[^\s\"<>]+", value):
            parser.error("Expected a DOI such as 10.5195/jmla.2022.1286")
    result = retrieve(mode, value, args.limit, args.source)
    rendered = json.dumps(result, ensure_ascii=False, indent=2) + "\n"
    if args.out:
        # Do not silently replace a previous evidence record or follow a symlink.
        try:
            with args.out.open("x", encoding="utf-8") as stream:
                stream.write(rendered)
        except OSError:
            parser.error("Cannot create output file; choose an existing directory and a new filename")
    print(rendered, end="")
    return 0 if result["status"] in ("ok", "no_results") else 1


if __name__ == "__main__":
    sys.exit(main())

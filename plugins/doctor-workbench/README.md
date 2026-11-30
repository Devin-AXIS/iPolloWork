# iPolloWork Doctor Workbench

Native DSH bundle `@local/doctor-workbench` 2.5.26 uses the `doctor-workbench` component ID and provides the `medical_literature`, `clinical_guidelines` and `clinical_trials` lookup tools.

## Literature report and evidence archive

For a saved comparison limited to the records and abstracts of two or three specified papers, provide their PMIDs or DOIs, the fields to compare, and the requested reading scope. The workbench retrieves the specified public records and builds side-by-side tables for study design and within-study results. A field is marked for follow-up when the acquired text does not support it.

Download the Word or Markdown narrative, CSV evidence table, and separate JSON evidence archive in Evidence and Results. The narrative presents findings, applicability and clickable original sources. The archive retains search records, supporting excerpts, source locations and review findings. Have a clinician review the document before sharing it.

New literature reports retain population thresholds expressly stated in the question, such as tumor diameter ≤2 cm. The title names the clinical population and the treatments compared. Main headings give the reader a short topic and are numbered with Chinese numerals in Word and Markdown. Full reviews of resection extent for early-stage non-small-cell lung cancer look up the JCOG0802/WJOG4607L and CALGB 140503 primary reports by PMID.

Full thoracic reports can retrieve the JCOG study group's public tables and follow-up, CALGB primary publication tables, and public PMC secondary analyses within the report date range. The comparison table links its values to the original PDF page or manuscript table and paragraph in the client, Word, and Markdown. Image-based tables use reviewed factual transcriptions after the public PDF hash is verified. Unavailable publisher supplements retain their actual retrieval status.

In the report workflow, targeted evidence checks can search for a specific outcome using an included trial's registration number. During the first rollout, this covers results reported in public abstracts for 30- and 90-day all-cause mortality after lung resection and the overall chronic eGFR slope in EMPA-KIDNEY. The preview shows the outcome, its evidence and the affected section. Confirming updates the evidence table and the corresponding text in a new version. Other unresolved fields remain visible in the workflow.

The seven-stage public literature workflow uses the model selected in the native conversation. It checkpoints batches during both initial and full-text screening. After a model failure, the workflow shows where it paused. Continue in the same task after changing models to reuse the searches and completed screening decisions. Authorized files remain limited to their approved model.

## Implemented

Verified chapters are checkpointed against the report purpose and evidence. A continuation retries the remaining chapters, and the native composer can show a saved version and its Word download when the model's closing reply is interrupted. Official discovery can try additional publisher results when the first is a link or unreadable.

A confirmed scope revision compares screening decisions with the previous saved report. The evidence sidebar and report exports show added, retained and removed studies with their screening reasons. An explicit primary-randomized-report restriction keeps subgroup and secondary analyses out of the included primary reports.

Doctor Workbench embeds the native DSH Conversation with streaming, attachments, stopping, approvals and history. Its conversation and evidence views share the same session. Return to the workbench, case form or research project in place, with the previous view preserved. Confirm use of public or synthetic material before starting.

The same session can switch deliverable tasks while retaining acquired sources and previous jobs/versions. `medical_task_select` handles explicit requests for another output; `medical_material_import` only reads authorized files inside the current workspace and rejects escapes/internal workbench files. Complete case teaching and old task records remain available.

The composer uses a compact single-row toolbar and result choices show generated titles. Patient education supports articles without mandatory FAQs. Task-array mismatches report the exact fields together. Native step context retains a source catalogue; acquired text is read from existing tool results or medical_sources_read on demand instead of repeated in full at every step.


| Module | Deliverable | Export |
| --- | --- | --- |
| Literature | Retrieved evidence table, interpretation and limitations | Word, CSV, Markdown |
| Clinical evidence | Evidence brief, applicability and verification checklist | Word, CSV, Markdown |
| Teaching/reporting | Outline, speaker notes and editable slides | Word, PPT, Markdown |
| Medication | Label evidence, risk leads and verification checklist | Word, CSV, Markdown |
| Patient communication | Plain-language explanation and FAQs | Word, Markdown |

PubMed and Europe PMC supply actual metadata/abstracts. openFDA supplies US labeling excerpts, which do not replace local labeling or hospital pharmacy rules. Approved official HTTPS pages and text PDFs can be imported. Actual source text, acquisition type, timestamp, URL and hash are retained; failed retrieval is reported honestly. Workbench source tools accept only the bound native task session. All external lookups must receive general public topics, never patient or internal case information; the input filter cannot detect every sensitive value.

Conversation turns retain their corresponding results and versions. Users can follow up, inspect quotations, edit and download. Four non-teaching modules no longer produce obligatory slides. Native confirmation, cancellation, failure and retry use real task state.

Select Case Teaching at the medical home to open the native conversation and attach TXT, Markdown, CSV, TSV, JSON, DOCX or text PDFs. Review acquired sources, timeline, conflicts and quotations in Evidence and Results. Save a review draft, or ask the assistant to create and revise Word, PPT and Design HTML. The case form remains available, and old cases and exports can still be opened.

The case handout has its own Word structure and an appendix for quotations. The editable PPT includes speaker notes and teal ward-round or navy academic themes. When Design is enabled, the conversation can request an editable copy of the saved slide HTML. That copy is edited and exported in Design. This flow does not select arbitrary templates from the Design gallery.

## Requirements and boundaries

Requires DSH 0.2.3-alpha.2 and Node 24.22.3+ on 24.x or 26.13.1+. New sessions use the built-in doctor assistant, the host's currently selected default model and native permissions. Research screening, writing and review use the model of the current session. Model credentials stay with the host. Routes admit native owner connections. Task data stays under the selected workspace's `.ipollo-medical/jobs/<id>/`. Disabling and uninstalling preserve files.

This release accepts public or synthetic material. It does not configure hospital-local models, departmental enterprise permissions, OCR, hospital systems, commercial full-text access or prescription rules. Client installation is not evidence that data remains in a hospital. Model and tool calls, storage, networking, logs and backups need a separately configured deployment. Same-process Host plugins and arbitrary shell or OS access are not isolated by these path checks.

## Build and installation

Use Node 24.22.3, run `npm ci --ignore-scripts`, `npm run check`, `npm run pack:check` and `npm pack` in this directory. Prepare the pinned DSH in the product checkout first. Shared UI controls from the adjacent `_shared/ui` directory are bundled; React and native UI primitives remain host-provided.

Select Doctor Workbench from the iPolloWork market, install it and enable it through the native plugin manager. Then open it from the sidebar. To install the standalone archive, run `dsh plugin --profile web add /absolute/path/local-doctor-workbench-2.5.26.tgz` and start the same profile with `dsh --profile web`. For isolated testing, set a disposable `DSH_HOME` for both commands.

For conversation, select a workspace and module, describe the question, optionally attach materials, confirm scope and send. Review sources and results, follow up, edit or download. For full case teaching, select a workspace, choose case teaching, import or fill synthetic material, select the doctor assistant, confirm scope and start. Resolve prompts in the native conversation, inspect the saved draft, edit into a new version and download the actual files. Citation validation proves a quoted fragment exists, not medical correctness or hospital approval. All drafts require professional review. Build-specific verification records accompany the deliverable.


## Online-first evidence (2.1.2)

Use native search for official Chinese or international sources, then acquire relevant HTML/PDF passages with page/paragraph coordinates. The volatile cache is bounded to 8 entries, 16 MiB and 15 minutes. Cited task snapshots remain with artifacts. Requirement coverage, numeric provenance and a JSON evidence archive support professional review.

## Shared decision and patient communication

The existing `medical-patient-education` Skill loads spoken-script, treatment-choice and risk-communication guidance on demand. The native reply shows the requested main script; the results pane keeps the full draft, citations and clinician notes. A patient question list does not force an FAQ. An explicit new topic uses `medical_task_select(newTopic=true)` to start a separate evidence set in the same conversation while retaining previous outputs; revisions stay in the current task.

## Research report checkpoints (2.3.4–2.3.6)

Research tasks save a source-excerpt draft after the first available evidence and update it after each search batch. Exports include outcome evidence and explicit review and full-text gaps in Word, Markdown, CSV and JSON. Use `medical_research_report({})` to save or retrieve the current version. Identical evidence reuses the version, and manual reports are preserved.

## Trial extraction and one-page synthesis (2.3.7)

The GLP-1 and obesity-related HFpEF topic prioritizes three pivotal trials and two reviews by PMID. The first report page summarizes the findings in Chinese and the appendix preserves study conditions, endpoint hierarchy, estimates, intervals and verified source excerpts. Missing source material remains explicit; the current topic rules use abstract-level evidence.

## Guideline comparison and evidence timeline (2.3.9)

The GLP-1 and obesity-related HFpEF topic adds a dated comparison of Chinese guidance, the final iCARDIO update and ESC 2026. Each entry retains the source, locator, population and recommendation grading. The evidence timeline distinguishes confirmed references from publication order. Guideline entries are release-reviewed snapshots.

## Thoracic literature citation improvements (2.3.13)

Sample sizes written as `n=554`, hazard ratios and their intervals are checked without changing source characters. When needed, a quote expands only within the same source sentence. Unsupported values remain rejected, and missing direct evidence or selected unsupported surgical terms are flagged for review. The literature result exposes per-claim quotations and Word/Markdown audit notes. This is not a complete semantic check; a clinician must review the report.

## PubMed and Europe PMC retrieval (2.3.3)

The 2.3.2 research workflow, de-duplication, trial registry and task ledger are preserved. The original `medical_literature`, research workflow and other workbench literature searches share PubMed E-utilities and Europe PMC lookup logic. They report the original query, actual per-source queries, PubMed query translation, timestamp, source status and each source's hit count. Workbench tasks retain searches and matching source IDs even for zero hits and failures; Word/Markdown and JSON evidence archives include their trace. Failures, rate limits, timeouts and genuine zero hits remain distinct. Only actual metadata and available abstracts are acquired, not full text, verified conclusions or commercial full-text rights.

## Citation and author review (2.3.8–2.3.10)

New literature records retain the indexed authors and identify truncated author lists. Reports can bind individual statements to source excerpts; unmatched statements and numbers remain review warnings. Decimal-point and middle-dot variants are compared without changing the stored quotation, sign, units or digits. Text and numeric matching cannot establish clinical meaning; all conclusions still require professional review. Existing source snapshots and report versions are not rewritten.

For per-statement literature citations, the additional 2.3.10 checks cover explicit sample counts, dimensions, follow-up intervals and hazard ratios. Equivalent unit spellings are normalized only for comparison, and publication-year labels are not treated as follow-up periods.

The Host resolves `NCBI_EMAIL` and optional `NCBI_API_KEY` from the native credential provider, with Host environment variables as fallback. Do not put values in source, conversation, logs or browser storage. An authentic contact is required for operational identification; providing it does not itself register the tool/email with NCBI. See the [NCBI usage policy](https://eutilities.github.io/site/API_Key/usageandkey/). One Host process spaces requests to each service by at least 350 ms even with a key; multiple processes sharing an IP still require an aggregate limiter. Use public general topics for external queries; patient information requires a separately approved hospital deployment.

## Evidence-grounded HFpEF article writing (2.3.14)

After fixed-topic retrieval, the conversation's selected model writes the scientific narrative using the task's acquired public evidence. The Host verifies each sentence's source and numeric matches before a separate review request checks interpretation. A failed check leaves the earlier evidence draft accessible. New Word and Markdown files contain the reading document. The JSON archive retains sentence-level references and writing provenance. Clinical review remains necessary.

## Literature author and citation refinements (2.4.1)

Author entries can include group authors or incomplete lists; do not present an entry count as a count of people. Literature tasks flag unbound text, compare common numeric spellings without modifying source quotes, and report multiple citation gaps together. These checks do not establish clinical meaning.

## Public evidence reviews (2.4.0)

Open **Literature Review** in a new medical conversation, choose public materials and ask for a topic or evidence review. The seven-step workflow saves the PICO and scope, runs recorded, bounded searches by evidence layer, screens each retrieved record, records a preliminary quality appraisal, checks cross-study differences, writes the brief and exports its audit. The audit is included in Word, Markdown and JSON. CSV is the screening and appraisal ledger. A stopped or failed run can resume by asking to continue in the same task.

Reference locations point to the abstract or public document actually acquired. A missing field or unavailable service is recorded as a gap. The automatically generated appraisal is preliminary. It needs expert review and full methods for formal grading. The current conversation model performs the structured analysis.

## Literature search and report delivery (2.4.2)

Explicit chat-only requests skip publishing. A review can limit the evidence to guidelines, China guidelines, systematic reviews or randomized trials. The plan uses the appropriate question framework and follows verified paper identifiers or trial names found in retrieved records for bounded follow-up. Review output displays a question-by-question coverage table, a study comparison and the references before the audit appendix. Word and Markdown carry clickable source titles. Request an Excel workbook or PPT in the literature question. A dated evidence timeline is available when the requested or default timeline has eligible dated sources.

## Evidence and search-state safeguards (2.4.3)

Preserves signs, comparison direction, exact units and source-specific confidence intervals; reuses acquired identifiers and distinguishes retrieval, duplicates, partial failures and capacity limits. Existing evidence snapshots stay unchanged.

## Search parameters and journal-club reports (2.4.4)

Topic searches support a separate publication window. A malformed batch item does not stop valid siblings. HFpEF writing is only offered on the corresponding targeted research turn. Journal-club prose can be generated directly from saved public sources and published with verified source fragments and separately reported evidence gaps. Existing number, sign and identifier checks are reused from 2.4.3.

## Medical report writing and editing (2.4.5)

The Medical Evidence Synthesis and Medical Report Editing skills load with the workbench. Full reviews, targeted HFpEF reports and journal-club briefs use both skills to explain findings, link studies and identify gaps in coverage and applicability. New reading editions open with a sourced summary and include comparison tables and inline links. Word exports keep the exact passages cited in the body and the seven-stage overview. Markdown and JSON include the detailed searches and evidence audit.

## Unified evidence review (2.4.6)

The seven-stage review and journal-club writing share source IDs, quantity checks and report skills. Quantity matching covers grouped sample sizes, dates, treatment cycles, patient fractions, shared follow-up intervals and compound units while preserving signs and strict inequalities. Repeating a generic publication in the same turn returns the completed report.

Layered searches prioritize exact identifiers and reserve bounded capacity for identified papers with readable evidence. PubMed and Europe PMC record their results separately. Rate-limit handling respects the provider delay and bounds retries. DOI and NEJM article links can locate the corresponding publicly readable version in PMC. A requested PowerPoint is available as a direct, editable download.

## Article full text and supplements (2.4.7)

The seven-step review screens bibliographic records and abstracts first. It then checks up to six candidates for open full text using PMID, DOI or PMCID. The workbench verifies article identity and license in PMC or Europe PMC. Article paragraphs, table rows and supplementary files have separate locations. Supplement snapshots link back to their paper. The results sidebar and report record unavailable text, unconfirmed permission, failed reads and capacity limits alongside the available abstract or record.

Individual papers can be checked using their indexed source ID. A file in the workspace may be linked when the user has permission to analyze it with the selected model. To update a saved review, request full-text retrieval and a report update in the same conversation. Newly available evidence is screened against the original question and saved in a new revision, with prior source IDs and exports retained. Sentence citations point to the actual source snapshot.

## Outcome coverage, narrative reports and guideline comparison (2.4.8)

Reviews locate results for the requested questions before drafting. The supported GLP-1 and obesity-related HFpEF review extracts the four outcomes from the primary trials acquired by the current task. It also reads the posted SUMMIT weight and walking results from ClinicalTrials.gov and keeps them distinct from registration metadata. Relevant review abstracts remain useful at their available reading level. The table checks source locations and quantities before release. Missing prose may be repaired from available passages. Results awaiting further synthesis remain visible in the saved report.

The topic reading layout puts a summary and the four outcomes first, followed by the evidence sequence, guidelines and applicability. The Chinese and open European expert consensus documents carry their original classification and location. The ESC formal release links to its source and table locator, with automated processing subject to publisher permission. Full-text retrieval adds the PLOS open XML route and retains publisher DOI links and authorized imports.

## Reading-first evidence reviews (2.4.9)

The report opens with a sourced interpretation. The HFpEF review also places a concise four-outcome overview before the detailed trial table. The timeline describes what selected trials and reviews contribute, shows shared registration IDs, and distinguishes guideline documents from official summaries and publication links. Ranked research questions cite the gap and specify a possible design and the data needed. The appendix holds the original passages, cross-study checks and full-text retrieval log.

Full-text checks prioritize screened trials and reviews with missing methods or outcomes and record the fields sought. Guideline checks add the publicly released 2026 ACC pathway key takeaways for obesity-related HFpEF and the published KDIGO 2024 executive summary recommendations on SGLT2 inhibitors in CKD. The report identifies the materials and marks any grade or text still awaiting verification.

## Trial and regulatory source documents (2.4.10)

Evidence reviews retrieve ClinicalTrials.gov posted results, protocols and statistical analysis plans for up to three identified trials per run. Results keep group names, denominators, time points, statistics and posted participant flow. Long PDFs retain the original file hash, section and physical page of each saved excerpt. Protocols and statistical analysis plans support claims about planned methods. Reports retain the official link and the retrieval status for unposted or unreadable materials. A refresh in the original conversation can save a new edition when documents are acquired.

When an article remains unavailable, DOI discovery records Crossref and, when configured, Unpaywall candidate URLs, versions and reported licences. Candidates need a separate full-text access and identity check. The dedicated `UNPAYWALL_EMAIL` native credential or Host environment variable is sent only to that service.

The official-source registry includes the Chinese Society of Cardiology, the Chinese Medical Association journal platform, the National Medical Products Administration and its Center for Drug Evaluation. Known public HTTPS documents can be imported directly. Evidence records distinguish the publisher's page and attachments from text actually read.

## HFpEF report opening and trial comparison (2.4.11)

The four-outcome HFpEF review opens with the study population, observed benefits, event boundaries and available mechanistic evidence. The comparison places the three trials in columns and keeps the estimated effects, confidence intervals, time points and cell-level citations. STEP reports a win ratio for the hierarchical composite. SUMMIT reports a hazard ratio for the clinical event composite and uses the registered median difference for walking distance. The sidebar, Word and Markdown use the same verified data. Detailed outcomes and quotation locations are available in the appendix.

## Study-level evidence and the Chinese product label (2.4.12)

The HFpEF report adds located trial methods and safety outcomes, review eligibility and sensitivity analyses. CAMEO-SEMA filling pressures and haemodynamic remission retain the time point and definition from the paper. A CKD review focused on adults without diabetes can use the prespecified DAPA-CKD subgroup effect and interval from the abstract in the report body.

The Chinese consensus points to Statement 12 and its PDF page, with an index entry when retrieval fails. The Chinese tirzepatide label is checked against the issuer's presentation, revision date and tables, with an original-file hash for stored excerpts. The report identifies the labelled indications and attributes distinct SUMMIT estimates to the label, publication and registry. Guidelines requiring publisher permission retain the official access link.

## Evidence relationships and journal club handout (2.4.13)

The timeline shows available online publication and issue dates. Relationships link to the excerpts that identify shared participants, trial registration, study inclusion or guideline references. The research questions describe the gap, proposed design, data and bias to address. The report summarizes recorded searches and assigns discussion tasks. Word downloads include a separate journal club handout that uses the same checked findings and source links.

## Medical research projects (2.5.0)

Open Medical Research Projects from the workbench to create a project plan and track objectives in the current workspace. Record progress, meeting decisions, protocol changes and results, with optional objective status updates. Plan edits retain the prior plan.

Generate editable drafts for application, kickoff, progress and discussion, midterm and closeout. Link a saved literature report at a specific version and download that report. Stage drafts export to Word and Markdown with their saved project and source references. The native doctor conversation can help refine the text, and users can save the reviewed draft in the project.

Project records are stored in the current workspace at `.ipollo-medical/projects/`. The workbench uses the existing native owner admission for public or synthetic materials.

## Outcome reconciliation and primary trial follow-up (2.5.1)

Located passages can populate the report and question table with event-free survival findings from eligible lung cancer trials and the DAPA-CKD interaction test by diabetes status. General outcome mapping checks the supporting excerpt and its numbers. In an existing literature session, an explicit request to complete the question table using saved evidence creates a new revision from the same evidence and first five stages. Existing exports remain available. The question table also appears in the results sidebar appendix.

When primary trials are scarce, the Host can try one expanded query. Before screening freezes, it can check up to two relevant PMIDs or DOIs from acquired open papers, validating the title and study type before saving. An explicit retry can acquire a manuscript supplement after checking the version, open licence and file checksum.

## Word pagination (2.5.2)

The appendix starts at its heading. The journal club handout places the search date, channels, screening counts and appendix reference after the evidence summary and before the discussion. Its body uses narrower line and paragraph spacing. The complete report includes the publication range, search queries and screening audit.

The full-text reader also checks license URLs declared in JATS `license_ref` elements against the recognized open licenses. Bibliography follow-up uses the acquired article and keeps the original trial identity in the search record.

## Question-level evidence completeness (2.5.3)

The question table separates confirmed findings from fields that need original material or further verification. Field citations are checked against the saved source excerpt and its numeric values before export. The CKD comparison keeps subgroup event estimates apart from overall results and records each available phase of the eGFR slope. The full report, results sidebar, JSON and requested Excel workbook expose the field audit.

## Continue literature research in natural language (2.5.10)

The workbench recognizes practical cues such as preparing a discussion or a research proposal. When the evidence scope changes, confirmation continues searching and screening in the same task and preserves earlier report downloads. A short reply such as “chat is fine” or “give me Word” can resume the original request after a delivery clarification.

## Ask a literature question directly (2.5.9)

Enter the question in Literature Search and Review. The workbench detects the requested action, depth, audience, scope, and deliverable. Review the detected purpose, change it explicitly if needed, or add optional research scope before opening the native conversation with the original wording.

Checking the publication details of a PMID opens identifier lookup. Reviewing the design and limitations of that PMID opens single-paper reading. An explicit comprehensive review uses the seven-step flow. A saved report can be reused for a journal club or proposal in the same conversation, with earlier versions available. A comprehensive review requested only in chat returns the checked answer there. Conflicting instructions about the deliverable or scope may need one clarification.

## Evidence-grounded writing by report purpose (2.5.8)

The full report, journal club and proposal use the same verified evidence and independently written text. The current conversation model drafts each by purpose and reviews each sentence against its cited source passages. The tool also checks exact source locations and numeric provenance before saving. Medical review is recorded separately.

Open Evidence and Results to save a different purpose from the same evidence or retry an earlier report that lacks reviewed text. If writing or review fails, the app identifies the saved evidence draft and provides a retry. The full report and purpose-specific reader documents keep the evidence archive as a separate download. Existing versions stay available.

## Start a literature task by purpose (2.5.7)

Choose a quick answer, identifier check, single-paper reading, full evidence report, journal club report, or research proposal before entering a question. Report modes accept optional population, outcomes, and source scope. The selected purpose and question are inserted in the native composer for review before sending.

The full report keeps the seven-step review, comparative tables, and timeline. The evidence archive records the source audit. Journal club reports prioritize key outcomes and discussion. Proposal drafts prioritize evidence gaps, proposed design, data and bias control. Each has its own results view, Word and Markdown. An existing evidence snapshot can be used to save another report layout while retaining earlier versions.

## Study-level appraisal and targeted evidence (2.5.6)

The appraisal records each study's design, use, limitations, and exact source locations. It identifies the material actually read and counts incomplete studies, trial records, and official documents separately.

Open a pending item in Evidence and Results to review its source and request targeted retrieval. A research field accepts an optional PMID tied to a trial already associated with the question. The result previews the base version, material status and verified field changes. Saving requires explicit confirmation and retains previous downloads. Pending permissions, unpublished material, and previews without verified changes retain the base report version.

## Literature workflow (2.5.5)

Open Evidence and Results in the native conversation to review the task card and its framework, seven checkpoints, searches, screening decisions, quality review, and comparisons. Pending materials show availability and publisher links. Evidence questions retain their recorded limitations and source IDs.

The active task offers actions to resume a checkpoint, retrieve original materials, or save a new version from the verified source snapshot. Each action fills the native composer for review and preserves any existing draft or attachments. Earlier report versions remain available through the existing downloads.

## CKD trial materials (2.5.4)

The DAPA-CKD and EMPA-KIDNEY comparison gives the prespecified eGFR slope report a targeted lookup and a place in the full-text queue. A full-text refresh can recover it for a saved task. The question table uses the licensed article and its verified supplement for overall and subgroup estimates. An estimate visible only in a figure remains an explicit review item. Selected EMA reviewer passages are version-checked and attributed separately from the journal trial reports.

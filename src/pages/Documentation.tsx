import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { ArrowDownToLine, ArrowRight, BookOpenText, Check, CircleAlert, ClipboardList, Copy, FileCheck2, FileText, FolderOpen, LoaderCircle, Printer, Sparkles } from 'lucide-react'
import { errorMessage } from '../components/ui'
import { Markdown } from '../components/Markdown'
import { api } from '../services/api'
import type { PipelineRun, ProjectIdea, ProjectReport } from '../types/models'

import type { ReportKind } from '../lib/reportGeneration'

const reportOptions: { kind: ReportKind; title: string; description: string; icon: typeof FileText }[] = [
  { kind: 'synopsis', title: 'Project Synopsis', description: 'A concise overview of your idea, goals, and proposed solution.', icon: FileText },
  { kind: 'methodology', title: 'Methodology', description: 'Development phases, tools, validation methods, and evaluation criteria.', icon: Sparkles },
  { kind: 'progress', title: 'Progress Report', description: 'Your milestone status, completed work, and next steps.', icon: ClipboardList },
  { kind: 'final', title: 'Final Project Report', description: 'A submission-ready summary of the project blueprint.', icon: FileCheck2 },
]

const reportTitle = (kind: ReportKind) => reportOptions.find(item => item.kind === kind)?.title ?? 'Document'
const newestFirst = (list: ProjectReport[]) => [...list].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
const savedAt = (value: string) => new Date(value).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })

export default function Documentation() {
  const [projects, setProjects] = useState<ProjectIdea[]>([])
  const [projectId, setProjectId] = useState('')
  const [run, setRun] = useState<PipelineRun | null>(null)
  const [generated, setGenerated] = useState<ProjectReport | null>(null)
  // Every document generated for the selected project, loaded from where it was saved.
  const [reports, setReports] = useState<ProjectReport[]>([])
  const [reportsLoading, setReportsLoading] = useState(false)
  const [reportsError, setReportsError] = useState('')
  const [generating, setGenerating] = useState<ReportKind | null>(null)
  const [copied, setCopied] = useState(false)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [params] = useSearchParams()
  const previewRef = useRef<HTMLElement>(null)
  const [loading, setLoading] = useState(true)
  const [detailLoading, setDetailLoading] = useState(false)
  const [error, setError] = useState('')
  const project = projects.find(item => item.id === projectId) ?? null

  useEffect(() => {
    let cancelled = false
    api.listProjects().then(list => { if (!cancelled) { setProjects(list); setProjectId(list.find(item => item.id === params.get('project'))?.id ?? list[0]?.id ?? '') } })
      .catch(e => { if (!cancelled) setError(errorMessage(e)) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    let cancelled = false
    setRun(null); setGenerated(null); setReports([])
    setError(''); setReportsError('')
    if (!project) return () => { cancelled = true }
    setDetailLoading(true)
    setReportsLoading(true)
    api.listReports(project.id)
      .then(list => { if (!cancelled) setReports(newestFirst(list)) })
      .catch(e => { if (!cancelled) setReportsError(errorMessage(e)) })
      .finally(() => { if (!cancelled) setReportsLoading(false) })
    const runPromise = project.latestRunId ? api.getPipelineRun(project.latestRunId) : Promise.resolve(null)
    runPromise
      .then(value => { if (!cancelled) setRun(value) })
      .catch(e => { if (!cancelled) setError(errorMessage(e)) })
      .finally(() => { if (!cancelled) setDetailLoading(false) })
    return () => { cancelled = true }
  }, [projectId])

  const content = useMemo(() => typeof generated?.content === 'string' ? generated.content : '', [generated])
  useEffect(() => { setDraft(generated?.content ?? ''); setEditing(false) }, [generated])
  const effectiveContent = editing ? draft : content
  const generateReportFor = async (kind: ReportKind) => {
    if (!project) return
    setGenerating(kind)
    setError('')
    try {
      const report = await api.generateReport(project.id, kind)
      if (typeof report?.content !== 'string' || !report.content.trim()) throw new Error('The document was generated without any content. Please try again.')
      setReports(current => newestFirst([report, ...current.filter(item => item.id !== report.id)]))
      openReport(report)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setGenerating(null)
    }
  }
  const openReport = (report: ProjectReport) => {
    setGenerated(report)
    // Bring the document into view once it has rendered.
    window.setTimeout(() => previewRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60)
  }
  const downloadFile = (blob: Blob, extension: string) => {
    if (!project || !generated) return
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `${project.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}-${generated.kind}-report.${extension}`
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  const download = () => { if (effectiveContent) downloadFile(new Blob([effectiveContent], { type: 'text/markdown;charset=utf-8' }), 'md') }
  const copy = async () => {
    try { await navigator.clipboard.writeText(effectiveContent); setCopied(true); window.setTimeout(() => setCopied(false), 2000) }
    catch { setError('Copying is not available in this browser. Use the Markdown download instead.') }
  }
  const downloadWord = () => { if (effectiveContent && project) downloadFile(new Blob([makeWordHtml(effectiveContent, project.title)], { type: 'application/msword;charset=utf-8' }), 'doc') }

  if (loading) return <p className="page-loading"><LoaderCircle className="spin" size={18} /> Loading your documents…</p>
  if (!project) return <section className="docs-empty">
    <span className="docs-empty-icon"><BookOpenText size={22} /></span><span className="muted-label">DOCUMENTATION</span>
    <h1>Your project reports will live here.</h1><p>Create a project first. Then generate a synopsis, methodology, progress report, or final report here.</p>
    {error && <p className="form-error" role="alert"><CircleAlert size={15} /> {error}</p>}
    <Link className="button button-primary" to="/create">Share an idea</Link>
  </section>

  return <section className="documentation-page" aria-labelledby="documentation-title">
    <header className="docs-page-head">
      <div><span className="muted-label"><Sparkles size={13} /> PROJECT LIBRARY</span><h1 id="documentation-title">Documentation &amp; Reports</h1><p>Turn your saved idea, blueprint and progress into documents you can submit.</p></div>
      <label className="docs-project-select"><span>SELECT PROJECT</span><select aria-label="Choose a project" value={projectId} onChange={event => setProjectId(event.target.value)}>{projects.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
    </header>
    {error && <p className="form-error" role="alert"><CircleAlert size={15} /> {error}</p>}
    <div className="docs-project-summary"><div className="docs-project-icon"><BookOpenText size={19} /></div><div><span className="muted-label">CURRENT PROJECT</span><strong>{project.title}</strong><p>{project.description}</p></div><Link to={`/projects/${project.id}`} className="docs-view-blueprint">View blueprint <ArrowRight size={14} /></Link></div>
    <div className="docs-report-grid">
      {reportOptions.map(option => {
        const Icon = option.icon
        const unavailable = option.kind !== 'synopsis' && !run?.results
        return <article className={`docs-report-card${generated?.kind === option.kind ? ' selected' : ''}`} key={option.kind}>
          <span className={`docs-report-icon ${option.kind}`}><Icon size={19} /></span>
          <div className="docs-report-copy"><h2>{option.title}</h2><p>{option.description}</p></div>
          <button type="button" className={generated?.kind === option.kind ? 'button button-primary' : 'button button-ghost'} onClick={() => generateReportFor(option.kind)} disabled={unavailable || detailLoading || generating !== null}>
            {detailLoading ? <><LoaderCircle size={15} className="spin" /> Loading…</> : generating === option.kind ? <><LoaderCircle size={15} className="spin" /> Generating…</> : generated?.kind === option.kind ? 'Regenerate' : 'Generate'}
          </button>
          {unavailable && <small>Available after the project analysis finishes.</small>}
        </article>
      })}
    </div>
    <section className="docs-saved" aria-labelledby="docs-saved-title">
      <div className="docs-saved-head"><div><span className="muted-label">SAVED DOCUMENTS</span><h2 id="docs-saved-title">Your documents for this project</h2></div>{reports.length > 0 && <span className="docs-saved-count">{reports.length} saved</span>}</div>
      {reportsLoading ? <p className="docs-saved-empty" role="status"><LoaderCircle size={15} className="spin" /> Loading saved documents…</p>
        : reportsError ? <p className="form-error" role="alert"><CircleAlert size={15} /> Your saved documents could not be loaded: {reportsError}</p>
        : reports.length === 0 ? <p className="docs-saved-empty">No documents yet. Generate one above and it is saved here, so you can open it again any time.</p>
        : <ul className="docs-saved-list">{reports.map(report => {
          const open = generated?.id === report.id
          return <li key={report.id} className={open ? 'open' : undefined}>
            <span className={`docs-report-icon ${report.kind}`}><FileText size={16} /></span>
            <div><strong>{reportTitle(report.kind)}</strong><small>Saved {savedAt(report.createdAt)}</small></div>
            <button type="button" className={open ? 'button button-primary button-small' : 'button button-ghost button-small'} onClick={() => openReport(report)} aria-pressed={open}><FolderOpen size={14} /> {open ? 'Viewing' : 'Open'}</button>
          </li>
        })}</ul>}
    </section>
    {generated && <section className="docs-preview" aria-labelledby="docs-preview-title" ref={previewRef}>
      <div className="docs-preview-head"><div><span className="muted-label">REPORT PREVIEW</span><h2 id="docs-preview-title">{reportTitle(generated.kind)}</h2><small className="docs-preview-saved">Saved {savedAt(generated.createdAt)}</small></div><div className="docs-export-actions"><button type="button" className="button button-ghost" onClick={() => setEditing(value => !value)}>{editing ? 'Preview' : 'Edit content'}</button><button type="button" className="button button-primary" onClick={() => window.print()}><Printer size={15} /> Save as PDF</button><button type="button" className="button button-ghost" onClick={downloadWord}><FileText size={15} /> Word (.doc)</button><button type="button" className="button button-ghost" onClick={download}><ArrowDownToLine size={15} /> Markdown</button><button type="button" className="button button-ghost" onClick={copy}>{copied ? <><Check size={15} /> Copied</> : <><Copy size={15} /> Copy</>}</button></div></div>
      {editing ? <div className="docs-editor"><label htmlFor="synopsis-editor">Edit generated content</label><textarea id="synopsis-editor" value={draft} onChange={event => setDraft(event.target.value)} /></div> : effectiveContent.trim() ? <div className="docs-paper"><Markdown className="doc-render" text={effectiveContent} /></div> : <p className="form-error" role="alert"><CircleAlert size={15} /> This document has no content. Generate it again.</p>}
      <p className="docs-preview-note">Generated from your saved project information, analysis, and milestone updates. Save as PDF opens your browser’s print dialog; choose “Save as PDF.” The Word file opens in Word-compatible applications.</p>
    </section>}
  </section>
}

function makeWordHtml(markdown: string, title: string) {
  const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  const blocks = markdown.split('\n').map(line => {
    const safe = escape(line).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    if (line.startsWith('### ')) return `<h3>${escape(line.slice(4))}</h3>`
    if (line.startsWith('## ')) return `<h2>${escape(line.slice(3))}</h2>`
    if (line.startsWith('# ')) return `<h1>${escape(line.slice(2))}</h1>`
    if (line.startsWith('- ')) return `<p class="bullet">&#8226; ${safe.slice(2)}</p>`
    return line.trim() ? `<p>${safe}</p>` : '<p>&nbsp;</p>'
  }).join('\n')
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="ProgId" content="Word.Document"><title>${escape(title)}</title><style>body{font-family:Calibri,Arial,sans-serif;color:#202333;line-height:1.55;margin:2.5cm}h1{color:#5544d8;font-size:24pt}h2{color:#5544d8;margin-top:22pt;font-size:16pt}h3{margin-top:16pt;font-size:13pt}.bullet{margin-left:18pt}</style></head><body>${blocks}</body></html>`
}

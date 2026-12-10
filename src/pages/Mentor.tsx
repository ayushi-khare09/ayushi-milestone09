import { Fragment, useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { ArrowRight, CalendarCheck, CircleAlert, FileText, LoaderCircle, MessageCircle, Send, ShieldCheck, Trash2 } from 'lucide-react'
import { errorMessage } from '../components/ui'
import { Markdown } from '../components/Markdown'
import { useProjectSummaries, type ProjectSummary } from '../hooks/useProjectSummaries'
import { api, isDemoMode } from '../services/api'
import { projectTypeLabel } from '../lib/skills'

type ChatMessage = { id: string; role: 'student' | 'mentor'; text: string; createdAt: string; senderName?: string | null }
const MAX_MESSAGE = 2000
const newMessage = (role: ChatMessage['role'], text: string): ChatMessage => ({ id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, role, text, createdAt: new Date().toISOString() })
const timeLabel = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
const dayKey = (iso: string) => new Date(iso).toDateString()
/** "Today", "Yesterday", or the full date, for the divider above each day's messages. */
function dayLabel(iso: string) {
  const date = new Date(iso)
  const today = new Date()
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1)
  if (date.toDateString() === today.toDateString()) return 'Today'
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday'
  return date.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: date.getFullYear() === today.getFullYear() ? undefined : 'numeric' })
}
const sleep = (ms: number) => new Promise(resolve => window.setTimeout(resolve, ms))
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** Questions worth asking at this point in the project, written the way a student would say them. */
function suggestedPrompts(project: ProjectSummary): string[] {
  const next = project.nextMilestone
  if (!project.milestonesTotal) return ['Where do I start?', 'Is my idea too big?', 'What should I learn first?']
  if (!next) return ['How do I prepare for the demo?', 'What goes in the final report?', 'How do I test everything?']
  return [`How do I start week ${next.week}?`, "I'm stuck and not sure why", 'Am I on track?', 'How do I test this?']
}

/** Shows a reply word by word, like someone typing, then hands back to the normal rendering. */
function TypedReply({ text, onDone, onProgress }: { text: string; onDone: () => void; onProgress: () => void }) {
  const words = useRef(text.split(/(\s+)/))
  const [count, setCount] = useState(0)
  useEffect(() => {
    if (count >= words.current.length) { onDone(); return }
    const timer = window.setTimeout(() => { setCount(value => Math.min(words.current.length, value + 3)); onProgress() }, 28)
    return () => window.clearTimeout(timer)
  }, [count]) // eslint-disable-line react-hooks/exhaustive-deps
  return <Markdown text={words.current.slice(0, count).join('')} />
}

export default function Mentor() {
  const { projects, error: loadError } = useProjectSummaries()
  const [params] = useSearchParams()
  const [projectId, setProjectId] = useState('')
  const [messages, setMessages] = useState<ChatMessage[]>([])
  // The reply currently being "typed" out, if any.
  const [typingId, setTypingId] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [checkInOpen, setCheckInOpen] = useState(false)
  const [checkInWeek, setCheckInWeek] = useState(1)
  const [completedWork, setCompletedWork] = useState('')
  const [blockers, setBlockers] = useState('')
  const [nextFocus, setNextFocus] = useState('')
  const [historyLoading, setHistoryLoading] = useState(false)
  const [sending, setSending] = useState(false)
  const [confirmClear, setConfirmClear] = useState(false)
  const [error, setError] = useState('')
  const messagesRef = useRef<HTMLDivElement>(null)
  const composerRef = useRef<HTMLTextAreaElement>(null)
  const project = projects?.find(item => item.id === projectId) ?? null

  // Open the project named in the link (?project=…), otherwise the most recent one.
  useEffect(() => {
    if (!projects) return
    const requestedProject = projects.find(item => item.id === params.get('project'))
    if (requestedProject) setProjectId(requestedProject.id)
    else if (!projectId) setProjectId(projects[0]?.id ?? '')
  }, [projects, params, projectId])

  // Each project has its own conversation: switching project loads only that project's history.
  useEffect(() => {
    let cancelled = false
    setError('')
    setCheckInOpen(false)
    setConfirmClear(false)
    setCompletedWork('')
    setBlockers('')
    setNextFocus('')
    setTypingId(null)
    setMessages([])
    if (!project) return () => { cancelled = true }

    setHistoryLoading(true)
    api.getMentorMessages(project.id).catch(() => []).then(history => {
      if (cancelled) return
      setMessages(history.map(m => ({ id: m.id, role: m.role, text: m.text, createdAt: m.createdAt, senderName: m.senderName })))
    }).finally(() => { if (!cancelled) setHistoryLoading(false) })
    return () => { cancelled = true }
  }, [projectId, params])

  const scrollToEnd = (smooth = true) => {
    const box = messagesRef.current
    if (box) box.scrollTo({ top: box.scrollHeight, behavior: smooth ? 'smooth' : 'auto' })
  }
  // Keep the newest message in view by scrolling the conversation, not the whole page.
  useEffect(() => { scrollToEnd() }, [messages, sending])

  // The composer grows with what is typed, up to a few lines.
  useEffect(() => {
    const field = composerRef.current
    if (!field) return
    field.style.height = 'auto'
    field.style.height = `${Math.min(field.scrollHeight, 160)}px`
  }, [draft])

  const currentWeek = project
    ? Math.min(project.durationWeeks, Math.max(1, Math.floor((Date.now() - new Date(project.createdAt).getTime()) / (7 * 24 * 60 * 60 * 1000)) + 1))
    : 1
  const send = async (text: string): Promise<boolean> => {
    const question = text.trim()
    if (!question || !project || sending) return false
    // Show the student's message straight away; it is swapped for the saved copy when the reply arrives.
    const pending = newMessage('student', question)
    setMessages(current => [...current, pending])
    setDraft('')
    setSending(true)
    setError('')
    try {
      // The built-in mentor answers instantly, so a short pause lets the "typing" indicator read naturally.
      const [res] = await Promise.all([api.sendMentorMessage(project.id, question), isDemoMode && !reducedMotion() ? sleep(700) : null])
      setMessages(current => [...current.filter(m => m.id !== pending.id), { id: res.studentMessage.id, role: res.studentMessage.role, text: res.studentMessage.text, createdAt: res.studentMessage.createdAt }, { id: res.mentorReply.id, role: res.mentorReply.role, text: res.mentorReply.text, createdAt: res.mentorReply.createdAt }])
      if (!reducedMotion()) setTypingId(res.mentorReply.id)
      return true
    } catch (e) {
      setMessages(current => current.filter(m => m.id !== pending.id))
      setDraft(current => current || question)
      setError(errorMessage(e))
      return false
    } finally {
      setSending(false)
    }
  }
  const submit = (event: FormEvent) => { event.preventDefault(); void send(draft) }
  const submitCheckIn = (event: FormEvent) => {
    event.preventDefault()
    const text = `Weekly check-in (week ${checkInWeek})\nCompleted: ${completedWork.trim() || 'Nothing yet'}\nBlockers: ${blockers.trim() || 'None'}\nNext focus: ${nextFocus.trim() || 'Not decided yet'}`
    void send(text).then(sent => {
      if (!sent) return
      setCompletedWork('')
      setBlockers('')
      setNextFocus('')
      setCheckInOpen(false)
    })
  }
  const clearConversation = async () => {
    if (!project) return
    try { await api.clearMentorMessages(project.id); setMessages([]); setConfirmClear(false) }
    catch (e) { setError(errorMessage(e)) }
  }

  if (projects === null) return <p className="page-loading"><LoaderCircle className="spin" size={18} /> Opening your mentor workspace…</p>
  if (!project) return <section className="mentor-empty">
    <span className="mentor-empty-icon"><MessageCircle size={22} /></span>
    <h1>Start with a project idea</h1>
    <p>Your mentor uses your project plan to make its guidance relevant, so share an idea first.</p>
    {(error || loadError) && <p className="form-error" role="alert"><CircleAlert size={15} /> {error || loadError}</p>}
    <Link className="button button-primary" to="/create">Share an idea <ArrowRight size={16} /></Link>
  </section>

  const hasPlan = project.milestonesTotal > 0
  const prompts = suggestedPrompts(project)
  const firstMessage = messages[0]
  return <section className="mentor-workspace" aria-labelledby="mentor-title">
    <header className="mentor-page-head">
      <div><h1 id="mentor-title">Mentor</h1><p>Ask about anything you are stuck on. Paste an error, describe what is going wrong, or ask how to build a part.</p></div>
    </header>
    {error && <p className="form-error" role="alert"><CircleAlert size={15} /> {error}</p>}
    <div className="mentor-layout">
      <div className="mentor-chat-card">
        <div className="mentor-chat-head">
          <div className="mentor-avatar" aria-hidden="true">M</div>
          <div><strong>Project mentor</strong><span><i className="online-dot" /> {sending ? 'typing…' : 'Online'} · {project.title}</span></div>
          {isDemoMode && messages.length > 0 && (confirmClear
            ? <span className="mentor-clear-confirm">Delete this conversation? <button type="button" className="link-button danger" onClick={clearConversation}>Delete</button><button type="button" className="link-button" onClick={() => setConfirmClear(false)}>Keep</button></span>
            : <button type="button" className="mentor-clear" onClick={() => setConfirmClear(true)} title="Clear this project's conversation" aria-label="Clear this project's conversation"><Trash2 size={16} /></button>)}
        </div>

        <div className="mentor-messages" ref={messagesRef} aria-live="polite" aria-label={`Conversation about ${project.title}`}>
          {historyLoading && <p className="mentor-history-loading"><LoaderCircle size={15} className="spin" /> Loading conversation…</p>}
          {!historyLoading && messages.length === 0 && !sending && (
            <div className="mentor-welcome">
              <span className="mentor-avatar" aria-hidden="true">M</span>
              <strong>Hi! I'm your mentor for “{project.title}”.</strong>
              <p>Tell me what you're working on or where you're stuck. The more detail you give, such as the error text or what you expected to happen, the more specific I can be.</p>
            </div>
          )}
          {messages.length > 0 && <p className="mentor-history-note">Conversation for this project only · started {dayLabel(firstMessage.createdAt)}{dayLabel(firstMessage.createdAt) === 'Today' ? '' : ` at ${timeLabel(firstMessage.createdAt)}`}</p>}
          {messages.map((message, index) => {
            const newDay = index === 0 || dayKey(messages[index - 1].createdAt) !== dayKey(message.createdAt)
            const grouped = !newDay && messages[index - 1].role === message.role
            return (
              <Fragment key={message.id}>
                {newDay && <div className="mentor-day" role="separator"><span>{dayLabel(message.createdAt)}</span></div>}
                <article className={`mentor-message ${message.role}${grouped ? ' grouped' : ''}`}>
                  {message.role === 'mentor' && <span className="mentor-message-avatar" aria-hidden="true">M</span>}
                  <div className="mentor-message-bubble">
                    {message.role === 'mentor' && message.senderName && <span className="mentor-message-sender">{message.senderName} · Faculty</span>}
                    {message.role === 'mentor'
                      ? (typingId === message.id ? <TypedReply text={message.text} onDone={() => setTypingId(null)} onProgress={() => scrollToEnd(false)} /> : <Markdown text={message.text} />)
                      : <p>{message.text}</p>}
                    <time dateTime={message.createdAt} title={new Date(message.createdAt).toLocaleString()}>{timeLabel(message.createdAt)}</time>
                  </div>
                </article>
              </Fragment>
            )
          })}
          {sending && <article className="mentor-message mentor" aria-label="Mentor is typing">
            <span className="mentor-message-avatar" aria-hidden="true">M</span>
            <div className="mentor-message-bubble mentor-typing"><i /><i /><i /></div>
          </article>}
        </div>

        <div className="mentor-quick-prompts">{prompts.map(prompt => <button type="button" key={prompt} onClick={() => send(prompt)} disabled={sending}>{prompt}</button>)}</div>
        <form className="mentor-composer" onSubmit={submit}>
          <label className="visually-hidden" htmlFor="mentor-question">Message your mentor</label>
          <textarea id="mentor-question" ref={composerRef} rows={1} maxLength={MAX_MESSAGE} value={draft} onChange={event => setDraft(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void send(draft) } }} placeholder="Describe what you're stuck on, or paste an error…" />
          <button className="button button-primary" type="submit" disabled={!draft.trim() || sending} aria-label="Send message">{sending ? <LoaderCircle size={16} className="spin" /> : <Send size={16} />}</button>
        </form>
        <p className="mentor-demo-note"><ShieldCheck size={14} /> {isDemoMode
          ? 'Demo mode: replies come from built-in guidance and your saved plan, not a live AI. Enter sends, Shift + Enter adds a line.'
          : 'Messages are sent to the configured AI service with your project context; usage may incur provider charges.'}</p>
      </div>

      <aside className="mentor-side" aria-label="Project context">
        <section className="mentor-side-card">
          <label className="mentor-project-select"><span>PROJECT</span><select aria-label="Choose a project" value={projectId} onChange={event => setProjectId(event.target.value)}>{projects.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
          <p className="mentor-side-hint">Each project keeps its own conversation.</p>
          <dl className="mentor-side-facts">
            <div><dt>Type</dt><dd>{projectTypeLabel(project)}</dd></div>
            <div><dt>Timeline</dt><dd>{project.durationWeeks} weeks</dd></div>
            {project.feasibilityScore !== undefined && <div><dt>Feasibility</dt><dd>{project.feasibilityScore}/100</dd></div>}
            {hasPlan && <div><dt>Milestones</dt><dd>{project.milestonesDone} of {project.milestonesTotal} done</dd></div>}
            <div><dt>Messages</dt><dd>{messages.length}</dd></div>
          </dl>
          {hasPlan && <div className="mini-progress" role="progressbar" aria-label="Milestone progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={project.milestonePercent}><span style={{ width: `${project.milestonePercent}%` }} /></div>}
          {project.nextMilestone && <p className="mentor-side-next"><span>UP NEXT · WEEK {project.nextMilestone.week}</span>{project.nextMilestone.title}</p>}
          {!hasPlan && <p className="mentor-side-hint">Guidance gets more specific once this project’s analysis has finished.</p>}
          <div className="mentor-side-links">
            <Link to={`/projects/${project.id}`}>View blueprint <ArrowRight size={14} /></Link>
            <Link to={`/documentation?project=${project.id}`}><FileText size={14} /> Reports</Link>
          </div>
        </section>

        <section className="mentor-side-card mentor-checkin" aria-labelledby="mentor-checkin-title">
          <div className="mentor-checkin-heading"><CalendarCheck size={17} /><div><strong id="mentor-checkin-title">Weekly check-in</strong><span>Share progress and blockers, and agree a manageable next step.</span></div></div>
          {!checkInOpen
            ? <button type="button" className="button button-ghost" onClick={() => { setCheckInWeek(currentWeek); setCheckInOpen(true) }}>Start week {currentWeek} check-in</button>
            : <form className="mentor-checkin-form" onSubmit={submitCheckIn}>
              <label>Project week
                <select value={checkInWeek} onChange={event => setCheckInWeek(Number(event.target.value))}>
                  {Array.from({ length: project.durationWeeks }, (_, index) => index + 1).map(week => <option key={week} value={week}>Week {week}</option>)}
                </select>
              </label>
              <label>What did you complete?
                <textarea rows={2} maxLength={120} value={completedWork} onChange={event => setCompletedWork(event.target.value)} placeholder="A feature, task, or learning milestone…" />
              </label>
              <label>What is blocked or difficult?
                <textarea rows={2} maxLength={120} value={blockers} onChange={event => setBlockers(event.target.value)} placeholder="A blocker, or leave blank if there isn't one." />
              </label>
              <label>What will you focus on next?
                <textarea rows={2} maxLength={120} value={nextFocus} onChange={event => setNextFocus(event.target.value)} placeholder="Your next small, achievable outcome…" />
              </label>
              <div className="mentor-checkin-actions">
                <button type="button" className="button button-ghost" onClick={() => setCheckInOpen(false)}>Cancel</button>
                <button type="submit" className="button button-primary" disabled={sending || (!completedWork.trim() && !blockers.trim() && !nextFocus.trim())}>{sending ? <><LoaderCircle size={15} className="spin" /> Sending…</> : <><Send size={14} /> Share</>}</button>
              </div>
            </form>}
        </section>
      </aside>
    </div>
  </section>
}

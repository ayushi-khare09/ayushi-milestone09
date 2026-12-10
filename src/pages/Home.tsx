import { Suspense, lazy, useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ArrowRight, BookOpen, BrainCircuit, Check, ChevronDown, CircleAlert, CircleCheck, Clock3, FileText, FolderKanban, Gauge, Layers3, LifeBuoy, Lightbulb, MessageCircle, LoaderCircle, Package, ShieldAlert, Sparkles, Sprout, Target, UsersRound, type LucideIcon } from 'lucide-react'
import { useAuth } from '../auth/AuthContext'
import { SkillMix, errorMessage } from '../components/ui'
import { useProjectSummaries, type ProjectSummary } from '../hooks/useProjectSummaries'
import { getTicks, saveTicks, statusFromTicks, weekDeadline, type WeekTicks } from '../lib/weekTasks'
import { api } from '../services/api'
import { PROFICIENCY_LABELS, SKILL_CATALOG, projectTypeLabel } from '../lib/skills'
import { skillFit, type SkillFitStatus } from '../agents/engine'
import { IdeaEstimator } from '../components/IdeaEstimator'
// The charts library is large, so it loads only when the signed-in dashboard shows the analytics.
const ProjectAnalytics = lazy(() => import('../components/ProjectAnalytics').then(module => ({ default: module.ProjectAnalytics })))
import { AGENTS } from '../agents/registry'
 
import type { MilestoneStatus, Proficiency, ProjectIdea, RunStatus, StudentProfile } from '../types/models'

const RUN_LABELS: Record<RunStatus, string> = { queued: 'Queued', running: 'In progress', completed: 'Completed', failed: 'Failed', cancelled: 'Cancelled' }

const IDEA_TIPS: { key: string; icon: LucideIcon; title: string; text: string }[] = [
  { key: 'problem', icon: Target, title: 'Solve a real problem', text: 'Pick something you or your classmates actually face — it makes testing with real users easy.' },
  { key: 'users', icon: UsersRound, title: 'Name your users', text: 'Say who it is for: students, faculty, a local shop… Specific users lead to specific features.' },
  { key: 'core', icon: Sprout, title: 'Start small', text: 'Describe the one core feature first. Extras can come after the first version works.' },
  { key: 'needs', icon: Package, title: 'Check what you need', text: 'Datasets, hardware or APIs can take time to get — mention them in your idea.' },
]

const EXAMPLE_IDEA: { text: string; tip?: string }[] = [
  { text: 'Students at our college', tip: 'users' },
  { text: ' ' },
  { text: 'waste time walking around to find an empty classroom to study in.', tip: 'problem' },
  { text: ' This web app ' },
  { text: 'shows which rooms are free right now', tip: 'core' },
  { text: ', ' },
  { text: "using the timetable data from the admin office.", tip: 'needs' },
]

/** Signed out: a short welcome. Signed in: the student's dashboard. */
export default function Home({ profile }: { profile: StudentProfile | null }) {
  const { user } = useAuth()
  return user ? <Dashboard name={user.name} profile={profile} /> : <Welcome />
}

const STEPS: { icon: LucideIcon; title: string; text: string }[] = [
  { icon: Gauge, title: 'Set up your profile', text: 'Add your skills, take a short quiz and say how many hours a week you have. About five minutes.' },
  { icon: Lightbulb, title: 'Describe your idea', text: 'Two or three sentences are enough. Type it or speak it, in English or your own language.' },
  { icon: Layers3, title: 'Get your blueprint', text: 'A feasibility score, a scoped first version, a tech stack, a week-by-week timeline and the risks to watch.' },
  { icon: MessageCircle, title: 'Build with a mentor', text: 'Track milestones, ask questions, do weekly check-ins and generate your reports as you go.' },
]

const FAQS: { question: string; answer: string }[] = [
  { question: 'What do I need to get started?', answer: 'An account and a rough idea. Setting up your profile and the short skill quiz takes about five minutes, and your idea can be as short as two or three sentences.' },
  { question: 'Does Stratum write my project for me?', answer: 'No. It helps you plan and gives guidance while you build. The reports it generates are a starting point for you to check and rewrite in your own words.' },
  { question: 'Can I change the plan after it is made?', answer: 'Yes. Mark your progress on each milestone and the remaining plan adjusts. You can also run the analysis again after updating your profile.' },
  { question: 'What can I export?', answer: 'A project synopsis, methodology, progress report and final report, each as PDF, Word or Markdown.' },
]

const TOUR: { key: string; icon: LucideIcon; tab: string; title: string; points: string[]; alt: string }[] = [
  { key: 'blueprint', icon: BrainCircuit, tab: 'Blueprint', title: 'Know whether it is doable before you start', points: ['A feasibility score built from your skills, time and resources', 'What goes into the first version and what waits', 'A tech stack with the reason for each choice'], alt: 'The blueprint page showing a feasibility score, timeline, progress, top risk and the next milestone.' },
  { key: 'milestones', icon: Clock3, tab: 'Milestones', title: 'A week-by-week plan you can track', points: ['Tasks, deliverables and a "done when" check for every week', 'Mark progress and see how far along you are', 'The remaining plan adjusts when you fall behind'], alt: 'The milestones tab showing two completed weeks and the next week open with its tasks and deliverables.' },
  { key: 'mentor', icon: MessageCircle, tab: 'Mentor', title: 'A mentor that already knows your project', points: ['Answers based on your own blueprint, not generic advice', 'Weekly check-ins for progress and blockers', 'Always points you at the next concrete step'], alt: 'A mentor conversation answering what to build first and what to test for the project.' },
  { key: 'reports', icon: FileText, tab: 'Reports', title: 'Reports when your college asks for them', points: ['Synopsis, methodology, progress and final report', 'Export to PDF, Word or Markdown', 'A solid draft for you to check and rewrite in your own words'], alt: 'A generated final project report with headings, shown with export buttons for PDF, Word and Markdown.' },
]

const FACTS: [string, string][] = [
  [String(AGENTS.length), 'specialist agents review every idea'],
  [String(SKILL_CATALOG.length), 'skills covered by the skill quiz'],
  ['4', 'report types, ready to export'],
  ['5 min', 'to set up your profile'],
]

/** The page's current theme, so the right screenshot is loaded (and only that one). */
function usePageTheme() {
  const read = () => document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'
  const [theme, setTheme] = useState<'light' | 'dark'>(read)
  useEffect(() => {
    const observer = new MutationObserver(() => setTheme(read()))
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => observer.disconnect()
  }, [])
  return theme
}

function Welcome() {
  const theme = usePageTheme()
  const [tourKey, setTourKey] = useState(TOUR[0].key)
  const tour = TOUR.find(item => item.key === tourKey) ?? TOUR[0]

  return (
    <div className="landing">
      <section className="landing-hero">
        <div className="landing-wrap">
          <div className="landing-copy">
            <span className="landing-eyebrow"><Sparkles size={15} /> AI project mentor for students</span>
            <h1>Turn your project idea into a plan you can <em>finish</em>.</h1>
            <p className="landing-lead">Stratum checks your idea against your skills and time, scopes a first version, plans it week by week, and mentors you until the final report.</p>
            <div className="landing-cta">
              <Link className="button button-primary button-large" to="/register">Get started <ArrowRight size={17} /></Link>
              <a className="button button-ghost button-large" href="#try-it">Try it with your idea</a>
            </div>
            <ul className="landing-points">
              <li><Check size={15} /> Set up in about five minutes</li>
              <li><Check size={15} /> Plans around your own skills</li>
              <li><Check size={15} /> Export to PDF or Word</li>
            </ul>
          </div>
          <figure className="hero-shot-frame">
            <div className="hero-preview-bar" aria-hidden="true"><i /><i /><i /></div>
            <img src={`/landing/dashboard-${theme}.webp`} width={1920} height={1185} alt="The Stratum dashboard for an example student: project count, milestones completed, the next milestone with its tasks, a roadmap bar, and project health scores." />
          </figure>
        </div>
      </section>

      <section className="landing-facts landing-wrap" aria-label="Stratum at a glance">
        <ul>{FACTS.map(([value, label]) => <li key={label}><strong>{value}</strong><span>{label}</span></li>)}</ul>
      </section>

      <section className="landing-section landing-wrap" id="try-it" aria-labelledby="landing-try-title">
        <div className="landing-section-head centered">
          <span className="landing-kicker">Try it now</span>
          <h2 id="landing-try-title">See what a plan looks like for your idea</h2>
          <p>No account needed. Describe a project and get an instant estimate.</p>
        </div>
        <IdeaEstimator />
      </section>

      <section className="landing-section landing-wrap" id="how-it-works" aria-labelledby="landing-steps-title">
        <div className="landing-section-head centered">
          <span className="landing-kicker">How it works</span>
          <h2 id="landing-steps-title">From a rough idea to a finished report in four steps</h2>
        </div>
        <ol className="landing-steps">
          {STEPS.map((step, index) => (
            <li key={step.title}>
              <span className="landing-step-top"><span className="landing-step-num">{index + 1}</span><step.icon size={20} /></span>
              <h3>{step.title}</h3>
              <p>{step.text}</p>
            </li>
          ))}
        </ol>
        <p className="landing-steps-note"><Sparkles size={15} /> Behind step 3, four specialist agents review your idea in turn: {AGENTS.map(agent => agent.name.toLowerCase()).join(', ').replace(/, ([^,]*)$/, ' and $1')}. Each result is checked before the next begins.</p>
      </section>

      <section className="landing-section landing-wrap" id="features" aria-labelledby="landing-tour-title">
        <div className="landing-section-head centered">
          <span className="landing-kicker">Features</span>
          <h2 id="landing-tour-title">Everything a project needs, in one workspace</h2>
          <p>These are real screens from an example project.</p>
        </div>
        <div className="tour">
          <div className="tour-tabs" role="tablist" aria-label="Product features">
            {TOUR.map(item => (
              <button key={item.key} type="button" role="tab" id={`tour-tab-${item.key}`} aria-selected={item.key === tour.key} aria-controls="tour-panel" className={item.key === tour.key ? 'on' : undefined} onClick={() => setTourKey(item.key)}>
                <item.icon size={17} /> {item.tab}
              </button>
            ))}
          </div>
          <div className="tour-panel" role="tabpanel" id="tour-panel" aria-labelledby={`tour-tab-${tour.key}`}>
            <div className="tour-copy">
              <h3>{tour.title}</h3>
              <ul className="check-points good">{tour.points.map(point => <li key={point}>{point}</li>)}</ul>
              <Link className="link-button" to="/register">Get started <ArrowRight size={15} /></Link>
            </div>
            <figure className="tour-shot">
              <img key={`${tour.key}-${theme}`} src={`/landing/${tour.key}-${theme}.webp`} width={1484} height={1280} loading="lazy" alt={tour.alt} />
            </figure>
          </div>
        </div>
      </section>

      <section className="landing-section landing-wrap" id="faq" aria-labelledby="landing-faq-title">
        <div className="landing-section-head centered">
          <span className="landing-kicker">Questions</span>
          <h2 id="landing-faq-title">Good to know before you start</h2>
        </div>
        <div className="landing-faq">
          {FAQS.map(item => (
            <details key={item.question}>
              <summary>{item.question}<ChevronDown size={18} className="chevron" /></summary>
              <p>{item.answer}</p>
            </details>
          ))}
        </div>
      </section>
    </div>
  )
}

const STATUS_TEXT: Record<MilestoneStatus, string> = { planned: 'Not started', 'in-progress': 'In progress', 'half-done': 'Half done', done: 'Completed' }
/** Meter colour follows severity: on track, needs attention, at risk. */
const meterTone = (score: number) => score >= 70 ? 'ok' : score >= 45 ? 'warn' : 'risk'

function Dashboard({ name, profile }: { name: string; profile: StudentProfile | null }) {
  const { projects, reload } = useProjectSummaries()
  const [focusId, setFocusId] = useState('')
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null)

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), 3500)
    return () => window.clearTimeout(timer)
  }, [notice])

  const loading = projects === null
  const hasProjects = Boolean(projects?.length)
  const recent = projects?.slice(0, 5) ?? []
  const plansReady = projects?.filter(p => p.runStatus === 'completed').length ?? 0
  const milestonesDone = projects?.reduce((sum, p) => sum + p.milestonesDone, 0) ?? 0
  const milestonesTotal = projects?.reduce((sum, p) => sum + p.milestonesTotal, 0) ?? 0
  const planned = projects?.filter(p => p.milestonesTotal > 0) ?? []
  // The project in focus: the one picked, otherwise the most recent with a plan, otherwise the most recent.
  const focus = projects?.find(p => p.id === focusId) ?? planned[0] ?? projects?.[0]
  const results = focus?.run?.results
  const next = focus?.nextMilestone
  const date = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

  const factors = results && [
    { label: 'Technical viability', value: results.feasibility.technicalFeasibility },
    { label: 'Skills match', value: results.feasibility.skillFeasibility },
    { label: 'Time fit', value: results.feasibility.timeFeasibility },
    { label: 'Resources', value: results.feasibility.resourceFeasibility },
  ]

  return (
    <>
      <header className="page-header">
        <div><h1>Dashboard</h1><p>Welcome back, {name.split(' ')[0]}.{profile && ` ${profile.course} · ${profile.year} · ${profile.weeklyHours} h/week`}</p></div>
      </header>

      {!profile && (
        <div className="callout">
          <div><strong>Complete your profile</strong><span>About 5 minutes: your details, skills and a short skill quiz.</span></div>
          <Link className="button button-primary" to="/onboarding">Continue setup <ArrowRight size={16} /></Link>
        </div>
      )}

      {profile && (
        <ul className="kpi-row" aria-label="Workspace overview">
          <li>
            <span className="kpi-label">Projects <FolderKanban size={16} /></span>
            <strong>{loading ? '–' : projects.length}</strong>
            <span className="kpi-help">{loading ? ' ' : `${plansReady} with a plan ready`}</span>
          </li>
          <li>
            <span className="kpi-label">Milestones completed <Check size={16} /></span>
            <strong>{loading ? '–' : <>{milestonesDone}<small> / {milestonesTotal}</small></>}</strong>
            <span className="kpi-help">{loading ? ' ' : milestonesTotal ? `${Math.round(milestonesDone / milestonesTotal * 100)}% across all projects` : 'No plan yet'}</span>
          </li>
          <li>
            <span className="kpi-label">Up next <Clock3 size={16} /></span>
            <strong>{loading ? '–' : next ? `Week ${next.week}` : '–'}</strong>
            <span className="kpi-help">{loading ? ' ' : next?.title ?? (focus?.milestonesTotal ? 'All milestones complete' : 'Nothing scheduled')}</span>
          </li>
        </ul>
      )}

      {profile && !loading && <div className="dashboard-analytics-wrap"><Suspense fallback={null}><ProjectAnalytics projects={projects ?? []} /></Suspense></div>}

      <div className="dash-grid">
        <div className="dash-col">
          {profile && !loading && !hasProjects && (
            <section className="panel dash-empty" aria-labelledby="dash-current">
              <span className="dash-empty-icon"><Lightbulb size={22} /></span>
              <h2 id="dash-current">Share your first project idea</h2>
              <p>Two or three sentences are enough. You get a feasibility check, a scoped plan, a week-by-week timeline and the risks to watch.</p>
              <Link className="button button-primary" to="/create">Share an idea <ArrowRight size={16} /></Link>
            </section>
          )}

          {profile && loading && <section className="panel" aria-label="Loading your current project"><ul className="row-list skeleton-list"><li /><li /><li /></ul></section>}

          {profile && focus && (
            <section className="panel current-card" aria-labelledby="dash-current">
              <div className="panel-head">
                <h2 id="dash-current">Current project</h2>
                {planned.length > 1 && <label className="focus-select"><span className="visually-hidden">Project shown on the dashboard</span><select value={focus.id} onChange={event => setFocusId(event.target.value)}>{planned.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}</select></label>}
              </div>

              <div className="current-project-title">
                <Link to={`/projects/${focus.id}`}>{focus.title}</Link>
                {focus.runStatus && <span className={`run-status ${focus.runStatus}`}>{focus.runStatus === 'completed' ? 'Plan ready' : RUN_LABELS[focus.runStatus]}</span>}
              </div>
              <p className="current-project-meta">{projectTypeLabel(focus)} · {focus.durationWeeks} weeks · Submitted {date(focus.createdAt)}</p>

              {focus.milestonesTotal > 0 ? <>
                <WeekPlanner key={focus.id} project={focus} onChanged={reload} onNotice={setNotice} />
              </> : (
                <p className="current-project-next">{focus.runStatus === 'failed' ? 'The analysis did not finish. Open the project to retry it.'
                  : focus.runStatus ? 'Your idea is being analysed. The blueprint appears as soon as the agents finish.'
                    : 'This idea has not been sent for analysis yet.'}</p>
              )}

              <div className="current-project-actions">
                <Link className="button button-ghost button-small" to={`/projects/${focus.id}`}>{focus.milestonesTotal ? 'Open blueprint' : 'Open project'} <ArrowRight size={15} /></Link>
              </div>
            </section>
          )}

          <section className="panel" aria-labelledby="dash-projects">
            <div className="panel-head"><h2 id="dash-projects">Recent projects</h2>{hasProjects && <Link className="link-button" to="/projects">View all <ArrowRight size={14} /></Link>}</div>
            {loading ? <ul className="row-list skeleton-list" aria-label="Loading projects"><li /><li /></ul>
              : recent.length === 0 ? <p className="panel-empty">No projects yet. Your ideas and their plans will appear here.</p>
                : <div className="table-scroll"><table className="data-table">
                  <thead><tr><th scope="col">Project</th><th scope="col">Status</th><th scope="col">Feasibility</th><th scope="col">Progress</th><th scope="col" className="col-date">Submitted</th></tr></thead>
                  <tbody>{recent.map(p => {
                    const percent = p.milestonesTotal ? p.milestonePercent : p.analysisProgress
                    return (
                      <tr key={p.id}>
                        <td><Link to={`/projects/${p.id}`}>{p.title}</Link><span>{projectTypeLabel(p)} · {p.durationWeeks} weeks</span></td>
                        <td>{p.runStatus ? <span className={`run-status ${p.runStatus}`}>{p.runStatus === 'completed' ? 'Plan ready' : RUN_LABELS[p.runStatus]}</span> : <span className="run-status cancelled">Not analysed</span>}</td>
                        <td className="col-num">{p.feasibilityScore !== undefined ? <>{p.feasibilityScore}<small> / 100</small></> : '–'}</td>
                        <td><span className="table-progress"><span className="mini-progress" role="progressbar" aria-label="Progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}><span style={{ width: `${percent}%` }} /></span><b>{p.milestonesTotal ? `${p.milestonesDone}/${p.milestonesTotal}` : `${percent}%`}</b></span></td>
                        <td className="col-date">{date(p.createdAt)}</td>
                      </tr>
                    )
                  })}</tbody>
                </table></div>}
          </section>

          {/* Idea-writing tips matter most before the first idea, so they start open only then. */}
          <details className="panel tips-panel" open={!loading && !hasProjects}>
            <summary><span><Lightbulb size={17} /> Tips for a strong project idea</span><ChevronDown size={17} className="chevron" /></summary>
            <p className="panel-sub">Two or three sentences that cover these four things are enough.</p>
            <ul className="tips">{IDEA_TIPS.map((t, i) => (
              <li key={t.key} className={`tip-${t.key}`}>
                <span className="tip-icon"><t.icon size={18} /></span>
                <div><strong><span className="tip-num">{i + 1}</span> {t.title}</strong><span>{t.text}</span></div>
              </li>
            ))}</ul>
            <details className="idea-example">
              <summary><ChevronDown size={16} className="chevron" /> See an example of a strong idea</summary>
              <blockquote>{EXAMPLE_IDEA.map((part, i) => part.tip ? <mark key={i} className={`tip-${part.tip}`}>{part.text}</mark> : <span key={i}>{part.text}</span>)}</blockquote>
              <ul className="example-legend">{IDEA_TIPS.map((t, i) => <li key={t.key} className={`tip-${t.key}`}><i /> {i + 1}. {t.title}</li>)}</ul>
            </details>
          </details>
        </div>

        {profile && (
          <div className="dash-col">
            {focus && results && factors && (
              <section className="panel" aria-labelledby="dash-health">
                <div className="panel-head"><h2 id="dash-health">Project health</h2></div>
                <div className="health-score">
                  <strong>{results.feasibility.score}<small> / 100</small></strong>
                  <span><i className={`dot dot-${meterTone(results.feasibility.score)}`} /> {results.feasibility.verdict}</span>
                </div>
                <ul className="meter-list" aria-label="Feasibility by factor">{factors.map(factor => (
                  <li key={factor.label} title={factor.value.summary}>
                    <span>{factor.label}</span>
                    <span className={`meter meter-${meterTone(factor.value.score)}`} role="meter" aria-label={factor.label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={factor.value.score}><span style={{ width: `${factor.value.score}%` }} /></span>
                    <b>{factor.value.score}%</b>
                  </li>
                ))}</ul>

                <h3 className="panel-subhead">Top risks</h3>
                <ul className="risk-mini">{results.risk.risks.slice(0, 3).map(item => (
                  <li key={item.title}>
                    <ShieldAlert size={16} className={`sev-${item.severity}`} />
                    <span>{item.title}</span>
                    <b className={`sev-label sev-${item.severity}`}>{item.severity}</b>
                  </li>
                ))}</ul>
              </section>
            )}

            <ProjectSkillsPanel profile={profile} project={focus} />
          </div>
        )}
      </div>
      {notice && <div className={notice.error ? 'toast toast-error' : 'toast'} role="status">{notice.error ? <CircleAlert size={16} /> : <Check size={16} />} {notice.text}</div>}
    </>
  )
}

const FIT_LABELS: Record<SkillFitStatus, string> = { ready: 'Ready', basic: 'Basic', missing: 'To learn' }
const FIT_ICONS: Record<SkillFitStatus, LucideIcon> = { ready: CircleCheck, basic: CircleAlert, missing: BookOpen }

/** What the current project needs from the student, skill by skill, with their full skill list folded below. */
function ProjectSkillsPanel({ profile, project }: { profile: StudentProfile; project?: ProjectIdea }) {
  const fit = project ? skillFit(project, profile) : null
  const percent = fit ? Math.round(fit.ready / fit.skills.length * 100) : 0
  return (
    <section className="panel" aria-labelledby="dash-skills">
      <div className="panel-head"><h2 id="dash-skills">{fit ? 'Skills for this project' : 'Your skills'}</h2><Link className="link-button" to={{ pathname: '/onboarding', search: '?edit=skills' }} state={{ from: '/' }}>Edit</Link></div>

      {fit && <>
        <p className="fit-summary">You have <strong>{fit.ready} of {fit.skills.length}</strong> skills this project needs.</p>
        <span className="meter meter-ok" role="meter" aria-label="Skills ready for this project" aria-valuemin={0} aria-valuemax={fit.skills.length} aria-valuenow={fit.ready}><span style={{ width: `${percent}%` }} /></span>
        <ul className="fit-list">{fit.skills.map(item => {
          const Icon = FIT_ICONS[item.status]
          return (
            <li key={item.skill}>
              <span className="fit-name">{item.skill}<small>{item.level ? PROFICIENCY_LABELS[item.level as Proficiency] : 'Not in your profile'}</small></span>
              <span className={`fit-chip fit-${item.status}`}><Icon size={13} /> {FIT_LABELS[item.status]}</span>
            </li>
          )
        })}</ul>
        {fit.learnFirst
          ? <p className="fit-next"><span>Learn first</span>{fit.learnFirst}</p>
          : <p className="fit-next all-ready"><CircleCheck size={15} /> You have every skill this project needs.</p>}
      </>}

      <details className="raise-score" open={!fit}>
        <summary>All your skills ({profile.skills.length}) <ChevronDown size={16} className="chevron" /></summary>
        <SkillMix levels={profile.skills.map(s => s.level)} />
        <ul className="skill-rows">{profile.skills.map(s => (
          <li key={s.skill}>
            <span>{s.skill}{s.quiz && !s.quiz.selfCheck && <Check size={13} aria-label="checked by quiz" className="verified" />}</span>
            <span className={`level-pill l${s.level}`}>{PROFICIENCY_LABELS[s.level]}</span>
          </li>
        ))}</ul>
      </details>
    </section>
  )
}

/** The roadmap as week steps, with a real checklist for the week in view. */
function WeekPlanner({ project, onChanged, onNotice }: { project: ProjectSummary; onChanged: () => void; onNotice: (notice: { text: string; error?: boolean }) => void }) {
  const { user } = useAuth()
  const navigate = useNavigate()
  const next = project.nextMilestone
  const [selected, setSelected] = useState(next?.week ?? project.milestones[project.milestones.length - 1]?.week ?? 1)
  const [ticks, setTicks] = useState<WeekTicks>(() => user ? getTicks(user.id, project.id) : {})
  const [saving, setSaving] = useState(false)
  const [stuckOpen, setStuckOpen] = useState(false)
  const [stuckText, setStuckText] = useState('')
  const [sending, setSending] = useState(false)

  // When a week is completed, move on to the new current week.
  useEffect(() => { if (next) setSelected(next.week) }, [next?.week])

  const results = project.run?.results
  const milestone = project.milestones.find(item => item.week === selected) ?? project.milestones[0]
  const plan = results?.plan.milestones.find(item => item.week === milestone?.week)
  if (!milestone || !plan || !user) return null

  const tasks = plan.tasks
  // A completed week counts every task as done, however it was completed.
  const ticked = milestone.status === 'done' ? tasks : tasks.filter(task => ticks[milestone.week]?.includes(task))
  const deadline = milestone.status === 'done' ? null : weekDeadline(project.createdAt, milestone.week, Date.now())
  const topRisk = results?.risk.risks[0]
  const tip = plan.riskMitigation ?? (topRisk && `${topRisk.title}: ${topRisk.mitigation}`)
  const isCurrent = next?.week === milestone.week

  /** Saves the ticks for this week, and the week's status when the ticks change it. */
  const apply = async (nowTicked: string[], status: MilestoneStatus) => {
    const updated = { ...ticks, [milestone.week]: nowTicked }
    setTicks(updated)
    saveTicks(user.id, project.id, updated)
    if (status === milestone.status) return
    setSaving(true)
    try {
      await api.setMilestoneProgress(project.id, milestone.week, status)
      onNotice({ text: status === 'done' ? `Week ${milestone.week} completed.` : `Week ${milestone.week} is now in progress.` })
      onChanged()
    } catch (e) {
      onNotice({ text: errorMessage(e), error: true })
    } finally {
      setSaving(false)
    }
  }
  const toggle = (task: string) => {
    const nowTicked = ticked.includes(task) ? ticked.filter(item => item !== task) : [...ticked, task]
    void apply(nowTicked, statusFromTicks(nowTicked.length, tasks.length, milestone.status))
  }

  const sendStuck = async () => {
    const text = stuckText.trim()
    if (!text || sending) return
    setSending(true)
    try {
      await api.sendMentorMessage(project.id, `I am stuck on week ${milestone.week} (${milestone.title}). ${text}`)
      navigate(`/mentor?project=${project.id}`)
    } catch (e) {
      onNotice({ text: errorMessage(e), error: true })
      setSending(false)
    }
  }

  return (
    <div className="roadmap">
      <div className="roadmap-head"><span>Roadmap</span><b>{next ? `Week ${next.week} of ${project.milestonesTotal} · ` : ''}{project.milestonePercent}% complete</b></div>
      <ol className="week-steps" aria-label="Weeks of the plan">
        {project.milestones.map(item => {
          const state = item.status === 'done' ? 'done' : item.status === 'planned' ? 'planned' : 'active'
          return (
            <li key={item.week} className={`step-${state}${next?.week === item.week ? ' step-current' : ''}`}>
              <button type="button" aria-pressed={item.week === milestone.week} aria-current={next?.week === item.week ? 'step' : undefined} title={`Week ${item.week}: ${item.title} — ${STATUS_TEXT[item.status]}`} onClick={() => { setSelected(item.week); setStuckOpen(false) }}>
                {state === 'done' ? <Check size={14} aria-hidden="true" /> : item.week}
                <span className="visually-hidden">{state === 'done' ? `Week ${item.week}` : ''}: {item.title}, {STATUS_TEXT[item.status]}</span>
              </button>
            </li>
          )
        })}
      </ol>

      <div className="this-week">
        <div className="this-week-head">
          <div><span>{isCurrent ? 'Up next · ' : ''}Week {milestone.week} · {plan.estimatedHours} h</span><strong>{milestone.title}</strong></div>
          <div className="week-chips">
            {deadline && <span className={`status-chip chip-${deadline.state === 'late' ? 'late' : 'planned'}`}><Clock3 size={12} aria-hidden="true" /> {deadline.label}</span>}
            <span className={`status-chip chip-${milestone.status === 'done' ? 'done' : milestone.status === 'planned' ? 'planned' : 'active'}`}>{STATUS_TEXT[milestone.status]}</span>
          </div>
        </div>

        {milestone.status === 'done' ? (
          <div className="week-done">
            <p className="week-done-line"><CircleCheck size={18} aria-hidden="true" /> <span><b>All {tasks.length} tasks done.</b> {next ? `Week ${next.week} is next.` : 'That was the last week of the plan.'}</span></p>
            {plan.deliverables.length > 0 && <div className="week-done-list"><span>You finished</span><ul>{plan.deliverables.map(item => <li key={item}><Check size={14} aria-hidden="true" /> {item}</li>)}</ul></div>}
            <div className="this-week-actions spread">
              <button type="button" className="button button-ghost button-small" onClick={() => void apply([], 'in-progress')} disabled={saving}>Reopen week</button>
              {next
                ? <button type="button" className="button button-primary button-small" onClick={() => setSelected(next.week)}>Go to week {next.week} <ArrowRight size={15} /></button>
                : <Link className="button button-primary button-small" to={`/documentation?project=${project.id}`}><FileText size={15} /> Create final report</Link>}
            </div>
          </div>
        ) : <>
          {tip && <p className="week-tip"><Lightbulb size={15} aria-hidden="true" /> <span><b>Mentor tip:</b> {tip}</span></p>}
  
          <ul className="task-checks" aria-label={`Tasks for week ${milestone.week}`}>
            {tasks.map(task => (
              <li key={task}>
                <label className={ticked.includes(task) ? 'task-check on' : 'task-check'}>
                  <input type="checkbox" checked={ticked.includes(task)} onChange={() => toggle(task)} disabled={saving} />
                  <span>{task}</span>
                </label>
              </li>
            ))}
          </ul>
  
          <div className="task-progress">
            <span className="meter meter-ok" role="meter" aria-label="Tasks done this week" aria-valuemin={0} aria-valuemax={tasks.length} aria-valuenow={ticked.length}><span style={{ width: `${tasks.length ? ticked.length / tasks.length * 100 : 0}%` }} /></span>
            <b>{ticked.length} of {tasks.length} tasks done</b>
          </div>
  
          {plan.testingCheckpoint && <p className="this-week-check"><CircleCheck size={15} /> <span><b>Done when:</b> {plan.testingCheckpoint}</span></p>}
  
          </>}

        {milestone.status !== 'done' && (stuckOpen ? (
          <form className="stuck-box" onSubmit={event => { event.preventDefault(); void sendStuck() }}>
            <label htmlFor="stuck-text">What is blocking you?</label>
            <textarea id="stuck-text" rows={3} maxLength={500} autoFocus value={stuckText} onChange={event => setStuckText(event.target.value)} placeholder="For example: I cannot connect my app to the database." />
            <div className="this-week-actions">
              <button type="button" className="button button-ghost button-small" onClick={() => setStuckOpen(false)} disabled={sending}>Cancel</button>
              <button type="submit" className="button button-primary button-small" disabled={!stuckText.trim() || sending}>{sending ? <><LoaderCircle size={15} className="spin" /> Sending…</> : <><MessageCircle size={15} /> Ask the mentor</>}</button>
            </div>
          </form>
        ) : (
          <div className="this-week-actions spread">
            <button type="button" className="button button-ghost button-small" onClick={() => setStuckOpen(true)}><LifeBuoy size={15} /> I am stuck</button>
            <button type="button" className="button button-primary button-small" onClick={() => void apply(tasks, 'done')} disabled={saving}>{saving ? <><LoaderCircle size={15} className="spin" /> Saving…</> : <><Check size={15} /> Mark complete</>}</button>
          </div>
        ))}
      </div>
    </div>
  )
}

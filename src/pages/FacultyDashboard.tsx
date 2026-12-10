import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import {
  Activity, AlertTriangle, ArrowRight, Bell, BellRing, CalendarDays, Check, ChevronLeft, ChevronRight, CircleAlert, LoaderCircle,
  CircleCheck, Clock3, FileCheck2, FolderKanban, Info, LayoutDashboard, MessageSquareText, Pencil,
  Printer, Search, Send, Sparkles, Users, X,
} from 'lucide-react'
import {
  Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Legend, Pie, PieChart, ResponsiveContainer,
  Tooltip, XAxis, YAxis,
} from 'recharts'
import { useAuth } from '../auth/AuthContext'
import { SpecializationChips } from '../components/SpecializationChips'
import { PageLoading, errorMessage } from '../components/ui'
import { DEFAULT_CAPACITY, specializationLabel } from '../lib/mentorAssignment'
import { BRANCH_SUGGESTIONS } from '../lib/skills'
import { projectHealth, HEALTH_LABEL, type HealthStatus, type ProjectHealth } from '../lib/health'
import { filterFacultyRows, filterOptions, hasFilters, type FacultyFilters, type StatusFilter } from '../lib/facultyFilters'
import { load, save } from '../lib/storage'
import { weekDeadline } from '../lib/weekTasks'
import { api, isDemoMode } from '../services/api'
import { getSession } from '../services/session'
import type {
  DoubtSession, FacultyInsight, FacultyMember, FacultyNotification, FacultyProjectView, FacultyReview, FacultyRequest,
  MentorMessage, ProjectDomain,
} from '../types/models'

type Row = FacultyProjectView & { health: ProjectHealth }
type TabId = 'overview' | 'students' | 'projects' | 'messages' | 'reviews' | 'sessions' | 'insights' | 'calendar' | 'reports'

const TAB_LABELS: Record<TabId, string> = {
  overview: 'Overview', students: 'Students', projects: 'Projects', messages: 'Messages',
  reviews: 'Review center', sessions: 'Doubt sessions', insights: 'AI insights',
  calendar: 'Calendar', reports: 'Reports',
}

const ORDER: Record<HealthStatus, number> = { 'at-risk': 0, 'needs-attention': 1, 'on-track': 2 }
const FILTERS: { id: StatusFilter; label: string }[] = [
  { id: 'all', label: 'All' }, { id: 'at-risk', label: 'At risk' },
  { id: 'needs-attention', label: 'Needs attention' }, { id: 'on-track', label: 'On track' },
]

export const domainLabel = (view: FacultyProjectView) => view.project.customDomain ||
  ({ ai_ml: 'AI / ML', web: 'Web', mobile: 'Mobile', iot: 'IoT', data: 'Data', other: 'Other' } as const)[view.project.domain]

export function HealthBadge({ health }: { health: ProjectHealth }) {
  return <span className={`health-badge health-${health.status}`} title={health.reasons.join(' · ') || 'Progress matches the plan'}>
    <i aria-hidden="true" />{HEALTH_LABEL[health.status]} <b>{health.score}</b>
  </span>
}

export function lastUpdateText(health: ProjectHealth) {
  const days = health.daysSinceActivity
  return days === null ? 'No updates yet' : days === 0 ? 'Today' : days === 1 ? 'Yesterday' : `${days} days ago`
}

const shortDate = (value: string) => new Date(value).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
const fullDate = (value: string) => new Date(value).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
type NotificationOverride = { read?: boolean; readAt?: string; dismissed?: boolean }
/** How often the dashboard asks the server for new projects and notifications while it is open. */
const REFRESH_MS = 30000
const sessionKey = (facultyId: string) => `faculty-sessions:${facultyId}`
const reviewKey = (facultyId: string) => `faculty-reviews:${facultyId}`
const notificationStateKey = (facultyId: string) => `faculty-notifications:${facultyId}`

export default function FacultyDashboard() {
  const { user } = useAuth()
  const [params, setParams] = useSearchParams()
  const tab = (Object.keys(TAB_LABELS).includes(params.get('tab') ?? '') ? params.get('tab') : 'overview') as TabId
  const [views, setViews] = useState<FacultyProjectView[] | null>(null)
  const [me, setMe] = useState<FacultyMember | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notificationOpen, setNotificationOpen] = useState(false)
  const [notificationHovered, setNotificationHovered] = useState(false)
  const [loginPopup, setLoginPopup] = useState(false)
  const [notificationOverrides, setNotificationOverrides] = useState<Record<string, NotificationOverride>>(() =>
    user ? load<Record<string, NotificationOverride>>(notificationStateKey(user.id), {}) : {})
  // New-project notifications are saved on the server, so they are waiting even if you were offline.
  const [serverNotifications, setServerNotifications] = useState<FacultyNotification[]>([])

  useEffect(() => {
    let cancelled = false
    const refresh = (first: boolean) => api.listFacultyProjects()
      .then(list => {
        if (cancelled) return
        // Keep the same list object when nothing changed, so an idle refresh does not redraw the page.
        setViews(current => current && JSON.stringify(current) === JSON.stringify(list) ? current : list)
        return api.listFacultyNotifications().then(items => {
          if (!cancelled) setServerNotifications(current => JSON.stringify(current) === JSON.stringify(items) ? current : items)
        })
      })
      .catch(e => { if (!cancelled && first) { setViews(current => current ?? []); setError(errorMessage(e)) } })
    api.getFacultyMe().then(profile => { if (!cancelled) setMe(profile) }).catch(() => undefined).then(() => refresh(true))
    // Projects a student creates while this page is open show up without signing in again.
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void refresh(false) }, REFRESH_MS)
    return () => { cancelled = true; window.clearInterval(timer) }
  }, [])

  const allRows = useMemo<Row[]>(() => (views ?? [])
    .map(view => ({ ...view, health: projectHealth({ project: view.project, run: view.run, progress: view.progress, lastMessageAt: view.lastMessageAt }) }))
    .sort((a, b) => ORDER[a.health.status] - ORDER[b.health.status] || a.health.score - b.health.score), [views])

  const mine = allRows.filter(row => row.mentor?.id === user?.id)
  // Your own students, plus projects that have no mentor yet (any faculty member may take those).
  // With neither, every project is shown.
  const visible = [...mine, ...allRows.filter(row => !row.mentor)]
  const rows = visible.length ? visible : allRows

  const notifications = useMemo<FacultyRequest[]>(() => {
    const created: FacultyRequest[] = serverNotifications.map(item => ({
      id: item.id, projectId: item.projectId, studentId: item.studentId,
      studentName: item.studentName, projectTitle: item.projectTitle,
      category: 'new-project', message: `${item.studentName} created a new project: “${item.projectTitle}”.`,
      priority: 'medium', createdAt: item.createdAt, read: item.read,
      dismissed: Boolean(notificationOverrides[item.id]?.dismissed),
    }))
    const activity: FacultyRequest[] = allRows
      .filter(row => row.mentor?.id === user?.id)
      .filter(row => row.lastMessageAt || row.lastCheckInAt)
      .map(row => {
        const at = row.lastCheckInAt || row.lastMessageAt || row.project.createdAt
        const category: FacultyRequest['category'] = row.lastCheckInAt ? 'update' : 'message'
        const override = notificationOverrides[`n-${row.project.id}`] ?? {}
        return {
          id: `n-${row.project.id}`, projectId: row.project.id, studentId: row.student.id,
          studentName: row.student.name, projectTitle: row.project.title,
          category, message: category === 'update'
            ? `${row.student.name} submitted a recent progress check-in.`
            : `${row.student.name} sent a project message and may need a reply.`,
          priority: (row.health.status === 'at-risk' ? 'high' : row.health.status === 'needs-attention' ? 'medium' : 'low') as FacultyRequest['priority'],
          // Activity newer than the moment it was marked read counts as unread again.
          createdAt: at, read: Boolean(override.read) && (!override.readAt || override.readAt >= at), dismissed: Boolean(override.dismissed),
        }
      })
    return [...created, ...activity]
      .filter(item => !item.dismissed)
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
  }, [allRows, notificationOverrides, serverNotifications, user?.id])

  const unread = notifications.filter(item => !item.read)
  // One key per sign-in: the popup greets every new session, but does not reopen on each page visit.
  const popupKey = `faculty-popup:${user?.id}:${getSession()?.token.slice(-16) ?? ''}`
  const unreadIds = unread.map(item => item.id).join(',')
  useEffect(() => {
    if (loginPopup || !unreadIds) return
    let shown: string[] = []
    try { shown = JSON.parse(sessionStorage.getItem(popupKey) ?? '[]') as string[] } catch { shown = [] }
    // Opens after sign-in, and again when a notification arrives that has not been shown yet.
    if (unreadIds.split(',').some(id => !shown.includes(id))) setLoginPopup(true)
  }, [unreadIds, loginPopup, popupKey])

  useEffect(() => {
    if (!notificationOpen || notificationHovered) return
    const timer = window.setTimeout(() => setNotificationOpen(false), 5000)
    return () => window.clearTimeout(timer)
  }, [notificationOpen, notificationHovered])

  const setTab = (next: TabId) => setParams({ tab: next }, { replace: false })
  const saveNotificationOverride = (id: string, patch: { read?: boolean; dismissed?: boolean }) => {
    if (!user) return
    const saved = serverNotifications.find(item => item.id === id)
    if (saved) {
      // Read state of a new-project notification lives on the server, so it holds on every device.
      if (!saved.read) {
        setServerNotifications(current => current.map(item => item.id === id ? { ...item, read: true } : item))
        api.markFacultyNotificationRead(id).catch(e => setError(errorMessage(e)))
      }
      if (!patch.dismissed) return
    }
    setNotificationOverrides(current => {
      const next = { ...current, [id]: { ...current[id], ...patch, ...(patch.read ? { readAt: new Date().toISOString() } : {}) } }
      save(notificationStateKey(user.id), next)
      return next
    })
  }
  const closeLoginPopup = () => {
    try { sessionStorage.setItem(popupKey, JSON.stringify(notifications.map(item => item.id))) } catch { /* the popup may simply show again */ }
    setLoginPopup(false)
  }
  const markAllRead = () => {
    if (!user) return
    if (serverNotifications.some(item => !item.read)) {
      setServerNotifications(current => current.map(item => ({ ...item, read: true })))
      api.markAllFacultyNotificationsRead().catch(e => setError(errorMessage(e)))
    }
    const readAt = new Date().toISOString()
    setNotificationOverrides(current => {
      const next = { ...current }
      for (const item of notifications) if (!serverNotifications.some(saved => saved.id === item.id)) next[item.id] = { ...next[item.id], read: true, readAt }
      save(notificationStateKey(user.id), next)
      return next
    })
    closeLoginPopup()
  }

  if (views === null) return <PageLoading message="Loading faculty workspace…" />

  const profileSaved = (profile: FacultyMember) => {
    setMe(profile)
    api.listFacultyProjects().then(setViews).catch(e => setError(errorMessage(e)))
  }

  return (
    <div className="faculty-enterprise">
      <header className="faculty-welcome">
        <div>
          <p className="faculty-eyebrow">ACADEMIC SUPERVISION</p>
          <h1>Good {new Date().getHours() < 12 ? 'morning' : new Date().getHours() < 18 ? 'afternoon' : 'evening'}, {user?.name?.split(' ')[0] ?? 'Faculty'}</h1>
          <p>{new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
            <span aria-hidden="true"> · </span>{mine.length} assigned {mine.length === 1 ? 'student project' : 'student projects'}
          </p>
        </div>
        <div className="faculty-welcome-actions">
          <button type="button" className="faculty-notification-button" aria-label="Notifications" aria-expanded={notificationOpen} onClick={() => { setNotificationHovered(false); setNotificationOpen(value => !value) }}>
            <Bell size={18} />{unread.length > 0 && <b>{unread.length}</b>}
          </button>
          {notificationOpen && <div onMouseEnter={() => setNotificationHovered(true)} onMouseLeave={() => setNotificationHovered(false)}><NotificationDropdown notifications={notifications} onRead={saveNotificationOverride} onReadAll={markAllRead} onDismiss={saveNotificationOverride} /></div>}
          <button type="button" className="button button-primary" onClick={() => setTab('students')}><Users size={15} /> View students</button>
          <button type="button" className="button button-ghost" onClick={() => setTab('insights')}><Sparkles size={15} /> AI insights</button>
        </div>
      </header>

      {error && <p className="form-error" role="alert">{error}</p>}
      {isDemoMode && <p className="auth-note faculty-note"><Info size={14} /> Demo mode: data is stored securely in this browser for the signed-in demo accounts.</p>}
      {me && <MentorProfileBar me={me} count={mine.length} onSaved={profileSaved} />}

      <nav className="faculty-tab-bar" aria-label="Faculty workspace sections">
        {(Object.keys(TAB_LABELS) as TabId[]).map(id => (
          <button key={id} type="button" className={tab === id ? 'active' : ''} aria-current={tab === id ? 'page' : undefined} onClick={() => setTab(id)}>
            {id === 'overview' ? <LayoutDashboard size={16} /> : id === 'students' ? <Users size={16} /> :
              id === 'projects' ? <FolderKanban size={16} /> : id === 'messages' ? <MessageSquareText size={16} /> :
              id === 'reviews' ? <FileCheck2 size={16} /> : id === 'sessions' ? <CalendarDays size={16} /> :
              id === 'insights' ? <Sparkles size={16} /> : id === 'calendar' ? <CalendarDays size={16} /> : <Printer size={16} />}
            <span>{TAB_LABELS[id]}</span>
          </button>
        ))}
      </nav>

      {tab === 'overview' && <Overview rows={rows} allRows={allRows} onTab={setTab} />}
      {tab === 'students' && <StudentManagement rows={rows} />}
      {tab === 'projects' && <ProjectMonitoring rows={rows} />}
      {tab === 'messages' && <FacultyMessaging rows={rows} />}
      {tab === 'reviews' && <ReviewCenter rows={rows} facultyId={user?.id ?? ''} />}
      {tab === 'sessions' && <DoubtSessions rows={rows} facultyId={user?.id ?? ''} />}
      {tab === 'insights' && <AIInsights rows={rows} />}
      {tab === 'calendar' && <AcademicCalendar rows={rows} facultyId={user?.id ?? ''} />}
      {tab === 'reports' && <FacultyReports rows={rows} />}

      {loginPopup && unread.length > 0 && (
        <div className="faculty-popup-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) closeLoginPopup() }}>
          <section className="faculty-notification-popup" role="dialog" aria-modal="true" aria-labelledby="faculty-popup-title">
            <div className="faculty-popup-icon"><BellRing size={21} /></div>
            <button type="button" className="faculty-popup-close" aria-label="Close notifications" onClick={closeLoginPopup}><X size={18} /></button>
            <p className="faculty-eyebrow">{unread.every(item => item.category === 'new-project') ? 'NEW STUDENT PROJECT' : 'STUDENT UPDATE'}</p>
            <h2 id="faculty-popup-title">{unread.length} unread {unread.length === 1 ? 'notification' : 'notifications'}</h2>
            <div className="faculty-popup-list">
              {unread.slice(0, 4).map(item => (
                <article key={item.id}>
                  <div><strong>{item.studentName}</strong><span className={`priority priority-${item.priority}`}>{item.category === 'new-project' ? 'New project' : item.priority}</span></div>
                  <p>{item.message}</p>
                  <small>{item.projectTitle} · {item.category === 'new-project' ? `Created ${fullDate(item.createdAt)}` : shortDate(item.createdAt)}</small>
                  <div className="faculty-popup-actions">
                    <Link className="button button-primary button-small" to={`/faculty/projects/${item.projectId}`} onClick={() => { saveNotificationOverride(item.id, { read: true }); closeLoginPopup() }}>{item.category === 'new-project' ? 'Open project' : 'View details'}</Link>
                    {item.category !== 'new-project' && <button type="button" className="button button-ghost button-small" onClick={() => { saveNotificationOverride(item.id, { read: true }); closeLoginPopup(); setTab('messages') }}>Reply</button>}
                  </div>
                </article>
              ))}
            </div>
            {unread.length > 4 && <p className="faculty-popup-more">and {unread.length - 4} more in the bell menu.</p>}
            <button type="button" className="link-button faculty-popup-mark" onClick={markAllRead}>Mark all as read</button>
          </section>
        </div>
      )}
    </div>
  )
}

function NotificationDropdown({ notifications, onRead, onReadAll, onDismiss }: {
  notifications: FacultyRequest[]
  onRead: (id: string, patch: { read?: boolean }) => void
  onReadAll: () => void
  onDismiss: (id: string, patch: { dismissed?: boolean }) => void
}) {
  return <div className="faculty-notification-dropdown" role="region" aria-label="Notifications">
    <div className="faculty-notification-head"><strong>Notifications</strong><button type="button" className="link-button" onClick={onReadAll}>Mark all read</button></div>
    {notifications.length ? <div className="faculty-notification-list">{notifications.slice(0, 8).map(item => (
      <article key={item.id} className={item.read ? '' : 'unread'}>
        <span className={`notification-dot priority-${item.priority}`} />
        <div>
          <strong>{item.studentName}</strong>
          <p>{item.message}</p>
          <small>{item.category === 'new-project' ? `${item.projectTitle} · created ${fullDate(item.createdAt)}` : shortDate(item.createdAt)}</small>
        </div>
        <div className="notification-actions">
          <Link to={`/faculty/projects/${item.projectId}`} onClick={() => onRead(item.id, { read: true })} aria-label={`Open ${item.projectTitle}`}><ArrowRight size={14} /></Link>
          <button type="button" onClick={() => onDismiss(item.id, { dismissed: true })} aria-label="Dismiss notification"><X size={14} /></button>
        </div>
      </article>
    ))}</div> : <p className="panel-empty">You’re all caught up.</p>}
  </div>
}

function Overview({ rows, allRows, onTab }: { rows: Row[]; allRows: Row[]; onTab: (tab: TabId) => void }) {
  const students = new Set(rows.map(row => row.student.id)).size
  const completed = rows.filter(row => row.health.summary.milestonesDone === row.health.summary.milestonesTotal && row.health.summary.milestonesTotal > 0).length
  const inProgress = rows.filter(row => row.health.status !== 'at-risk' && !completed).length
  const attention = rows.filter(row => row.health.status !== 'on-track').length
  const pendingReviews = rows.filter(row => row.run?.status === 'completed' && row.summary === null).length

  const healthData = [
    { name: 'Completed', value: completed, fill: '#22c55e' },
    { name: 'In progress', value: inProgress, fill: '#6366f1' },
    { name: 'Delayed', value: rows.filter(row => row.health.status === 'at-risk').length, fill: '#ef4444' },
  ]
  const domainData = Object.values(rows.reduce<Record<string, { name: string; value: number }>>((acc, row) => {
    const name = domainLabel(row)
    acc[name] = acc[name] ? { name, value: acc[name].value + 1 } : { name, value: 1 }
    return acc
  }, {})).map((item, index) => ({ ...item, fill: ['#6366f1', '#22c55e', '#f59e0b', '#0ea5e9', '#ec4899', '#8b5cf6'][index % 6] }))

  const monthly = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'].map((month, index) => {
    const ratio = rows.length ? (index + 1) / 6 : 0
    return { month, submissions: Math.round(rows.length * ratio), milestones: Math.round(rows.reduce((sum, row) => sum + row.health.summary.milestonesDone, 0) * ratio / 6), reviews: Math.round(pendingReviews * ratio) }
  })

  const cards = [
    { label: 'Total students', value: students, icon: Users, tab: 'students' as TabId, help: 'with project work' },
    { label: 'Assigned projects', value: rows.length, icon: FolderKanban, tab: 'projects' as TabId, help: 'under supervision' },
    { label: 'Completed', value: completed, icon: CircleCheck, tab: 'projects' as TabId, help: 'all milestones done' },
    { label: 'In progress', value: inProgress, icon: Activity, tab: 'projects' as TabId, help: 'active project work' },
    { label: 'Needs attention', value: attention, icon: AlertTriangle, tab: 'insights' as TabId, help: 'require follow-up' },
    { label: 'Pending reviews', value: pendingReviews, icon: FileCheck2, tab: 'reviews' as TabId, help: 'awaiting faculty action' },
  ]

  return (
    <>
      <ul className="faculty-kpi-grid">
        {cards.map(card => <li key={card.label}><button type="button" onClick={() => onTab(card.tab)}><span><b>{card.label}</b><card.icon size={17} /></span><strong>{card.value}</strong><small>{card.help}</small></button></li>)}
      </ul>
      <div className="faculty-chart-grid">
        <section className="panel faculty-chart-panel">
          <div className="panel-head"><div><p className="faculty-eyebrow">PROJECT STATUS</p><h2>Completion overview</h2></div></div>
          {rows.length ? <div className="faculty-chart" aria-label="Project completion chart"><ResponsiveContainer width="100%" height={260}>
            <PieChart><Pie data={healthData} dataKey="value" nameKey="name" innerRadius={58} outerRadius={92} paddingAngle={3}>
              {healthData.map(item => <Cell key={item.name} fill={item.fill} />)}
            </Pie><Tooltip /><Legend /></PieChart>
          </ResponsiveContainer></div> : <p className="panel-empty">No assigned project data is available yet.</p>}
        </section>
        <section className="panel faculty-chart-panel">
          <div className="panel-head"><div><p className="faculty-eyebrow">ACADEMIC MIX</p><h2>Domain distribution</h2></div></div>
          {domainData.length ? <div className="faculty-chart" aria-label="Project domain chart"><ResponsiveContainer width="100%" height={260}>
            <BarChart data={domainData} layout="vertical" margin={{ left: 12, right: 20 }}><CartesianGrid strokeDasharray="3 3" horizontal={false} /><XAxis type="number" allowDecimals={false} /><YAxis type="category" dataKey="name" width={72} /><Tooltip /><Bar dataKey="value" radius={[0, 5, 5, 0]}>{domainData.map(item => <Cell key={item.name} fill={item.fill} />)}</Bar></BarChart>
          </ResponsiveContainer></div> : <p className="panel-empty">No project domains are available yet.</p>}
        </section>
        <section className="panel faculty-chart-panel faculty-chart-wide">
          <div className="panel-head"><div><p className="faculty-eyebrow">MONTHLY ACTIVITY</p><h2>Submissions, milestones and reviews</h2></div></div>
          <div className="faculty-chart" aria-label="Monthly project activity chart"><ResponsiveContainer width="100%" height={280}>
            <AreaChart data={monthly} margin={{ left: -12, right: 12 }}><CartesianGrid strokeDasharray="3 3" /><XAxis dataKey="month" /><YAxis allowDecimals={false} /><Tooltip /><Legend /><Area type="monotone" dataKey="submissions" stroke="#6366f1" fill="#6366f1" fillOpacity={0.12} /><Area type="monotone" dataKey="milestones" stroke="#22c55e" fill="#22c55e" fillOpacity={0.10} /><Area type="monotone" dataKey="reviews" stroke="#f59e0b" fill="#f59e0b" fillOpacity={0.10} /></AreaChart>
          </ResponsiveContainer></div>
        </section>
      </div>
      {allRows.length > 0 && <RecentPriorityRows rows={allRows.filter(row => row.health.status !== 'on-track').slice(0, 6)} />}
    </>
  )
}

function RecentPriorityRows({ rows }: { rows: Row[] }) {
  return <section className="panel">
    <div className="panel-head"><div><p className="faculty-eyebrow">FOLLOW-UP QUEUE</p><h2>Students needing attention</h2></div><Link className="link-button" to="/faculty?tab=insights">Open insights <ArrowRight size={14} /></Link></div>
    {rows.length ? <div className="faculty-priority-list">{rows.map(row => (
      <Link key={row.project.id} to={`/faculty/projects/${row.project.id}`}><div><strong>{row.student.name}</strong><span>{row.project.title}</span></div><span className="faculty-progress-inline"><i><b style={{ width: `${row.health.summary.milestonePercent}%` }} /></i>{row.health.summary.milestonePercent}%</span><HealthBadge health={row.health} /></Link>
    ))}</div> : <p className="panel-empty">No students need immediate attention.</p>}
  </section>
}

function StudentManagement({ rows }: { rows: Row[] }) {
  const [params, setParams] = useSearchParams()
  const filters: FacultyFilters = {
    query: params.get('q') ?? '', course: params.get('course') ?? '', year: params.get('year') ?? '',
    status: FILTERS.some(item => item.id === params.get('status')) ? (params.get('status') as StatusFilter) : 'all',
  }
  const [domain, setDomain] = useState('')
  const [sort, setSort] = useState<'name' | 'progress' | 'activity'>('activity')
  const [page, setPage] = useState(1)
  const setFilter = (key: string, value: string) => setParams(current => {
    const next = new URLSearchParams(current)
    value ? next.set(key, value) : next.delete(key)
    return next
  }, { replace: true })
  const options = filterOptions(rows)
  let shown = filterFacultyRows(rows, filters).filter(row => !domain || domainLabel(row) === domain)
  shown = [...shown].sort((a, b) => sort === 'name' ? a.student.name.localeCompare(b.student.name)
    : sort === 'progress' ? b.health.summary.milestonePercent - a.health.summary.milestonePercent
      : (a.health.daysSinceActivity ?? 999) - (b.health.daysSinceActivity ?? 999))
  const pageSize = 8
  const pageCount = Math.max(1, Math.ceil(shown.length / pageSize))
  const safePage = Math.min(page, pageCount)
  const paged = shown.slice((safePage - 1) * pageSize, safePage * pageSize)

  return <section className="panel">
    <div className="panel-head"><div><p className="faculty-eyebrow">STUDENT DIRECTORY</p><h2>Student management</h2></div><span className="faculty-count">{shown.length} of {rows.length} projects</span></div>
    <div className="faculty-toolbar" role="search">
      <label className="faculty-search"><Search size={16} /><span className="visually-hidden">Search students</span><input type="search" value={filters.query} onChange={event => setFilter('q', event.target.value)} placeholder="Search student, roll number or project" /></label>
      <label><span className="visually-hidden">Status</span><select value={filters.status} onChange={event => setFilter('status', event.target.value === 'all' ? '' : event.target.value)}>{FILTERS.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
      <label><span className="visually-hidden">Domain</span><select value={domain} onChange={event => setDomain(event.target.value)}><option value="">All domains</option>{[...new Set(rows.map(domainLabel))].sort().map(name => <option key={name} value={name}>{name}</option>)}</select></label>
      <label><span className="visually-hidden">Course</span><select value={filters.course} onChange={event => setFilter('course', event.target.value)}><option value="">All courses</option>{options.courses.map(name => <option key={name} value={name}>{name}</option>)}</select></label>
      <label><span className="visually-hidden">Sort</span><select value={sort} onChange={event => setSort(event.target.value as typeof sort)}><option value="activity">Sort: recent activity</option><option value="progress">Sort: progress</option><option value="name">Sort: name</option></select></label>
      {(hasFilters(filters) || domain) && <button type="button" className="link-button" onClick={() => { setParams({ tab: 'students' }, { replace: true }); setDomain('') }}><X size={14} /> Clear</button>}
    </div>
    {paged.length ? <div className="table-scroll"><table className="data-table faculty-table">
      <thead><tr><th>Student</th><th>Project</th><th>Progress</th><th>Milestone</th><th>Status</th><th>Last activity</th></tr></thead>
      <tbody>{paged.map(row => <tr key={row.project.id}>
        <td><strong className="cell-strong">{row.student.name}</strong><span className="cell-sub">{row.student.rollNumber ? `${row.student.rollNumber} · ` : ''}{row.student.course ?? row.student.email}</span></td>
        <td><Link to={`/faculty/projects/${row.project.id}`}>{row.project.title}</Link><span>{domainLabel(row)}</span></td>
        <td><span className="table-progress"><span className="mini-progress"><span style={{ width: `${row.health.summary.milestonePercent}%` }} /></span><b>{row.health.summary.milestonePercent}%</b></span></td>
        <td>{row.health.summary.milestonesDone}/{row.health.summary.milestonesTotal || '—'} completed</td>
        <td><HealthBadge health={row.health} /></td>
        <td>{lastUpdateText(row.health)}</td>
      </tr>)}</tbody>
    </table></div> : <p className="panel-empty">No students match these filters.</p>}
    {pageCount > 1 && <div className="faculty-pagination"><button type="button" className="icon-button" aria-label="Previous page" disabled={safePage === 1} onClick={() => setPage(safePage - 1)}><ChevronLeft size={16} /></button><span>Page {safePage} of {pageCount}</span><button type="button" className="icon-button" aria-label="Next page" disabled={safePage === pageCount} onClick={() => setPage(safePage + 1)}><ChevronRight size={16} /></button></div>}
  </section>
}

function ProjectMonitoring({ rows }: { rows: Row[] }) {
  const [status, setStatus] = useState('all')
  const shown = rows.filter(row => status === 'all' || (status === 'completed' ? row.health.summary.milestonesDone === row.health.summary.milestonesTotal && row.health.summary.milestonesTotal > 0 : row.health.status === status))
  return <section className="panel">
    <div className="panel-head"><div><p className="faculty-eyebrow">ASSIGNED WORK</p><h2>Project monitoring</h2></div><select className="faculty-inline-select" value={status} onChange={event => setStatus(event.target.value)}><option value="all">All statuses</option><option value="on-track">On track</option><option value="needs-attention">Needs attention</option><option value="at-risk">Delayed</option><option value="completed">Completed</option></select></div>
    {shown.length ? <div className="faculty-project-monitor">{shown.map(row => {
      const deadline = weekDeadline(row.project.createdAt, row.health.currentWeek, Date.now())
      return <article key={row.project.id}>
        <div className="monitor-project-head"><div><Link to={`/faculty/projects/${row.project.id}`}>{row.project.title}</Link><span>{row.student.name} · {domainLabel(row)}</span></div><HealthBadge health={row.health} /></div>
        <div className="monitor-progress"><span><i style={{ width: `${row.health.summary.milestonePercent}%` }} /></span><b>{row.health.summary.milestonePercent}%</b></div>
        <div className="monitor-meta"><span>Week {row.health.currentWeek} of {row.project.durationWeeks}</span><span>{row.health.summary.milestonesDone}/{row.health.summary.milestonesTotal} milestones</span><span>{deadline.label}</span></div>
      </article>
    })}</div> : <p className="panel-empty">No projects match this status.</p>}
  </section>
}

function FacultyMessaging({ rows }: { rows: Row[] }) {
  const [selected, setSelected] = useState(rows[0]?.project.id ?? '')
  const [messages, setMessages] = useState<MentorMessage[]>([])
  const [draft, setDraft] = useState('')
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const selectedRow = rows.find(row => row.project.id === selected)

  useEffect(() => {
    if (!selected) return
    let cancelled = false
    setError(null)
    api.getFacultyMessages(selected).then(list => { if (!cancelled) setMessages(list) }).catch(e => { if (!cancelled) setError(errorMessage(e)) })
    return () => { cancelled = true }
  }, [selected])

  const send = async (event: FormEvent) => {
    event.preventDefault()
    if (!draft.trim() || busy) return
    setBusy(true)
    setError(null)
    try {
      const message = await api.sendFacultyMessage(selected, draft)
      setMessages(current => [...current, message])
      setDraft('')
    } catch (e) { setError(errorMessage(e)) } finally { setBusy(false) }
  }
  const filtered = rows.filter(row => `${row.student.name} ${row.project.title}`.toLowerCase().includes(query.toLowerCase()))

  return <section className="faculty-messaging panel">
    <aside className="faculty-conversation-list">
      <div className="faculty-conversation-search"><Search size={15} /><input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Search conversations" /></div>
      {filtered.length ? filtered.map(row => <button type="button" key={row.project.id} className={selected === row.project.id ? 'active' : ''} onClick={() => setSelected(row.project.id)}>
        <span className="avatar-fallback">{row.student.name.split(' ').map(part => part[0]).slice(0, 2).join('')}</span>
        <span><strong>{row.student.name}</strong><small>{row.project.title}</small></span>
        {row.lastMessageAt && <i>{shortDate(row.lastMessageAt)}</i>}
      </button>) : <p className="panel-empty">No conversations found.</p>}
    </aside>
    <div className="faculty-conversation">
      {selectedRow ? <>
        <header><div><strong>{selectedRow.student.name}</strong><span>{selectedRow.project.title}</span></div><Link className="button button-ghost button-small" to={`/faculty/projects/${selectedRow.project.id}`}>Open project</Link></header>
        <div className="faculty-message-thread">
          {messages.length ? messages.map(message => <article key={message.id} className={message.role === 'mentor' ? 'faculty' : 'student'}><p>{message.text}</p><time>{new Date(message.createdAt).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</time></article>) : <p className="panel-empty">No previous messages. Start the conversation.</p>}
        </div>
        {error && <p className="form-error" role="alert">{error}</p>}
        <form className="faculty-message-form" onSubmit={send}><label className="visually-hidden" htmlFor="faculty-reply">Reply</label><textarea id="faculty-reply" rows={3} value={draft} onChange={event => setDraft(event.target.value)} placeholder={`Reply to ${selectedRow.student.name}`} /><button type="submit" className="button button-primary" disabled={!draft.trim() || busy}><Send size={15} /> {busy ? 'Sending…' : 'Send reply'}</button></form>
      </> : <p className="panel-empty">Select a student conversation.</p>}
    </div>
  </section>
}

function ReviewCenter({ rows, facultyId }: { rows: Row[]; facultyId: string }) {
  const [reviews, setReviews] = useState<FacultyReview[]>(() => load<FacultyReview[]>(reviewKey(facultyId), []))
  const [selected, setSelected] = useState(rows[0]?.project.id ?? '')
  const [comments, setComments] = useState('')
  const [reportCache, setReportCache] = useState<Record<string, import('../types/models').ProjectReport[]>>({})
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const selectedRow = rows.find(row => row.project.id === selected)

  useEffect(() => {
    if (!selected) return
    let cancelled = false
    setLoading(true)
    api.listFacultyReports(selected).then(list => { if (!cancelled) setReportCache(current => ({ ...current, [selected]: list })) }).catch(e => { if (!cancelled) setError(errorMessage(e)) }).finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [selected])

  const reports = reportCache[selected] ?? []
  const saveDecision = (kind: import('../types/models').ProjectReport['kind'], decision: FacultyReview['decision']) => {
    const next: FacultyReview = { id: `${selected}-${kind}`, projectId: selected, kind, decision, comments: comments.trim(), updatedAt: new Date().toISOString() }
    const all = [...reviews.filter(item => !(item.projectId === selected && item.kind === kind)), next]
    setReviews(all)
    save(reviewKey(facultyId), all)
  }

  return <section className="faculty-review-layout">
    <aside className="panel faculty-review-projects"><div className="panel-head"><h2>Submissions</h2></div>{rows.map(row => <button type="button" key={row.project.id} className={selected === row.project.id ? 'active' : ''} onClick={() => setSelected(row.project.id)}><strong>{row.project.title}</strong><span>{row.student.name}</span></button>)}</aside>
    <section className="panel faculty-review-detail">
      {selectedRow ? <>
        <div className="panel-head"><div><p className="faculty-eyebrow">PROJECT REVIEW</p><h2>{selectedRow.project.title}</h2></div><HealthBadge health={selectedRow.health} /></div>
        {loading ? <p className="panel-empty">Loading submissions…</p> : reports.length ? reports.map(report => {
          const review = reviews.find(item => item.projectId === selected && item.kind === report.kind)
          return <article className="faculty-submission" key={report.id}><div><strong>{report.kind === 'synopsis' ? 'Synopsis' : report.kind === 'methodology' ? 'Methodology' : report.kind === 'progress' ? 'Progress report' : 'Final report'}</strong><span>Submitted {new Date(report.createdAt).toLocaleString()}</span></div><p>{report.content.slice(0, 700)}{report.content.length > 700 ? '…' : ''}</p>{review && <span className={`review-status review-${review.decision}`}>{review.decision.replace('-', ' ')}</span>}<div className="faculty-review-actions"><button type="button" className="button button-primary button-small" onClick={() => saveDecision(report.kind, 'approved')}><Check size={14} /> Approve</button><button type="button" className="button button-ghost button-small" onClick={() => saveDecision(report.kind, 'changes-requested')}><Pencil size={14} /> Request changes</button><button type="button" className="button button-danger button-small" onClick={() => saveDecision(report.kind, 'rejected')}><X size={14} /> Reject</button></div></article>
        }) : <p className="panel-empty">No reports have been submitted for this project.</p>}
        <label className="faculty-review-comments">Review comments<textarea rows={4} value={comments} onChange={event => setComments(event.target.value)} placeholder="Add improvement suggestions or a decision rationale…" /></label>
        {error && <p className="form-error" role="alert">{error}</p>}
      </> : <p className="panel-empty">Select a project to review.</p>}
    </section>
  </section>
}

function DoubtSessions({ rows, facultyId }: { rows: Row[]; facultyId: string }) {
  const [sessions, setSessions] = useState<DoubtSession[]>(() => load<DoubtSession[]>(sessionKey(facultyId), []))
  const [projectId, setProjectId] = useState(rows[0]?.project.id ?? '')
  const [topic, setTopic] = useState('')
  const [scheduledAt, setScheduledAt] = useState('')

  const persist = (next: DoubtSession[]) => { setSessions(next); save(sessionKey(facultyId), next) }
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const row = rows.find(item => item.project.id === projectId)
    if (!row || !topic.trim() || !scheduledAt) return
    persist([{ id: `session-${Date.now()}`, projectId, studentId: row.student.id, studentName: row.student.name, projectTitle: row.project.title, topic: topic.trim(), requestedAt: new Date().toISOString(), scheduledAt: new Date(scheduledAt).toISOString(), status: 'pending', notes: '' }, ...sessions])
    setTopic('')
    setScheduledAt('')
  }
  const update = (id: string, patch: Partial<DoubtSession>) => persist(sessions.map(item => item.id === id ? { ...item, ...patch } : item))

  return <div className="faculty-sessions-layout">
    <section className="panel">
      <div className="panel-head"><div><p className="faculty-eyebrow">SCHEDULER</p><h2>Schedule a doubt session</h2></div></div>
      <form className="faculty-session-form" onSubmit={submit}>
        <label>Student project<select value={projectId} onChange={event => setProjectId(event.target.value)}>{rows.map(row => <option key={row.project.id} value={row.project.id}>{row.student.name} · {row.project.title}</option>)}</select></label>
        <label>Discussion topic<input value={topic} onChange={event => setTopic(event.target.value)} placeholder="e.g. milestone 2 architecture" /></label>
        <label>Date and time<input type="datetime-local" value={scheduledAt} onChange={event => setScheduledAt(event.target.value)} /></label>
        <button type="submit" className="button button-primary" disabled={!topic.trim() || !scheduledAt || !projectId}><CalendarDays size={15} /> Schedule session</button>
      </form>
    </section>
    <section className="panel">
      <div className="panel-head"><div><p className="faculty-eyebrow">REQUESTS & UPCOMING</p><h2>Doubt sessions</h2></div></div>
      {sessions.length ? <div className="faculty-session-list">{sessions.map(session => <article key={session.id}>
        <div className="session-main"><strong>{session.studentName}</strong><span>{session.projectTitle}</span><p>{session.topic}</p></div>
        <div className="session-time"><Clock3 size={15} />{session.scheduledAt ? new Date(session.scheduledAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'Time pending'}<b className={`session-status session-${session.status}`}>{session.status}</b></div>
        <div className="session-actions">{session.status === 'pending' && <><button type="button" className="button button-primary button-small" onClick={() => update(session.id, { status: 'accepted' })}>Accept</button><button type="button" className="button button-ghost button-small" onClick={() => update(session.id, { status: 'rejected' })}>Reject</button></>}{session.status === 'accepted' && <button type="button" className="button button-ghost button-small" onClick={() => update(session.id, { status: 'completed' })}>Mark completed</button>}</div>
      </article>)}</div> : <p className="panel-empty">No doubt sessions scheduled yet.</p>}
    </section>
  </div>
}

function AIInsights({ rows }: { rows: Row[] }) {
  const [question, setQuestion] = useState('')
  const [answer, setAnswer] = useState<FacultyInsight | null>(null)
  const [answerError, setAnswerError] = useState('')
  const [answerLoading, setAnswerLoading] = useState(false)
  const insights = rows.map(row => {
    if (row.health.status === 'at-risk') return { row, title: 'Immediate guidance recommended', reason: row.health.reasons.join('. '), action: 'Schedule a check-in and unblock the oldest overdue milestone.' }
    if ((row.health.daysSinceActivity ?? 0) > 14) return { row, title: 'Student has not updated progress recently', reason: `Last update was ${lastUpdateText(row.health).toLowerCase()}.`, action: 'Send a progress reminder and ask for a concise check-in.' }
    if (row.health.summary.milestonesDone === 0 && row.health.summary.milestonesTotal > 0) return { row, title: 'No milestone has been completed', reason: 'The student has a plan but no completed milestone.', action: 'Review the first milestone and help break it into smaller tasks.' }
    if (row.run?.results && row.run.results.feasibility.score < 50) return { row, title: 'Potential feasibility concern', reason: `The feasibility score is ${row.run.results.feasibility.score}/100.`, action: 'Revisit scope and agree on an achievable MVP.' }
    return null
  }).filter((item): item is NonNullable<typeof item> => Boolean(item)).slice(0, 8)

  const ask = async (event: FormEvent) => {
    event.preventDefault()
    setAnswer(null)
    setAnswerError('')
    setAnswerLoading(true)
    try {
      const result = await api.askFacultyInsight(question, rows.map(row => ({
        id: row.project.id,
        health: {
          score: row.health.score,
          status: row.health.status,
          currentWeek: row.health.currentWeek,
          overdueWeeks: row.health.overdueWeeks,
          daysSinceActivity: row.health.daysSinceActivity,
          reasons: row.health.reasons,
          milestonePercent: row.health.summary.milestonePercent,
          milestonesDone: row.health.summary.milestonesDone,
          milestonesTotal: row.health.summary.milestonesTotal,
        },
      })))
      setAnswer(result)
    } catch (error) {
      setAnswerError(errorMessage(error))
    } finally {
      setAnswerLoading(false)
    }
  }

  return <div className="faculty-insights-layout">
    <section className="panel faculty-assistant">
      <div className="panel-head"><div><p className="faculty-eyebrow">AI FACULTY ASSISTANT</p><h2>Ask about your assigned students</h2></div><Sparkles size={18} /></div>
      <p className="faculty-assistant-hint">Answers use current project plans, progress, check-ins and health data. Review the cited records before acting.</p>
      <form onSubmit={ask}><input value={question} onChange={event => setQuestion(event.target.value)} placeholder="Ask a question about projects or student progress…" maxLength={500} /><button type="submit" className="button button-primary" disabled={!question.trim() || answerLoading}><Send size={15} /> Ask</button></form>
      {answerLoading && <p className="faculty-insight-loading" role="status"><LoaderCircle className="spin" size={16} /> Checking project records and preparing an answer…</p>}
      {answerError && <p className="form-error faculty-insight-error" role="alert"><CircleAlert size={15} /> {answerError}</p>}
      {answer && <div className="faculty-insight-answer" role="status">
        <p className="insight-source insight-source-ai"><Sparkles size={13} /> AI-generated{answer.source?.model ? ` · ${answer.source.model}` : ''}{answer.source?.role === 'fallback' ? ' (fallback provider)' : ''} · from saved project records</p>
        <div className="faculty-assistant-answer"><Sparkles size={16} /><p>{answer.answer}</p></div>
        {answer.evidence.length > 0 && <section><strong>Evidence from project records</strong><ul>{answer.evidence.map((item, index) => {
          const row = rows.find(candidate => candidate.project.id === item.projectId)
          return <li key={`${item.projectId}-${index}`}><Link to={`/faculty/projects/${item.projectId}`}>{row?.student.name ?? 'Project'} · {row?.project.title ?? 'Open project'}</Link><span>{item.fact}</span></li>
        })}</ul></section>}
        {answer.recommendations.length > 0 && <section><strong>Recommended next steps</strong><ul>{answer.recommendations.map((item, index) => <li key={index}>{item}</li>)}</ul></section>}
        {answer.caveats.length > 0 && <section><strong>Limitations to keep in mind</strong><ul>{answer.caveats.map((item, index) => <li key={index}>{item}</li>)}</ul></section>}
      </div>}
    </section>
    <section className="panel">
      <div className="panel-head"><div><p className="faculty-eyebrow">ACTIVITY-BASED INSIGHTS</p><h2>Recommended actions</h2></div><span className="insight-source insight-source-rules" title="Calculated from progress, dates and scores with fixed rules. No AI is used here.">Rule-based · no AI</span></div>
      {insights.length ? <div className="faculty-insight-list">{insights.map(item => <article key={item.row.project.id}><div className="insight-icon"><AlertTriangle size={17} /></div><div><strong>{item.title}</strong><p>{item.reason}</p><small>{item.action}</small></div><Link className="button button-ghost button-small" to={`/faculty/projects/${item.row.project.id}`}>Open</Link></article>)}</div> : <p className="panel-empty">No data-based intervention is needed at this time.</p>}
    </section>
  </div>
}

function AcademicCalendar({ rows, facultyId }: { rows: Row[]; facultyId: string }) {
  const [view, setView] = useState<'month' | 'list'>('month')
  const [filter, setFilter] = useState('all')
  const sessions = load<DoubtSession[]>(sessionKey(facultyId), [])
  const now = new Date()
  const year = now.getFullYear()
  const month = now.getMonth()
  const first = new Date(year, month, 1)
  const startOffset = (first.getDay() + 6) % 7
  const daysInMonth = new Date(year, month + 1, 0).getDate()
  const events = rows.flatMap(row => {
    const deadline = new Date(row.project.createdAt)
    deadline.setDate(deadline.getDate() + row.project.durationWeeks * 7)
    return [
      { id: `${row.project.id}-deadline`, date: deadline, title: `Final: ${row.project.title}`, type: 'deadline', row },
      ...row.health.summary.milestones.filter(item => item.status !== 'done').map(item => {
        const date = new Date(row.project.createdAt)
        date.setDate(date.getDate() + item.week * 7)
        return { id: `${row.project.id}-${item.week}`, date, title: `Week ${item.week}: ${item.title}`, type: 'milestone', row }
      }),
    ]
  }).concat(sessions.filter(item => item.status !== 'rejected' && item.scheduledAt).map(item => ({ id: item.id, date: new Date(item.scheduledAt!), title: `Doubt session: ${item.studentName}`, type: 'session', row: rows.find(row => row.project.id === item.projectId)! })).filter(item => item.row))
  const filtered = events.filter(item => filter === 'all' || item.type === filter)

  return <section className="panel faculty-calendar">
    <div className="panel-head"><div><p className="faculty-eyebrow">ACADEMIC CALENDAR</p><h2>{now.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</h2></div><div className="faculty-calendar-controls"><select value={filter} onChange={event => setFilter(event.target.value)}><option value="all">All events</option><option value="deadline">Submissions</option><option value="milestone">Milestones</option><option value="session">Doubt sessions</option></select><button type="button" className={view === 'month' ? 'active' : ''} onClick={() => setView('month')}>Month</button><button type="button" className={view === 'list' ? 'active' : ''} onClick={() => setView('list')}>List</button></div></div>
    {view === 'month' ? <div className="faculty-calendar-grid">
      {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(day => <b key={day} className="calendar-weekday">{day}</b>)}
      {Array.from({ length: startOffset }, (_, index) => <span key={`blank-${index}`} className="calendar-day blank" />)}
      {Array.from({ length: daysInMonth }, (_, index) => {
        const day = index + 1
        const dayEvents = filtered.filter(item => item.date.getFullYear() === year && item.date.getMonth() === month && item.date.getDate() === day)
        return <div key={day} className={`calendar-day${day === now.getDate() ? ' today' : ''}`}><strong>{day}</strong>{dayEvents.slice(0, 3).map(item => <span key={item.id} className={`calendar-event event-${item.type}`} title={item.title}>{item.title}</span>)}</div>
      })}
    </div> : <div className="faculty-calendar-list">{filtered.sort((a, b) => a.date.getTime() - b.date.getTime()).map(item => <article key={item.id}><time>{item.date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}</time><span className={`calendar-event event-${item.type}`}>{item.type}</span><strong>{item.title}</strong></article>)}</div>}
  </section>
}

function FacultyReports({ rows }: { rows: Row[] }) {
  const [selected, setSelected] = useState(rows[0]?.project.id ?? 'all')
  const selectedRows = selected === 'all' ? rows : rows.filter(row => row.project.id === selected)
  const printReport = () => {
    const printWindow = window.open('', '_blank', 'width=1000,height=750')
    if (!printWindow) return
    const table = selectedRows.map(row => `<tr><td>${row.student.name}</td><td>${row.project.title}</td><td>${domainLabel(row)}</td><td>${row.health.summary.milestonePercent}%</td><td>${row.health.summary.milestonesDone}/${row.health.summary.milestonesTotal}</td><td>${HEALTH_LABEL[row.health.status]}</td></tr>`).join('')
    printWindow.document.write(`<!doctype html><html><head><title>STRATUM Faculty Progress Report</title><style>@page{margin:14mm}body{font-family:Arial;color:#172033}header{border-bottom:3px solid #6366f1;padding-bottom:12px}table{width:100%;border-collapse:collapse;margin-top:18px;font-size:12px}th,td{border:1px solid #d9deea;padding:8px;text-align:left}th{background:#f3f5fa}.meta{color:#667085}.summary{display:flex;gap:30px;margin-top:16px}</style></head><body><header><h1>STRATUM Faculty Progress Report</h1><p class="meta">Generated ${new Date().toLocaleString()}</p></header><div class="summary"><strong>${selectedRows.length} projects</strong><strong>${selectedRows.reduce((sum,row)=>sum+row.health.summary.milestonesDone,0)} milestones completed</strong></div><table><thead><tr><th>Student</th><th>Project</th><th>Domain</th><th>Progress</th><th>Milestones</th><th>Status</th></tr></thead><tbody>${table}</tbody></table></body></html>`)
    printWindow.document.close()
    printWindow.onload = () => printWindow.print()
  }

  return <section className="panel faculty-reports">
    <div className="panel-head"><div><p className="faculty-eyebrow">PERFORMANCE REPORTING</p><h2>Faculty reports</h2></div><div className="faculty-report-actions"><select value={selected} onChange={event => setSelected(event.target.value)}><option value="all">All assigned projects</option>{rows.map(row => <option key={row.project.id} value={row.project.id}>{row.student.name} · {row.project.title}</option>)}</select><button type="button" className="button button-primary" onClick={printReport}><Printer size={15} /> Download PDF</button></div></div>
    <div className="faculty-report-preview">
      <header><p className="faculty-eyebrow">STRATUM · ACADEMIC SUPERVISION</p><h2>Progress and milestone report</h2><span>Generated {new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })}</span></header>
      <div className="faculty-report-summary"><article><span>Projects</span><strong>{selectedRows.length}</strong></article><article><span>Average progress</span><strong>{selectedRows.length ? Math.round(selectedRows.reduce((sum,row)=>sum+row.health.summary.milestonePercent,0)/selectedRows.length) : 0}%</strong></article><article><span>At risk</span><strong>{selectedRows.filter(row=>row.health.status==='at-risk').length}</strong></article></div>
      {selectedRows.length ? <div className="table-scroll"><table className="data-table"><thead><tr><th>Student</th><th>Project</th><th>Progress</th><th>Milestones</th><th>Status</th></tr></thead><tbody>{selectedRows.map(row=><tr key={row.project.id}><td><strong>{row.student.name}</strong></td><td>{row.project.title}</td><td>{row.health.summary.milestonePercent}%</td><td>{row.health.summary.milestonesDone}/{row.health.summary.milestonesTotal}</td><td><HealthBadge health={row.health} /></td></tr>)}</tbody></table></div> : <p className="panel-empty">No data is available for this report.</p>}
    </div>
  </section>
}

function MentorProfileBar({ me, count, onSaved }: { me: FacultyMember; count: number; onSaved: (profile: FacultyMember) => void }) {
  const needsAreas = me.specializations.length === 0 || !me.department
  const [editing, setEditing] = useState(needsAreas)
  const [department, setDepartment] = useState(me.department ?? '')
  const [areas, setAreas] = useState<ProjectDomain[]>(me.specializations)
  const [capacity, setCapacity] = useState(String(me.capacity || DEFAULT_CAPACITY))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const saveProfile = async () => {
    setSaving(true)
    setError(null)
    try {
      const saved = await api.updateFacultyMe({ specializations: areas, capacity: Number(capacity), department: me.department || department })
      setEditing(false)
      onSaved(saved)
    } catch (e) { setError(errorMessage(e)) } finally { setSaving(false) }
  }

  if (!editing) return <p className="mentor-profile"><span><b>Department:</b> {me.department}</span><span><b>Your areas:</b> {me.specializations.map(specializationLabel).join(', ')}</span><span><b>{count}</b> of {me.capacity} students</span><button type="button" className="link-button" onClick={() => setEditing(true)}><Pencil size={13} /> Change</button></p>
  return <section className="panel mentor-profile-form" aria-labelledby="mentor-areas"><h2 id="mentor-areas">{needsAreas ? 'Set your department and areas' : 'Your department, areas and student limit'}</h2><p className="field-hint">Projects are assigned by department, specialization and available capacity.</p>{me.department ? <p className="field-hint department-locked"><b>Department:</b> {me.department}. It is set at sign-up and cannot be changed.</p> : <label className="capacity-field department-field">Your department<input type="text" list="department-suggestions" value={department} onChange={event => setDepartment(event.target.value)} /><datalist id="department-suggestions">{BRANCH_SUGGESTIONS.map(name => <option key={name} value={name} />)}</datalist></label>}<SpecializationChips value={areas} onChange={setAreas} /><label className="capacity-field">Most students you can mentor<input type="number" min={1} max={60} value={capacity} onChange={event => setCapacity(event.target.value)} /></label>{error && <p className="form-error" role="alert">{error}</p>}<div className="mentor-profile-actions"><button type="button" className="button button-primary button-small" onClick={saveProfile} disabled={saving || !areas.length || (!me.department && department.trim().length < 2)}>{saving ? 'Saving…' : 'Save'}</button>{!needsAreas && <button type="button" className="button button-ghost button-small" onClick={() => setEditing(false)}>Cancel</button>}</div></section>
}

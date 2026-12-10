/**
 * Single entry point for data access. With VITE_API_BASE_URL set, calls the backend
 * (contract in docs/ARCHITECTURE.md); otherwise runs fully in the browser in demo mode.
 * Pages only ever import `api`, so switching to the real backend needs no UI changes.
 * All data belongs to the signed-in user.
 */
import { assessSkills } from '../lib/skills'
import { runProjectAnalysis } from '../agents/engine'
import { load, newId, remove, save } from '../lib/storage'
import type { FacultyInsight, FacultyMember, FacultyNote, FacultyNotification, FacultyProfile, FacultyProjectView, GalleryImage, MentorMessage, MentorSummary, MilestoneProgress, MilestoneStatus, NewProjectIdea, PipelineRun, Proficiency, ProjectIdea, ProjectReport, StudentFacultyNotification, StudentProfile, WorkspaceResult, YouTubeVideo } from '../types/models'
import type { QuizQuestion } from '../lib/questionBank'
import { completeDemoRun, deleteDemoRuns, getDemoRun, storeDemoRun, triggerDemoRun } from './demoPipeline'
import { buildLocalMentorReply } from '../lib/mentor'
import { adjustPlanForProgress } from '../lib/progress'
import { makeProjectReport, type ReportKind } from '../lib/reportGeneration'
import { ApiError, http, isDemoMode } from './http'
import { getSession } from './session'
import { notifyDataChanged } from '../lib/dataEvents'
import { auth, checkFacultyProfile, demoFacultyAccounts, demoStudentAccounts, saveDemoFacultyProfile } from './auth'
import { pickMentor } from '../lib/mentorAssignment'
import { projectHealth } from '../lib/health'
import { buildLocalMentorSummary, parseCheckIn } from '../lib/mentorSummary'

export { ApiError, isDemoMode }

export type ProfileInput = Omit<StudentProfile, 'id' | 'userId' | 'assessment' | 'createdAt' | 'updatedAt'>
export type { MilestoneProgress, MilestoneStatus } from '../types/models'
export type MilestoneUpdateResult = { progress: MilestoneProgress; adjustmentRun?: PipelineRun; adjustmentUnavailable?: string }

const userId = () => {
  const id = getSession()?.user.id
  if (!id) throw new ApiError('Please sign in to continue.', 401)
  return id
}
// Local cache keys are per user, so accounts on a shared device never see each other's data.
const profileKey = (uid: string) => `profile:${uid}`
const projectsKey = (uid: string) => `projects:${uid}`
const milestoneKey = (uid: string, projectId: string) => `milestone-progress:${uid}:${projectId}`
const readProjects = (uid: string) => load<ProjectIdea[]>(projectsKey(uid), [])
const cacheProject = (uid: string, project: ProjectIdea) => save(projectsKey(uid), [project, ...readProjects(uid).filter(p => p.id !== project.id)])
const summaryKey = (projectId: string) => `mentor-summary:${projectId}`
const notesKey = (projectId: string) => `faculty-notes:${projectId}`
const readNotes = (projectId: string) => load<FacultyNote[]>(notesKey(projectId), [])
// Demo mode keeps each faculty member's notifications in this browser, like the rest of the demo data.
const notificationsKey = (facultyId: string) => `faculty-new-projects:${facultyId}`
const readNotifications = (facultyId: string) => load<FacultyNotification[]>(notificationsKey(facultyId), [])

async function triggerBuiltInServerRun(projectId: string): Promise<PipelineRun> {
  const project = await api.getProject(projectId)
  const profile = api.getProfile() ?? await api.loadProfile()
  if (!project || !profile) throw new ApiError('Could not load your project and profile for the built-in analysis.', 404)
  const results = runProjectAnalysis(project, profile)
  const run = await http<PipelineRun>(`/projects/${encodeURIComponent(projectId)}/pipeline-runs/demo`, {
    method: 'POST',
    body: JSON.stringify({ results }),
  })
  notifyDataChanged()
  return run
}

const requireFaculty = () => {
  const session = getSession()
  if (!session) throw new ApiError('Please sign in to continue.', 401)
  if (session.user.role !== 'faculty') throw new ApiError('Only faculty accounts can open the faculty dashboard.', 403)
  return session.user
}

const requireStudent = () => {
  const session = getSession()
  if (!session) throw new ApiError('Please sign in to continue.', 401)
  if (session.user.role !== 'student') throw new ApiError('Only student accounts can open student notifications.', 403)
  return session.user
}

// ── Demo faculty mentors: same rules as the server, kept in this browser. ──
type Assignment = { facultyId: string; method: 'auto' | 'manual'; assignedAt: string }
const ASSIGNMENTS_KEY = 'mentor-assignments'
const studentNotificationsKey = (studentId: string) => `student-faculty-messages:${studentId}`
const readStudentNotifications = (studentId: string) => load<StudentFacultyNotification[]>(studentNotificationsKey(studentId), [])

function demoMembers(assignments: Record<string, Assignment>): FacultyMember[] {
  const studentByProject = new Map(demoStudentAccounts().flatMap(account => readProjects(account.id).map(project => [project.id, project.studentId] as const)))
  const studentsByFaculty = new Map<string, Set<string>>()
  for (const [projectId, assignment] of Object.entries(assignments)) {
    const studentId = studentByProject.get(projectId)
    if (!studentId) continue
    const students = studentsByFaculty.get(assignment.facultyId) ?? new Set<string>()
    students.add(studentId)
    studentsByFaculty.set(assignment.facultyId, students)
  }
  return demoFacultyAccounts().map(member => ({ ...member, load: studentsByFaculty.get(member.id)?.size ?? 0 }))
}

/** Gives every demo project without a mentor to the best faculty member, oldest project first. */
function demoAssignments(): Record<string, Assignment> {
  const saved = load<Record<string, Assignment>>(ASSIGNMENTS_KEY, {})
  const facultyIds = new Set(demoFacultyAccounts().map(member => member.id))
  // The student's branch (or older "course" text) decides the department match.
  const projects = demoStudentAccounts().flatMap(account => {
    const profile = load<StudentProfile | null>(profileKey(account.id), null)
    return readProjects(account.id).map(project => ({ ...project, department: profile?.branch || profile?.course || '' }))
  }).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
  const assignments: Record<string, Assignment> = {}
  for (const project of projects) if (saved[project.id] && facultyIds.has(saved[project.id].facultyId)) assignments[project.id] = saved[project.id]
  for (const project of projects) {
    if (assignments[project.id]) continue
    const alreadySupervisesStudent = new Set(projects
      .filter(other => other.studentId === project.studentId)
      .map(other => assignments[other.id]?.facultyId)
      .filter((facultyId): facultyId is string => Boolean(facultyId)))
    const candidates = demoMembers(assignments).map(member => alreadySupervisesStudent.has(member.id) ? { ...member, load: member.load - 1 } : member)
    const mentor = pickMentor(candidates, project.domain, project.department)
    if (mentor) assignments[project.id] = { facultyId: mentor.id, method: 'auto', assignedAt: new Date().toISOString() }
  }
  if (JSON.stringify(assignments) !== JSON.stringify(saved)) save(ASSIGNMENTS_KEY, assignments)
  return assignments
}

/** Demo mode: stores activity for its assigned mentor, once per source event. */
function demoNotify(project: ProjectIdea, kind: FacultyNotification['kind'], eventId: string, detail: string, studentName: string) {
  const mentor = demoMentorOf(project.id)
  if (!mentor) return
  const existing = readNotifications(mentor.id)
  const id = `${kind}:${eventId}`
  if (existing.some(item => item.id === id)) return
  save(notificationsKey(mentor.id), [{
    id, kind, detail, projectId: project.id, projectTitle: project.title, studentId: project.studentId,
    studentName, createdAt: kind === 'new-project' ? project.createdAt : new Date().toISOString(), read: false, readAt: null,
  }, ...existing])
}

const demoMentorOf = (projectId: string, assignments = demoAssignments()) => {
  const facultyId = assignments[projectId]?.facultyId
  const member = facultyId ? demoFacultyAccounts().find(item => item.id === facultyId) : undefined
  return member ? { id: member.id, name: member.name } : null
}

/** Every demo student's projects in this browser, shaped like the server's faculty view. */
function demoFacultyProjects(withDetail: boolean): FacultyProjectView[] {
  const assignments = demoAssignments()
  return demoStudentAccounts().flatMap(account => {
    const profile = load<StudentProfile | null>(profileKey(account.id), null)
    return readProjects(account.id).map(project => {
      const messages = load<MentorMessage[]>(`mentor:${project.id}`, [])
      const studentMessages = messages.filter(message => message.role === 'student')
      const checkIns = studentMessages.filter(message => parseCheckIn(message)).reverse()
      const view: FacultyProjectView = {
        project,
        student: { id: profile?.id ?? account.id, name: account.name, email: account.email, rollNumber: profile?.rollNumber ?? null, course: profile?.course, year: profile?.year, weeklyHours: profile?.weeklyHours },
        run: project.latestRunId ? getDemoRun(project.latestRunId) : null,
        progress: load<MilestoneProgress[]>(milestoneKey(account.id, project.id), []),
        lastMessageAt: studentMessages.at(-1)?.createdAt ?? null,
        lastCheckInAt: checkIns[0]?.createdAt ?? null,
        summary: load<MentorSummary | null>(summaryKey(project.id), null),
        mentor: demoMentorOf(project.id, assignments),
      }
      return withDetail ? { ...view, checkIns: checkIns.slice(0, 8), recentMessages: messages.slice(-12), notes: readNotes(project.id) } : view
    })
  }).sort((a, b) => Date.parse(b.project.createdAt) - Date.parse(a.project.createdAt))
}

export const api = {
  // ── Faculty monitoring (read-only) ──

  /** Every student project with its blueprint, progress and latest activity. Faculty only. */
  async listFacultyProjects(): Promise<FacultyProjectView[]> {
    requireFaculty()
    if (isDemoMode) return demoFacultyProjects(false)
    return http<FacultyProjectView[]>('/faculty/projects')
  },

  async askFacultyInsight(question: string, projects: {
    id: string
    health: {
      score: number
      status: 'on-track' | 'needs-attention' | 'at-risk'
      currentWeek: number
      overdueWeeks: number
      daysSinceActivity: number | null
      reasons: string[]
      milestonePercent: number
      milestonesDone: number
      milestonesTotal: number
    }
  }[]): Promise<FacultyInsight> {
    requireFaculty()
    if (isDemoMode) throw new ApiError('Live AI insights need the authenticated backend and an LLM_API_KEY.')
    return http<FacultyInsight>('/faculty/insights', { method: 'POST', body: JSON.stringify({ question, projects }) })
  },

  async getFacultyProject(projectId: string): Promise<FacultyProjectView | null> {
    requireFaculty()
    if (isDemoMode) return demoFacultyProjects(true).find(view => view.project.id === projectId) ?? null
    return http<FacultyProjectView>(`/faculty/projects/${encodeURIComponent(projectId)}`).catch(e => { if (e instanceof ApiError && e.status === 404) return null; throw e })
  },

  /**
   * Writes a fresh mentor summary. The server asks the summary agent; demo mode, or a server
   * without an AI key, builds one from the check-ins and progress instead.
   */
  async generateMentorSummary(view: FacultyProjectView): Promise<MentorSummary> {
    requireFaculty()
    const local = () => buildLocalMentorSummary(view.project.id, projectHealth({ project: view.project, run: view.run, progress: view.progress, lastMessageAt: view.lastMessageAt }), view.recentMessages ?? view.checkIns ?? [])
    if (isDemoMode) {
      const summary = local()
      const saved = load<MentorSummary | null>(summaryKey(view.project.id), null)
      const content = (item: MentorSummary) => JSON.stringify([item.summary, item.completed, item.blockers, item.nextSteps, item.attention, item.attentionReason])
      // The rules give the same summary for the same data; keep the saved one and its time.
      if (saved && content(saved) === content(summary)) return { ...saved, unchanged: true }
      save(summaryKey(view.project.id), summary)
      return summary
    }
    try {
      return await http<MentorSummary>(`/faculty/projects/${encodeURIComponent(view.project.id)}/summary`, { method: 'POST' })
    } catch (error) {
      if (error instanceof ApiError && error.status === 503) return local()
      throw error
    }
  },

  /** Faculty: your areas, your student limit and how many projects you mentor now. */
  async getFacultyMe(): Promise<FacultyMember | null> {
    const faculty = requireFaculty()
    if (!isDemoMode) return http<FacultyMember | null>('/faculty/me')
    return demoMembers(demoAssignments()).find(member => member.id === faculty.id) ?? null
  },

  /** Faculty: change your areas and limit. Projects without a mentor are assigned again. */
  async updateFacultyMe(profile: FacultyProfile): Promise<FacultyMember> {
    const faculty = requireFaculty()
    const sent = (profile.department ?? '').trim()
    if (!isDemoMode) {
      // The server checks the department (it may already be locked); here only the areas and the limit are checked.
      const checked = checkFacultyProfile({ ...profile, department: sent || 'Unchanged' })
      return http<FacultyMember>('/faculty/me', { method: 'PUT', body: JSON.stringify({ ...checked, department: sent }) })
    }
    // The department is set once (at sign-up) and then locked. Older accounts without one may set it now.
    const locked = (demoFacultyAccounts().find(member => member.id === faculty.id)?.department ?? '').trim()
    if (locked && sent && sent.toLowerCase() !== locked.toLowerCase()) throw new ApiError('The department is set at sign-up and cannot be changed.', 409)
    const checked = checkFacultyProfile({ ...profile, department: locked || sent })
    saveDemoFacultyProfile(faculty.id, checked)
    return demoMembers(demoAssignments()).find(member => member.id === faculty.id)!
  },

  /** Faculty: every faculty member, for handing a student over. */
  async listFacultyMembers(): Promise<FacultyMember[]> {
    requireFaculty()
    if (!isDemoMode) return http<FacultyMember[]>('/faculty/members')
    return demoMembers(demoAssignments())
  },

  /** Faculty: hand your student over to another faculty member, or take an unassigned student yourself. */
  async setProjectMentor(projectId: string, facultyId: string): Promise<{ id: string; name: string }> {
    const faculty = requireFaculty()
    if (!isDemoMode) return http<{ id: string; name: string }>(`/faculty/projects/${encodeURIComponent(projectId)}/mentor`, { method: 'PUT', body: JSON.stringify({ facultyId }) })
    const assignments = demoAssignments()
    if (!demoFacultyProjects(false).some(view => view.project.id === projectId)) throw new ApiError('Project not found.', 404)
    const current = assignments[projectId]?.facultyId
    if (current && current !== faculty.id) throw new ApiError('Only the current mentor can hand over this student.', 403)
    if (!current && facultyId !== faculty.id) throw new ApiError('Take the student yourself first, then hand them over.', 403)
    const target = demoFacultyAccounts().find(member => member.id === facultyId)
    if (!target) throw new ApiError('Faculty member not found.', 404)
    save(ASSIGNMENTS_KEY, { ...assignments, [projectId]: { facultyId, method: 'manual', assignedAt: new Date().toISOString() } })
    return { id: target.id, name: target.name }
  },

  /** Faculty: send a short feedback note on a student project. */
  async addFacultyNote(projectId: string, text: string): Promise<FacultyNote> {
    const faculty = requireFaculty()
    const clean = text.trim()
    if (!clean) throw new ApiError('Write some feedback first.', 400)
    if (clean.length > 1000) throw new ApiError('Feedback can be at most 1000 characters.', 400)
    if (!isDemoMode) return http<FacultyNote>(`/faculty/projects/${encodeURIComponent(projectId)}/notes`, { method: 'POST', body: JSON.stringify({ text: clean }) })
    if (!demoFacultyProjects(false).some(view => view.project.id === projectId)) throw new ApiError('Project not found.', 404)
    const note: FacultyNote = { id: newId('note'), projectId, authorId: faculty.id, authorName: faculty.name, text: clean, createdAt: new Date().toISOString() }
    save(notesKey(projectId), [note, ...readNotes(projectId)])
    return note
  },

  /** Faculty: delete one of your own feedback notes. */
  async deleteFacultyNote(projectId: string, noteId: string): Promise<void> {
    const faculty = requireFaculty()
    if (!isDemoMode) { await http<void>(`/faculty/projects/${encodeURIComponent(projectId)}/notes/${encodeURIComponent(noteId)}`, { method: 'DELETE' }); return }
    const notes = readNotes(projectId)
    if (!notes.some(note => note.id === noteId && note.authorId === faculty.id)) throw new ApiError('Note not found.', 404)
    save(notesKey(projectId), notes.filter(note => note.id !== noteId))
  },

  /** Faculty: persisted activity notifications saved for you, newest first. */
  async listFacultyNotifications(): Promise<FacultyNotification[]> {
    const faculty = requireFaculty()
    if (!isDemoMode) return http<FacultyNotification[]>('/faculty/notifications')
    const projectIds = new Set(demoFacultyProjects(false).map(view => view.project.id))
    return readNotifications(faculty.id).filter(item => projectIds.has(item.projectId))
  },

  async markFacultyNotificationRead(notificationId: string): Promise<void> {
    const faculty = requireFaculty()
    if (!isDemoMode) { await http<{ id: string; read: boolean }>(`/faculty/notifications/${encodeURIComponent(notificationId)}/read`, { method: 'POST' }); return }
    save(notificationsKey(faculty.id), readNotifications(faculty.id).map(item => item.id === notificationId && !item.read ? { ...item, read: true, readAt: new Date().toISOString() } : item))
  },

  async markAllFacultyNotificationsRead(): Promise<void> {
    const faculty = requireFaculty()
    if (!isDemoMode) { await http<FacultyNotification[]>('/faculty/notifications/read-all', { method: 'POST' }); return }
    save(notificationsKey(faculty.id), readNotifications(faculty.id).map(item => item.read ? item : { ...item, read: true, readAt: new Date().toISOString() }))
  },

  /** Faculty: the whole conversation of a student project, oldest first. */
  async getFacultyMessages(projectId: string): Promise<MentorMessage[]> {
    requireFaculty()
    if (isDemoMode) return load<MentorMessage[]>(`mentor:${projectId}`, [])
    return http<MentorMessage[]>(`/faculty/projects/${encodeURIComponent(projectId)}/messages`)
  },

  /** Faculty: reply to a student's project conversation. */
  async sendFacultyMessage(projectId: string, text: string): Promise<MentorMessage> {
    const faculty = requireFaculty()
    const clean = text.trim()
    if (!clean) throw new ApiError('Write a reply first.', 400)
    if (!isDemoMode) {
      return http<MentorMessage>(`/faculty/projects/${encodeURIComponent(projectId)}/messages`, { method: 'POST', body: JSON.stringify({ text: clean }) })
    }
    const assignment = demoAssignments()[projectId]
    if (!assignment) throw new ApiError('Project not found.', 404)
    if (assignment.facultyId !== faculty.id) throw new ApiError('Only the assigned faculty mentor can message this student.', 403)
    const projectView = demoFacultyProjects(false).find(view => view.project.id === projectId)
    if (!projectView) throw new ApiError('Project not found.', 404)
    const message: MentorMessage = { id: newId('msg'), projectId, role: 'mentor', text: clean, createdAt: new Date().toISOString(), senderName: faculty.name }
    save(`mentor:${projectId}`, [...load<MentorMessage[]>(`mentor:${projectId}`, []), message])
    const notification: StudentFacultyNotification = {
      id: newId('snt'), messageId: message.id, projectId, projectTitle: projectView.project.title,
      message: clean, facultyName: faculty.name, createdAt: message.createdAt, read: false, readAt: null,
    }
    save(studentNotificationsKey(projectView.project.studentId), [notification, ...readStudentNotifications(projectView.project.studentId)])
    notifyDataChanged()
    return message
  },

  /** Faculty: read the reports submitted for a project. */
  async listFacultyReports(projectId: string): Promise<ProjectReport[]> {
    requireFaculty()
    if (isDemoMode) return load<ProjectReport[]>(`reports:${projectId}`, [])
    return http<ProjectReport[]>(`/faculty/projects/${encodeURIComponent(projectId)}/reports`)
  },

  /** Student: feedback notes faculty wrote on one of your projects, newest first. */
  async getProjectNotes(projectId: string): Promise<FacultyNote[]> {
    if (!isDemoMode) return http<FacultyNote[]>(`/projects/${encodeURIComponent(projectId)}/notes`)
    const uid = userId()
    if (!readProjects(uid).some(project => project.id === projectId)) throw new ApiError('Project not found.', 404)
    return readNotes(projectId)
  },

  /** Get mentor chat messages for a project */
  async getMentorMessages(projectId: string): Promise<MentorMessage[]> {
    if (isDemoMode) return load<MentorMessage[]>(`mentor:${projectId}`, [])
    return http<MentorMessage[]>(`/projects/${projectId}/mentor/messages`)
  },

  /** Student: persisted faculty replies, newest first. */
  async listStudentNotifications(): Promise<StudentFacultyNotification[]> {
    const student = requireStudent()
    if (!isDemoMode) return http<StudentFacultyNotification[]>('/students/notifications')
    const projectIds = new Set(readProjects(student.id).map(project => project.id))
    return readStudentNotifications(student.id).filter(item => projectIds.has(item.projectId))
  },

  async markStudentNotificationRead(notificationId: string): Promise<void> {
    const student = requireStudent()
    if (!isDemoMode) {
      await http<{ id: string; read: boolean }>(`/students/notifications/${encodeURIComponent(notificationId)}/read`, { method: 'POST' })
      return
    }
    save(studentNotificationsKey(student.id), readStudentNotifications(student.id).map(item =>
      item.id === notificationId && !item.read ? { ...item, read: true, readAt: new Date().toISOString() } : item))
  },

  /** Send a mentor message */
  async sendMentorMessage(projectId: string, text: string): Promise<{ studentMessage: MentorMessage; mentorReply: MentorMessage }> {
    if (isDemoMode) {
      const messages = load<MentorMessage[]>(`mentor:${projectId}`, [])
      const studentMessage: MentorMessage = { id: newId('msg'), projectId, role: 'student', text, createdAt: new Date().toISOString() }
      const project = readProjects(userId()).find(item => item.id === projectId)
      if (!project) throw new ApiError('Project not found.', 404)
      const run = project.latestRunId ? await api.getPipelineRun(project.latestRunId) : null
      // Use the student's saved milestone progress, so "what is next" matches what the dashboard shows.
      const saved = load<MilestoneProgress[]>(milestoneKey(userId(), projectId), [])
      const results = run?.results ? { ...run.results, plan: { ...run.results.plan, milestones: adjustPlanForProgress(run.results.plan, saved).milestones } } : undefined
      const mentorReply: MentorMessage = { id: newId('msg'), projectId, role: 'mentor', text: buildLocalMentorReply(text, project, results, { history: messages, profile: api.getProfile() }), createdAt: new Date().toISOString() }
      save(`mentor:${projectId}`, [...messages, studentMessage, mentorReply])
      const profile = api.getProfile()
      demoNotify(project, 'student-doubt', studentMessage.id, text, getSession()?.user.name ?? profile?.name ?? 'Student')
      return { studentMessage, mentorReply }
    }
    return http<{ studentMessage: MentorMessage; mentorReply: MentorMessage }>(`/projects/${projectId}/mentor/messages`, { method: 'POST', body: JSON.stringify({ text }) })
  },

  /** Clears one project's conversation. Only the demo store supports this; the backend keeps the record. */
  async clearMentorMessages(projectId: string): Promise<void> {
    if (!isDemoMode) throw new ApiError('Clearing the conversation is not available with the server backend.')
    remove(`mentor:${projectId}`)
  },

  /**
   * Three questions written by the AI service for a skill the built-in bank does not cover.
   * Returns null in demo mode, or if the service cannot provide them.
   */
  async getQuizQuestions(skill: string): Promise<QuizQuestion[] | null> {
    if (isDemoMode) return null
    try {
      const { questions } = await http<{ questions: Omit<QuizQuestion, 'id' | 'skill'>[] }>('/students/quiz-questions', { method: 'POST', body: JSON.stringify({ skill }) })
      const slug = skill.toLowerCase().replace(/[^a-z0-9]+/g, '-')
      return [...questions].sort((a, b) => a.difficulty - b.difficulty).map((question, index) => ({ ...question, difficulty: (index + 1) as Proficiency, id: `ai-${slug}-${index + 1}`, skill }))
    } catch {
      return null
    }
  },

  /** List reports for a project */
  async listReports(projectId: string): Promise<ProjectReport[]> {
    if (isDemoMode) return load<ProjectReport[]>(`reports:${projectId}`, [])
    return http<ProjectReport[]>(`/projects/${projectId}/reports`)
  },

  /** Generate a report for a project */
  async generateReport(projectId: string, kind: ReportKind): Promise<ProjectReport> {
    if (isDemoMode) {
      const reports = load<ProjectReport[]>(`reports:${projectId}`, [])
      const project = readProjects(userId()).find(item => item.id === projectId)
      if (!project) throw new ApiError('Project not found.', 404)
      const run = project.latestRunId ? await api.getPipelineRun(project.latestRunId) : null
      const progress = await api.getMilestoneProgress(projectId)
      if (kind !== 'synopsis' && !run?.results) throw new ApiError('Complete the project analysis before generating this report.', 409)
      const report: ProjectReport = {
        id: newId('rep'),
        projectId,
        kind,
        content: makeProjectReport(kind, project, run?.results ?? null, progress),
        createdAt: new Date().toISOString()
      }
      save(`reports:${projectId}`, [...reports, report])
      return report
    }
    return http<ProjectReport>(`/projects/${projectId}/reports`, { method: 'POST', body: JSON.stringify({ kind }) })
  },

  /** The signed-in student's profile, cached locally so the UI can render instantly. */
  getProfile(): StudentProfile | null {
    const uid = getSession()?.user.id
    return uid ? load<StudentProfile | null>(profileKey(uid), null) : null
  },

  async loadProfile(): Promise<StudentProfile | null> {
    const uid = getSession()?.user.id
    if (!uid) return null
    if (isDemoMode) return api.getProfile()
    try {
      const profile = await http<StudentProfile>('/students/me')
      save(profileKey(uid), profile)
      await auth.updateAccount(uid, { name: profile.name }).catch(() => undefined)
      return profile
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null
      throw error
    }
  },

  /** Creates or updates the profile; the skill assessment is (re)computed on every save. */
  async saveProfile(input: ProfileInput): Promise<StudentProfile> {
    const uid = userId()
    const existing = api.getProfile()
    const now = new Date().toISOString()
    let profile: StudentProfile = {
      ...input,
      id: existing?.id ?? newId('stu'),
      userId: uid,
      assessment: assessSkills(input.skills, input.priorProjects, input.weeklyHours),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    }
    if (!isDemoMode) {
      // The client-side assessment is sent along; the backend may store it or replace it with its own.
      const body = JSON.stringify({ ...input, assessment: profile.assessment })
      profile = existing
        ? await http<StudentProfile>(`/students/${existing.id}`, { method: 'PUT', body })
        : await http<StudentProfile>('/students', { method: 'POST', body })
    }
    save(profileKey(uid), profile)
    // The name at the top of the app and in Settings follows the profile.
    await auth.updateAccount(uid, { name: profile.name }).catch(() => undefined)
    return profile
  },

  async listProjects(): Promise<ProjectIdea[]> {
    const uid = userId()
    const profile = api.getProfile() ?? await api.loadProfile()
    if (isDemoMode || !profile) return readProjects(uid)
    return http<ProjectIdea[]>(`/students/${profile.id}/projects`)
  },

  async getProject(id: string): Promise<ProjectIdea | null> {
    if (isDemoMode) {
      const project = readProjects(userId()).find(p => p.id === id)
      return project ? { ...project, mentorName: demoMentorOf(project.id)?.name ?? null } : null
    }
    return http<ProjectIdea>(`/projects/${id}`).catch(e => { if (e instanceof ApiError && (e.status === 404 || e.status === 403)) return null; throw e })
  },

  async getMilestoneProgress(projectId: string): Promise<MilestoneProgress[]> {
    const uid = userId()
    if (isDemoMode) return load<MilestoneProgress[]>(milestoneKey(uid, projectId), [])
    return http<MilestoneProgress[]>(`/projects/${encodeURIComponent(projectId)}/milestones`)
  },

  async setMilestoneProgress(projectId: string, week: number, status: MilestoneStatus): Promise<MilestoneUpdateResult> {
    const uid = userId()
    if (!isDemoMode) {
      const result = await http<MilestoneUpdateResult>(`/projects/${encodeURIComponent(projectId)}/milestones/${week}`, { method: 'PUT', body: JSON.stringify({ status }) })
      if (result.adjustmentUnavailable && /LLM_API_KEY/i.test(result.adjustmentUnavailable)) {
        const project = await api.getProject(projectId)
        const currentRun = project?.latestRunId ? await api.getPipelineRun(project.latestRunId) : null
        if (currentRun?.results) {
          const progress = await api.getMilestoneProgress(projectId)
          const results = { ...currentRun.results, plan: adjustPlanForProgress(currentRun.results.plan, progress) }
          const adjustmentRun = await http<PipelineRun>(`/projects/${encodeURIComponent(projectId)}/pipeline-runs/demo`, {
            method: 'POST',
            body: JSON.stringify({ results }),
          })
          notifyDataChanged()
          return { progress: result.progress, adjustmentRun }
        }
      }
      notifyDataChanged()
      return result
    }
    const current = load<MilestoneProgress[]>(milestoneKey(uid, projectId), [])
    const previous = current.find(item => item.week === week)
    if (previous?.status === status) return { progress: previous }
    const progress = { week, status, updatedAt: new Date().toISOString() }
    const updatedProgress = [...current.filter(item => item.week !== week), progress].sort((a, b) => a.week - b.week)
    save(milestoneKey(uid, projectId), updatedProgress)
    const project = readProjects(uid).find(item => item.id === projectId)
    if (project) demoNotify(project, 'milestone-update', newId('evt'), `Week ${week} is now ${status}.`, getSession()?.user.name ?? api.getProfile()?.name ?? 'Student')
    if (!project?.latestRunId) return { progress, adjustmentUnavailable: 'Complete an initial project analysis before the planner can adjust your plan.' }
    const run = getDemoRun(project.latestRunId)
    if (!run?.results) return { progress, adjustmentUnavailable: 'Complete an initial project analysis before the planner can adjust your plan.' }
    const adjustedRun: PipelineRun = {
      ...run,
      id: newId('run'),
      status: 'completed',
      createdAt: progress.updatedAt!,
      finishedAt: progress.updatedAt,
      steps: run.steps.map(step => ({
        ...step,
        status: 'completed',
        summary: step.agentId === 'planner' ? 'Plan adjusted to reflect the latest milestone progress.' : step.summary,
      })),
      results: { ...run.results, plan: adjustPlanForProgress(run.results.plan, updatedProgress) },
    }
    storeDemoRun(adjustedRun)
    cacheProject(uid, { ...project, latestRunId: adjustedRun.id })
    notifyDataChanged()
    return { progress, adjustmentRun: adjustedRun }
  },

  /** Submits an idea and starts a local LLM/demo analysis or a configured API pipeline. */
  async submitIdea(idea: NewProjectIdea): Promise<{ project: ProjectIdea; run: PipelineRun }> {
    const uid = userId()
    const profile = api.getProfile()
    if (!profile) throw new ApiError('Please create your profile before submitting an idea.')

    if (!isDemoMode) {
      const project = await http<ProjectIdea>('/projects', { method: 'POST', body: JSON.stringify({ ...idea, studentId: profile.id }) })
      const run = await api.triggerPipeline(project.id)
      const stored = { ...project, latestRunId: run.id }
      cacheProject(uid, stored)
      return { project: stored, run }
    }

    const project: ProjectIdea = { ...idea, id: newId('prj'), studentId: profile.id, createdAt: new Date().toISOString() }
    const run = triggerDemoRun(project)
    const stored = { ...project, latestRunId: run.id }
    cacheProject(uid, stored)
    demoNotify(stored, 'new-project', stored.id, '', getSession()?.user.name ?? profile.name)
    void completeDemoRun(project, profile, run.id)
    return { project: stored, run }
  },

  /** Deletes a project and its pipeline runs. */
  async deleteProject(id: string): Promise<void> {
    const uid = userId()
    if (!isDemoMode) await http<void>(`/projects/${id}`, { method: 'DELETE' })
    else { deleteDemoRuns(id); remove(summaryKey(id)); remove(notesKey(id)) }
    save(projectsKey(uid), readProjects(uid).filter(p => p.id !== id))
    notifyDataChanged()
  },

  /** Triggers a new agent pipeline run for an existing project. */
  async triggerPipeline(projectId: string): Promise<PipelineRun> {
    if (!isDemoMode) {
      const health = await http<{ providerConfigured: boolean }>('/health')
      if (!health.providerConfigured) return triggerBuiltInServerRun(projectId)
      try {
        return await http<PipelineRun>(`/projects/${projectId}/pipeline-runs`, { method: 'POST' })
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 503 || !/LLM_API_KEY/i.test(error.message)) throw error
        return triggerBuiltInServerRun(projectId)
      }
    }
    const uid = userId()
    const profile = api.getProfile()
    if (!profile) throw new ApiError('Please create your profile before submitting an idea.')
    const project = readProjects(uid).find(p => p.id === projectId)
    if (!project) throw new ApiError('Project not found.', 404)
    const run = triggerDemoRun(project)
    cacheProject(uid, { ...project, latestRunId: run.id })
    void completeDemoRun(project, profile, run.id)
    return run
  },

  async triggerDemoPipeline(projectId: string): Promise<PipelineRun> {
    if (isDemoMode) throw new ApiError('The server-backed demo engine is unavailable in browser-only mode.')
    return triggerBuiltInServerRun(projectId)
  },

  async getPipelineRun(runId: string): Promise<PipelineRun | null> {
    if (isDemoMode) {
      const run = getDemoRun(runId)
      if (run && (run.status === 'queued' || run.status === 'running')) {
        const project = readProjects(userId()).find(item => item.id === run.projectId)
        const profile = api.getProfile()
        if (project && profile) void completeDemoRun(project, profile, run.id)
      }
      return run
    }
    return http<PipelineRun>(`/pipeline-runs/${runId}`).catch(e => { if (e instanceof ApiError && e.status === 404) return null; throw e })
  },

  async generateWorkspace(projectId: string): Promise<WorkspaceResult> {
    if (isDemoMode) throw new ApiError('Workspace AI generation requires the configured backend. Project-specific demo diagrams remain available.', 503)
    return http<WorkspaceResult>(`/projects/${encodeURIComponent(projectId)}/workspace`, { method: 'POST' })
  },

  async searchProjectVideos(projectId: string, query: string): Promise<YouTubeVideo[]> {
    if (isDemoMode) throw new ApiError('YouTube API configuration is available only with the backend.', 503)
    return http<{ videos: YouTubeVideo[] }>(`/projects/${encodeURIComponent(projectId)}/youtube?q=${encodeURIComponent(query)}`)
      .then(result => result.videos)
  },

  async searchProjectGallery(projectId: string, query: string): Promise<GalleryImage[]> {
    if (isDemoMode) throw new ApiError('Visual search configuration is available only with the backend.', 503)
    return http<{ images: GalleryImage[] }>(`/projects/${encodeURIComponent(projectId)}/gallery?q=${encodeURIComponent(query)}`)
      .then(result => result.images)
  },

  async cancelPipeline(runId: string): Promise<void> {
    if (isDemoMode) throw new ApiError('Cancellation is available when the server backend is enabled.')
    await http<void>(`/pipeline-runs/${runId}/cancel`, { method: 'POST' })
  },
}

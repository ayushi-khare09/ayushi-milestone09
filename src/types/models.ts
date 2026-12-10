/**
 * Student–project data models shared by the UI, the API client and the demo pipeline.
 * Keep in sync with the backend contract in docs/ARCHITECTURE.md.
 */

export type ISODate = string
export type MilestoneStatus = 'planned' | 'in-progress' | 'half-done' | 'done'
export type MilestoneProgress = { week: number; status: MilestoneStatus; updatedAt?: ISODate }

// ── Accounts ───────────────────────────────────────────────────────────────

/** Students plan and build projects; faculty only monitor them. Accounts made before roles existed are students. */
export type UserRole = 'student' | 'faculty'

export interface User {
  id: string
  name: string
  email: string
  createdAt: ISODate
  role?: UserRole
}

/** Returned by /auth/register and /auth/login; the token is sent as `Authorization: Bearer <token>`. */
export interface AuthSession {
  user: User
  token: string
}

// ── Student & skill assessment ─────────────────────────────────────────────

export type SkillCategory = 'programming' | 'web' | 'data' | 'design' | 'tools'

/** 1 = beginner, 2 = intermediate, 3 = advanced */
export type Proficiency = 1 | 2 | 3

export interface SkillQuizResult {
  correct: number
  total: number
  /** Level demonstrated in the quiz, weighted by question difficulty. */
  level: Proficiency
  takenAt: ISODate
  /** True when the questions asked about experience rather than testing knowledge. */
  selfCheck?: boolean
}

export interface SkillRating {
  skill: string
  category: SkillCategory
  /** Effective level used by the agents: the quiz result when available, otherwise the self-rating. */
  level: Proficiency
  selfLevel: Proficiency
  quiz?: SkillQuizResult
}

export type PriorExperience = 'none' | 'one' | 'several'
/** What the project is for; it shapes the advice in the plan. */
export type ProjectPurpose = 'mini' | 'major' | 'internship' | 'hackathon' | 'learning'
/** Who the student is building with; more people means more hours for the project. */
export type TeamSize = 'solo' | 'pair' | 'small' | 'large'
export type BuilderLevel = 'beginner' | 'intermediate' | 'advanced'

export interface SkillAssessment {
  /** 0–100 readiness score derived from skills, experience and available time. */
  score: number
  level: BuilderLevel
  strengths: string[]
  growthAreas: string[]
  /** Share of skills whose level was verified by the quiz rather than self-rated (0–1). */
  verifiedShare: number
  assessedAt: ISODate
}

export interface StudentProfile {
  id: string
  /** The account this profile belongs to (one profile per user). */
  userId: string
  name: string
  /** Degree and branch in one line (kept for older profiles and the backend contract). */
  course: string
  year: string
  /** College roll / register number, so faculty can tell students with the same name apart. */
  rollNumber?: string
  college?: string
  degree?: string
  branch?: string
  purpose?: ProjectPurpose
  teamSize?: TeamSize
  /** Kinds of project the student is most interested in; the first pre-selects the type on the idea form. */
  interests?: ProjectDomain[]
  skills: SkillRating[]
  priorProjects: PriorExperience
  weeklyHours: number
  assessment: SkillAssessment
  createdAt: ISODate
  updatedAt: ISODate
}

// ── Project ideas ──────────────────────────────────────────────────────────

export type ProjectDomain = 'ai_ml' | 'web' | 'mobile' | 'iot' | 'data' | 'other'

export interface ProjectIdea {
  id: string
  studentId: string
  title: string
  description: string
  domain: ProjectDomain
  /** The student's own project type when domain is 'other', e.g. "Cybersecurity". */
  customDomain?: string
  durationWeeks: number
  createdAt: ISODate
  latestRunId?: string
  /** Student view only: the faculty mentor's name, or null while no faculty member is assigned. */
  mentorName?: string | null
}

export type NewProjectIdea = Pick<ProjectIdea, 'title' | 'description' | 'domain' | 'customDomain' | 'durationWeeks'>

// ── Agent pipeline (modules 2–5) ───────────────────────────────────────────
// The browser pipeline persists execution state and validated report results.

export type AgentId = 'feasibility' | 'scope_tech' | 'planner' | 'risk'
export type StepStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'
export type RunStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'

export interface AgentStep {
  agentId: AgentId
  status: StepStatus
  startedAt?: ISODate
  finishedAt?: ISODate
  /** One-line result shown in the pipeline timeline once the agent completes. */
  summary?: string
  error?: string
}

export interface PipelineRun {
  id: string
  projectId: string
  status: RunStatus
  analysisMode?: 'demo' | 'live'
  steps: AgentStep[]
  createdAt: ISODate
  finishedAt?: ISODate
  /** Filled when the consolidated report passes schema validation. */
  results?: PipelineResults
}

// ── Agent output contracts (designed in Milestone 1, produced in later milestones) ──

export type Severity = 'low' | 'medium' | 'high'

/** Module 2 — Feasibility Analysis Agent */
export interface FeasibilityResult {
  score: number
  verdict: 'Highly Feasible' | 'Feasible with Modifications' | 'Moderately Feasible' | 'Challenging' | 'Not Recommended in Current Form'
  notes: string[]
  technicalFeasibility: { score: number; summary: string }
  skillFeasibility: { score: number; summary: string }
  timeFeasibility: { score: number; summary: string }
  resourceFeasibility: { score: number; summary: string }
  implementationComplexity: 'Low' | 'Moderate' | 'High' | 'Very High'
  requiredPrerequisites: string[]
  technicalChallenges: string[]
  risks: string[]
  recommendations: string[]
  strengths: string[]
  weaknesses: string[]
}

/** Module 3 — Project Scope Definition and Technology Stack Recommendation Agent */
export interface ScopeAndStackResult {
  projectTitle: string
  problemStatement: string
  projectObjectives: string[]
  targetUsers: string
  proposedSolution: string
  functionalRequirements: string[]
  nonFunctionalRequirements: string[]
  coreFeatures: string[]
  optionalAdvancedFeatures: string[]
  mvp: string[]
  projectModules: string[]
  projectBoundaries: string[]
  inScope: string[]
  outOfScope: string[]
  expectedDeliverables: string[]
  successCriteria: string[]
  dependenciesAndAssumptions: string[]
  techStack: { layer: string; choice: string; reason: string; advantages: string[]; limitations: string[]; alternatives: string[]; learningDifficulty: 'Low' | 'Moderate' | 'High'; compatibility: string }[]
  summary: string
}

/** Module 4 — Milestone and Timeline Planning Agent */
export interface MilestonePlanResult {
  projectDurationWeeks: number
  totalWeeks: number
  summary: string
  milestones: {
    week: number
    title: string
    tasks: string[]
    dependencies: string[]
    estimatedHours: number
    deliverables: string[]
    status: 'planned' | 'in-progress' | 'done'
    requiredSkills: string[]
    testingCheckpoint?: string
    riskMitigation?: string
  }[]
}

/** Module 5 — Risk Assessment and Mitigation Agent */
export interface RiskResult {
  risks: { title: string; severity: Severity; mitigation: string }[]
  summary: string
}

export interface PipelineResults {
  feasibility: FeasibilityResult
  scopeAndStack: ScopeAndStackResult
  plan: MilestonePlanResult
  risk: RiskResult
}

export interface WorkspaceResult {
  generationMode?: 'demo' | 'live'
  mindMap: {
    centralTopic: string
    branches: { label: string; detail: string; children: { label: string; detail: string }[] }[]
  }
  architecture: {
    layers: { name: string; technology: string; description: string }[]
    dataFlow: { from: string; to: string; label: string }[]
  }
  learning: {
    roadmap: { week: number; title: string; description: string; resources: string[] }[]
    resources: { title: string; url: string; provider: string; description: string; skillLevel: 'Beginner' | 'Intermediate' | 'Advanced' }[]
  }
}

export interface YouTubeVideo {
  id: string
  title: string
  channelTitle: string
  description: string
  thumbnail?: string
  publishedAt?: string
  url: string
}

export interface GalleryImage {
  id: string
  url: string
  thumb?: string
  alt: string
  source: string
  sourceUrl?: string
  photographer?: string
  photographerUrl?: string
}

// ── Interactive modules (6–7), used after a run completes ──

/** Module 6 — Conversational Mentor Interaction */
export interface MentorMessage {
  id: string
  projectId: string
  role: 'student' | 'mentor'
  text: string
  createdAt: ISODate
  /** Present when this mentor-role message was written by the assigned faculty member. */
  senderName?: string | null
}

/** Module 7 — Documentation and Report Generation */
export interface ProjectReport {
  id: string
  projectId: string
  kind: 'synopsis' | 'methodology' | 'progress' | 'final'
  content: string
  createdAt: ISODate
}

// ── Module 8 — Faculty Monitoring Dashboard ──

/** A short note on where a project stands, written for the supervising faculty member. */
export interface MentorSummary {
  projectId: string
  summary: string
  completed: string[]
  blockers: string[]
  nextSteps: string[]
  /** act: behind or blocked; watch: early warning signs; none: on track. */
  attention: 'none' | 'watch' | 'act'
  attentionReason: string
  /** ai: written by the summary agent; rules: built from check-ins and progress without AI. */
  source: 'ai' | 'rules'
  createdAt: ISODate
  /** Hash of the input the summary was written from; the same input reuses the saved summary. */
  fingerprint?: string
  /** Response flag: nothing changed since the saved summary, so it was returned as it was. */
  unchanged?: boolean
}

/** What a faculty member mentors: project areas and the most projects they take. */
export interface FacultyProfile {
  specializations: ProjectDomain[]
  capacity: number
  /** The faculty member's department, matched with the student's branch. */
  department: string
}

/** A faculty member with their current number of assigned projects. */
export interface FacultyMember extends FacultyProfile {
  id: string
  name: string
  createdAt: ISODate
  load: number
}

/** Feedback a faculty member wrote on a project. The student sees it on the project page. */
export interface FacultyNote {
  id: string
  projectId: string
  authorId: string
  authorName: string
  text: string
  createdAt: ISODate
}

/** One student project as the faculty dashboard sees it. Faculty can only add feedback notes. */
export interface FacultyProjectView {
  project: ProjectIdea
  student: { id: string; name: string; email: string; rollNumber?: string | null; course?: string; year?: string; weeklyHours?: number }
  run: PipelineRun | null
  progress: MilestoneProgress[]
  lastMessageAt: ISODate | null
  lastCheckInAt: ISODate | null
  summary: MentorSummary | null
  /** The faculty mentor of this project, or null while unassigned. */
  mentor?: { id: string; name: string } | null
  /** Detail view only: latest weekly check-ins, newest first, and the recent conversation. */
  checkIns?: MentorMessage[]
  recentMessages?: MentorMessage[]
  /** Detail view only: feedback notes, newest first. */
  notes?: FacultyNote[]
}

export interface FacultyInsight {
  answer: string
  evidence: { projectId: string; fact: string }[]
  recommendations: string[]
  caveats: string[]
  /** Which AI provider and model wrote this answer. Present on every AI-generated insight. */
  source?: { kind: 'ai'; role?: string; provider?: string; model?: string; host?: string }
}

/** Saved for an assigned faculty member when their student creates or updates a project. */
export interface FacultyNotification {
  id: string
  kind: 'new-project' | 'milestone-update' | 'student-doubt'
  detail: string
  projectId: string
  projectTitle: string
  studentId: string
  studentName: string
  createdAt: ISODate
  read: boolean
  readAt?: ISODate | null
}

/** A persisted faculty reply waiting for the student to open their project conversation. */
export interface StudentFacultyNotification {
  id: string
  messageId: string
  projectId: string
  projectTitle: string
  message: string
  facultyName: string
  createdAt: ISODate
  read: boolean
  readAt?: ISODate | null
}

// ── Faculty workspace additions ──

export type FacultyRequestCategory = 'message' | 'doubt' | 'review' | 'approval' | 'update' | 'new-project'
export type FacultyRequestPriority = 'high' | 'medium' | 'low'

export interface FacultyRequest {
  id: string
  projectId: string
  studentId: string
  studentName: string
  projectTitle: string
  category: FacultyRequestCategory
  message: string
  priority: FacultyRequestPriority
  createdAt: ISODate
  read: boolean
  dismissed: boolean
}

export type DoubtSessionStatus = 'pending' | 'accepted' | 'completed' | 'rejected'

export interface DoubtSession {
  id: string
  projectId: string
  studentId: string
  studentName: string
  projectTitle: string
  topic: string
  requestedAt: ISODate
  scheduledAt?: ISODate
  status: DoubtSessionStatus
  notes?: string
}

export type ReviewDecision = 'pending' | 'approved' | 'rejected' | 'changes-requested'

export interface FacultyReview {
  id: string
  projectId: string
  kind: ProjectReport['kind']
  decision: ReviewDecision
  comments: string
  updatedAt: ISODate
}

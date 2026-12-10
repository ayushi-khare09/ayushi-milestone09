import { DatabaseSync } from 'node:sqlite'
import { createHash, createHmac, randomBytes, randomUUID, scrypt as scryptCb, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { mkdirSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const scrypt = promisify(scryptCb)
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const configuredDbPath = process.env.DB_PATH ?? 'server/data/projectmentor.sqlite'
export const databasePath = isAbsolute(configuredDbPath) ? configuredDbPath : resolve(projectRoot, configuredDbPath)
mkdirSync(dirname(databasePath), { recursive: true })
export const db = new DatabaseSync(databasePath)

db.exec(`PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, created_at TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'student' CHECK(role IN ('student','faculty')));
CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS profiles(id TEXT PRIMARY KEY, user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY, student_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE, data TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, status TEXT NOT NULL, data TEXT NOT NULL, cancel_requested INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS milestone_progress(project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, week INTEGER NOT NULL, status TEXT NOT NULL CHECK(status IN ('planned','in-progress','half-done','done')), updated_at TEXT NOT NULL, PRIMARY KEY(project_id,week));
CREATE TABLE IF NOT EXISTS mentor_messages(id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, role TEXT NOT NULL CHECK(role IN ('student','mentor')), text TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS reports(id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, kind TEXT NOT NULL CHECK(kind IN ('synopsis','methodology','progress','final')), content TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS mentor_summaries(project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE, data TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS faculty_profiles(user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, specializations TEXT NOT NULL DEFAULT '[]', capacity INTEGER NOT NULL DEFAULT 50 CHECK(capacity BETWEEN 1 AND 50));
CREATE TABLE IF NOT EXISTS project_mentors(project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE, faculty_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, method TEXT NOT NULL CHECK(method IN ('auto','manual')), assigned_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS faculty_notes(id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, faculty_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, text TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS password_resets(id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, token_hash TEXT NOT NULL UNIQUE, expires_at INTEGER NOT NULL, used_at INTEGER, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS faculty_notifications(id TEXT PRIMARY KEY, faculty_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, kind TEXT NOT NULL, event_key TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, read_at TEXT, UNIQUE(faculty_id, event_key));
CREATE TABLE IF NOT EXISTS student_notifications(id TEXT PRIMARY KEY, student_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, message_id TEXT NOT NULL UNIQUE REFERENCES mentor_messages(id) ON DELETE CASCADE, faculty_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, created_at TEXT NOT NULL, read_at TEXT);
CREATE INDEX IF NOT EXISTS ix_faculty_notifications_faculty ON faculty_notifications(faculty_id, created_at);
CREATE INDEX IF NOT EXISTS ix_student_notifications_student ON student_notifications(student_id, created_at);
CREATE INDEX IF NOT EXISTS ix_projects_student ON projects(student_id);
CREATE INDEX IF NOT EXISTS ix_runs_project ON runs(project_id);
CREATE INDEX IF NOT EXISTS ix_mentor_messages_project ON mentor_messages(project_id, created_at);
CREATE INDEX IF NOT EXISTS ix_reports_project ON reports(project_id, created_at);`)

const notificationColumns = db.prepare('PRAGMA table_info(faculty_notifications)').all().map(column => column.name)
if (!notificationColumns.includes('event_key')) {
  db.exec(`PRAGMA foreign_keys=OFF;
    BEGIN IMMEDIATE;
    CREATE TABLE faculty_notifications_v2(
      id TEXT PRIMARY KEY,
      faculty_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      event_key TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      read_at TEXT,
      UNIQUE(faculty_id,event_key)
    );
    INSERT INTO faculty_notifications_v2(id,faculty_id,project_id,kind,event_key,detail,created_at,read_at)
      SELECT id,faculty_id,project_id,kind,kind||':'||project_id,'',created_at,read_at FROM faculty_notifications;
    DROP TABLE faculty_notifications;
    ALTER TABLE faculty_notifications_v2 RENAME TO faculty_notifications;
    CREATE INDEX IF NOT EXISTS ix_faculty_notifications_faculty ON faculty_notifications(faculty_id, created_at);
    COMMIT;
    PRAGMA foreign_keys=ON;`)
}

const reportsSchema = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='reports'").get()?.sql ?? ''
if (!reportsSchema.includes("'methodology'")) {
  db.exec(`PRAGMA foreign_keys=OFF;
    BEGIN IMMEDIATE;
    CREATE TABLE reports_v2(
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK(kind IN ('synopsis','methodology','progress','final')),
      content TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    INSERT INTO reports_v2(id,project_id,kind,content,created_at)
      SELECT id,project_id,kind,content,created_at FROM reports;
    DROP TABLE reports;
    ALTER TABLE reports_v2 RENAME TO reports;
    CREATE INDEX IF NOT EXISTS ix_reports_project ON reports(project_id, created_at);
    COMMIT;
    PRAGMA foreign_keys=ON;`)
}

// Databases created before faculty accounts existed get the role column; every old account is a student.
const userColumns = db.prepare('PRAGMA table_info(users)').all().map((column) => column.name)
if (!userColumns.includes('role')) db.exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'student' CHECK(role IN ('student','faculty'))")

// Databases from before departments existed get the column; old faculty ask to set it on their dashboard.
const facultyColumns = db.prepare('PRAGMA table_info(faculty_profiles)').all().map((column) => column.name)
if (!facultyColumns.includes('department')) db.exec("ALTER TABLE faculty_profiles ADD COLUMN department TEXT NOT NULL DEFAULT ''")
const facultyProfileSchema = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='faculty_profiles'").get()?.sql ?? ''
if (!facultyProfileSchema.includes('CHECK(capacity BETWEEN 1 AND 50)')) {
  db.exec(`PRAGMA foreign_keys=OFF;
    BEGIN IMMEDIATE;
    CREATE TABLE faculty_profiles_v2(
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      specializations TEXT NOT NULL DEFAULT '[]',
      capacity INTEGER NOT NULL DEFAULT 50 CHECK(capacity BETWEEN 1 AND 50),
      department TEXT NOT NULL DEFAULT ''
    );
    INSERT INTO faculty_profiles_v2(user_id,specializations,capacity,department)
      SELECT user_id,specializations,MIN(50,MAX(1,capacity)),department FROM faculty_profiles;
    DROP TABLE faculty_profiles;
    ALTER TABLE faculty_profiles_v2 RENAME TO faculty_profiles;
    COMMIT;
    PRAGMA foreign_keys=ON;`)
}

const now = () => new Date().toISOString()
const id = (prefix) => `${prefix}_${randomBytes(16).toString('hex')}`
function withImmediateTransaction(operation) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = operation()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
const tokenSecret = process.env.JWT_SECRET
if (!tokenSecret) throw new Error('Set JWT_SECRET in the backend .env before starting the server.')
const secret = tokenSecret
const b64 = (value) => Buffer.from(value).toString('base64url')

async function hashPassword(password, salt = randomBytes(16).toString('hex')) {
  const derived = await scrypt(password, salt, 64)
  return `${salt}:${Buffer.from(derived).toString('hex')}`
}
async function verifyPassword(password, stored) {
  const [salt, digest] = stored.split(':')
  const candidate = Buffer.from((await hashPassword(password, salt)).split(':')[1], 'hex')
  const expected = Buffer.from(digest, 'hex')
  return candidate.length === expected.length && timingSafeEqual(candidate, expected)
}

export async function register({ name, email, password, role = 'student' }) {
  const normalized = email.trim().toLowerCase()
  const user = { id: id('usr'), name: name.trim(), email: normalized, createdAt: now(), role }
  try { db.prepare('INSERT INTO users(id, name, email, password_hash, created_at, role) VALUES (?, ?, ?, ?, ?, ?)').run(user.id, user.name, user.email, await hashPassword(password), user.createdAt, user.role) }
  catch (error) { if (String(error).includes('UNIQUE')) throw Object.assign(new Error('An account with this email already exists.'), { status: 409 }); throw error }
  return createSession(user)
}

export async function login({ email, password }) {
  const row = db.prepare('SELECT * FROM users WHERE email = ?').get(email.trim().toLowerCase())
  if (!row || !(await verifyPassword(password, row.password_hash))) throw Object.assign(new Error('Email or password is incorrect.'), { status: 401 })
  return createSession({ id: row.id, name: row.name, email: row.email, createdAt: row.created_at, role: row.role })
}

function createSession(user) {
  const sessionId = id('ses')
  const exp = Math.floor(Date.now() / 1000) + 7 * 24 * 60 * 60
  db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(sessionId, user.id, exp)
  const header = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
  const payload = b64(JSON.stringify({ sub: user.id, sid: sessionId, exp }))
  const unsigned = `${header}.${payload}`
  const signature = createHmac('sha256', secret).update(unsigned).digest('base64url')
  return { user, token: `${unsigned}.${signature}` }
}

export function authenticate(request) {
  const token = request.headers.authorization?.match(/^Bearer (.+)$/i)?.[1]
  if (!token) throw Object.assign(new Error('Please sign in to continue.'), { status: 401 })
  try {
    const [header, payload, signature] = token.split('.')
    const unsigned = `${header}.${payload}`
    const expected = createHmac('sha256', secret).update(unsigned).digest()
    const actual = Buffer.from(signature, 'base64url')
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new Error('signature')
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString())
    const session = db.prepare('SELECT * FROM sessions WHERE id=? AND user_id=?').get(claims.sid, claims.sub)
    const user = db.prepare('SELECT id,name,email,created_at AS createdAt,role FROM users WHERE id=?').get(claims.sub)
    if (!session || !user || session.expires_at < Date.now() / 1000 || claims.exp < Date.now() / 1000) throw new Error('expired')
    return user
  } catch { throw Object.assign(new Error('Your session is invalid or expired. Please sign in again.'), { status: 401 }) }
}

export function logout(request) {
  const token = request.headers.authorization?.match(/^Bearer (.+)$/i)?.[1]
  if (token) { try { const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()); db.prepare('DELETE FROM sessions WHERE id=?').run(claims.sid) } catch {} }
}

export function saveProfile(user, data) {
  const prior = db.prepare('SELECT id,data FROM profiles WHERE user_id=?').get(user.id)
  const profile = { ...data, id: prior?.id ?? id('stu'), userId: user.id, createdAt: prior ? JSON.parse(prior.data).createdAt : now(), updatedAt: now() }
  db.prepare('INSERT INTO profiles(id,user_id,data) VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET data=excluded.data').run(profile.id, user.id, JSON.stringify(profile))
  return profile
}
export function getProfile(user) { const row = db.prepare('SELECT data FROM profiles WHERE user_id=?').get(user.id); return row ? JSON.parse(row.data) : null }
export function ownsProfile(user, studentId) { return db.prepare('SELECT id FROM profiles WHERE id=? AND user_id=?').get(studentId, user.id) }
export function createProject(data) {
  return withImmediateTransaction(() => {
    const project = { ...data, id: id('prj'), createdAt: now() }
    db.prepare('INSERT INTO projects VALUES(?,?,?,?)').run(project.id, project.studentId, JSON.stringify(project), project.createdAt)
    assignMentorLocked(project)
    notifyNewProject(project)
    return project
  })
}
export function getProject(user, projectId) { const row = db.prepare('SELECT p.data FROM projects p JOIN profiles s ON s.id=p.student_id WHERE p.id=? AND s.user_id=?').get(projectId,user.id); return row ? JSON.parse(row.data) : null }
/** The student's own project with the name of its faculty mentor, for the project page. */
export function getProjectWithMentor(user, projectId) { const project = getProject(user, projectId); return project ? { ...project, mentorName: getMentor(projectId)?.name ?? null } : null }
export function getMilestoneProgress(user, projectId) {
  return db.prepare('SELECT mp.week,mp.status,mp.updated_at AS updatedAt FROM milestone_progress mp JOIN projects p ON p.id=mp.project_id JOIN profiles s ON s.id=p.student_id WHERE mp.project_id=? AND s.user_id=? ORDER BY mp.week').all(projectId,user.id)
}
export function setMilestoneProgress(user, projectId, week, status) {
  return withImmediateTransaction(() => {
    const previous = db.prepare('SELECT status FROM milestone_progress WHERE project_id=? AND week=?').get(projectId, week)?.status
    const updatedAt = now()
    db.prepare(`INSERT INTO milestone_progress(project_id,week,status,updated_at) VALUES(?,?,?,?)
      ON CONFLICT(project_id,week) DO UPDATE SET status=excluded.status,updated_at=excluded.updated_at`).run(projectId,week,status,updatedAt)
    if (previous !== status) notifyFacultyEvent(projectId, 'milestone-update', randomUUID(), `Week ${week} is now ${status}.`, updatedAt)
    return { week, status, updatedAt }
  })
}
export function setLatestRun(projectId, runId) { const row=db.prepare('SELECT data FROM projects WHERE id=?').get(projectId); if(row){const project=JSON.parse(row.data);project.latestRunId=runId;db.prepare('UPDATE projects SET data=? WHERE id=?').run(JSON.stringify(project),projectId)} }
/** Point at a new blueprint only after it completed, and never let an older concurrent run replace a newer result. */
export function setLatestRunIfNewest(projectId, runId) {
  const projectRow = db.prepare('SELECT data FROM projects WHERE id=?').get(projectId)
  const candidate = db.prepare('SELECT created_at AS createdAt,status,data FROM runs WHERE id=? AND project_id=?').get(runId, projectId)
  if (!projectRow || !candidate || candidate.status !== 'completed' || !JSON.parse(candidate.data).results) return false
  const project = JSON.parse(projectRow.data)
  const current = project.latestRunId ? db.prepare('SELECT created_at AS createdAt FROM runs WHERE id=? AND project_id=?').get(project.latestRunId, projectId) : null
  if (current && current.createdAt > candidate.createdAt) return false
  project.latestRunId = runId
  db.prepare('UPDATE projects SET data=? WHERE id=?').run(JSON.stringify(project), projectId)
  return true
}
export function listProjects(user, studentId) { return db.prepare('SELECT p.data FROM projects p JOIN profiles s ON s.id=p.student_id WHERE s.user_id=? AND s.id=? ORDER BY p.created_at DESC').all(user.id,studentId).map(row=>JSON.parse(row.data)) }
export function saveRun(run) { db.prepare('INSERT INTO runs(id,project_id,status,data,created_at) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,data=excluded.data').run(run.id,run.projectId,run.status,JSON.stringify(run),run.createdAt); }
export function getRun(user, runId) { const row=db.prepare('SELECT r.data FROM runs r JOIN projects p ON p.id=r.project_id JOIN profiles s ON s.id=p.student_id WHERE r.id=? AND s.user_id=?').get(runId,user.id); return row?JSON.parse(row.data):null }
export function requestCancel(user, runId) { return db.prepare('UPDATE runs SET cancel_requested=1 WHERE id=? AND project_id IN (SELECT p.id FROM projects p JOIN profiles s ON s.id=p.student_id WHERE s.user_id=?) AND status IN (\'queued\',\'running\')').run(runId,user.id).changes>0 }
/** Runs still queued or running when the server starts were interrupted by a restart: mark them failed so the student can retry. */
export function failInterruptedRuns() {
  const rows = db.prepare("SELECT data FROM runs WHERE status IN ('queued','running')").all()
  for (const row of rows) {
    const run = JSON.parse(row.data)
    const finishedAt = now()
    const error = 'The server restarted before this analysis finished. Start the analysis again.'
    run.steps = (run.steps ?? []).map(step => step.status === 'queued' || step.status === 'running' ? { ...step, status: 'failed', finishedAt, error } : step)
    saveRun({ ...run, status: 'failed', finishedAt, error })
  }
  return rows.length
}
export function isCancelled(runId) { return Boolean(db.prepare('SELECT cancel_requested FROM runs WHERE id=?').get(runId)?.cancel_requested) }
export function deleteProject(user, projectId) { return db.prepare('DELETE FROM projects WHERE id=? AND student_id IN (SELECT id FROM profiles WHERE user_id=?)').run(projectId,user.id).changes>0 }

export function saveMentorMessage(user, projectId, role, text) {
  const project = getProject(user, projectId)
  if (!project) throw Object.assign(new Error('Project not found.'), { status: 404 })
  return withImmediateTransaction(() => {
    const message = { id: id('msg'), projectId, role, text, createdAt: now() }
    db.prepare('INSERT INTO mentor_messages(id, project_id, role, text, created_at) VALUES(?, ?, ?, ?, ?)')
      .run(message.id, message.projectId, message.role, message.text, message.createdAt)
    if (role === 'student') notifyFacultyEvent(projectId, 'student-doubt', message.id, text, message.createdAt)
    return message
  })
}

export function saveFacultyMentorMessage(projectId, faculty, text) {
  return withImmediateTransaction(() => {
    const project = db.prepare('SELECT student_id AS studentId FROM projects WHERE id=?').get(projectId)
    if (!project) throw Object.assign(new Error('Project not found.'), { status: 404 })
    if (getMentor(projectId)?.id !== faculty.id) throw Object.assign(new Error('Only the assigned faculty mentor can message this student.'), { status: 403 })
    const message = { id: id('msg'), projectId, role: 'mentor', text, createdAt: now(), senderName: faculty.name }
    db.prepare('INSERT INTO mentor_messages(id, project_id, role, text, created_at) VALUES(?, ?, ?, ?, ?)')
      .run(message.id, message.projectId, message.role, message.text, message.createdAt)
    db.prepare('INSERT INTO student_notifications(id,student_id,project_id,message_id,faculty_id,created_at) VALUES(?,?,?,?,?,?)')
      .run(id('snt'), project.studentId, projectId, message.id, faculty.id, message.createdAt)
    return message
  })
}

export function getMentorMessages(user, projectId) {
  const project = getProject(user, projectId)
  if (!project) throw Object.assign(new Error('Project not found.'), { status: 404 })
  return db.prepare(`SELECT m.id, m.project_id AS projectId, m.role, m.text, m.created_at AS createdAt, f.name AS senderName
    FROM mentor_messages m LEFT JOIN student_notifications n ON n.message_id=m.id
    LEFT JOIN users f ON f.id=n.faculty_id WHERE m.project_id=? ORDER BY m.created_at ASC`)
    .all(projectId)
}

export function listStudentNotifications(user, limit = 50) {
  return db.prepare(`SELECT n.id, n.message_id AS messageId, n.project_id AS projectId, n.created_at AS createdAt,
      n.read_at AS readAt, m.text AS message, f.name AS facultyName, p.data AS project
    FROM student_notifications n JOIN profiles s ON s.id=n.student_id JOIN projects p ON p.id=n.project_id
    JOIN mentor_messages m ON m.id=n.message_id JOIN users f ON f.id=n.faculty_id
    WHERE s.user_id=? ORDER BY n.created_at DESC, n.rowid DESC LIMIT ?`).all(user.id, limit)
    .map(row => ({
      id: row.id, messageId: row.messageId, projectId: row.projectId, projectTitle: JSON.parse(row.project).title,
      message: row.message, facultyName: row.facultyName, createdAt: row.createdAt,
      read: Boolean(row.readAt), readAt: row.readAt ?? null,
    }))
}

export function markStudentNotificationRead(user, notificationId) {
  const found = db.prepare(`SELECT n.id FROM student_notifications n JOIN profiles s ON s.id=n.student_id
    WHERE n.id=? AND s.user_id=?`).get(notificationId, user.id)
  if (!found) return false
  db.prepare('UPDATE student_notifications SET read_at=COALESCE(read_at, ?) WHERE id=?').run(now(), notificationId)
  return true
}

export function saveReport(user, projectId, kind, content) {
  const project = getProject(user, projectId)
  if (!project) throw Object.assign(new Error('Project not found.'), { status: 404 })
  const report = { id: id('rep'), projectId, kind, content, createdAt: now() }
  db.prepare('INSERT INTO reports(id, project_id, kind, content, created_at) VALUES(?, ?, ?, ?, ?)')
    .run(report.id, report.projectId, report.kind, report.content, report.createdAt)
  return report
}

export function listReports(user, projectId) {
  const project = getProject(user, projectId)
  if (!project) throw Object.assign(new Error('Project not found.'), { status: 404 })
  return db.prepare('SELECT id, project_id AS projectId, kind, content, created_at AS createdAt FROM reports WHERE project_id = ? ORDER BY created_at DESC')
    .all(projectId)
}

export function listFacultyReports(projectId) {
  if (!db.prepare('SELECT id FROM projects WHERE id=?').get(projectId)) throw Object.assign(new Error('Project not found.'), { status: 404 })
  return db.prepare('SELECT id, project_id AS projectId, kind, content, created_at AS createdAt FROM reports WHERE project_id = ? ORDER BY created_at DESC')
    .all(projectId)
}

export function getReport(user, reportId) {
  const row = db.prepare(`SELECT r.id, r.project_id AS projectId, r.kind, r.content, r.created_at AS createdAt
    FROM reports r
    JOIN projects p ON p.id = r.project_id
    JOIN profiles s ON s.id = p.student_id
    WHERE r.id = ? AND s.user_id = ?`).get(reportId, user.id)
  return row ?? null
}

// ── Faculty monitoring: read-only views across every student. Callers must check the faculty role first. ──
const parse = (row) => (row ? JSON.parse(row.data) : null)

function facultyProjectRow(row) {
  const project = JSON.parse(row.data)
  const run = project.latestRunId ? parse(db.prepare('SELECT data FROM runs WHERE id=?').get(project.latestRunId)) : null
  const progress = db.prepare('SELECT week,status,updated_at AS updatedAt FROM milestone_progress WHERE project_id=? ORDER BY week').all(project.id)
  const lastMessage = db.prepare("SELECT created_at AS createdAt FROM mentor_messages WHERE project_id=? AND role='student' ORDER BY created_at DESC LIMIT 1").get(project.id)
  const lastCheckIn = db.prepare("SELECT created_at AS createdAt FROM mentor_messages WHERE project_id=? AND role='student' AND text LIKE 'Weekly check-in%' ORDER BY created_at DESC LIMIT 1").get(project.id)
  const profile = JSON.parse(row.profile)
  return {
    project,
    student: { id: profile.id, name: row.name || profile.name, email: row.email, rollNumber: profile.rollNumber ?? null, course: profile.course, year: profile.year, weeklyHours: profile.weeklyHours },
    run,
    progress,
    lastMessageAt: lastMessage?.createdAt ?? null,
    lastCheckInAt: lastCheckIn?.createdAt ?? null,
    summary: getMentorSummary(project.id),
    mentor: getMentor(project.id),
  }
}

const FACULTY_PROJECTS = `SELECT p.data, s.data AS profile, u.name, u.email FROM projects p
  JOIN profiles s ON s.id = p.student_id JOIN users u ON u.id = s.user_id`

export function listAllProjects() {
  return db.prepare(`${FACULTY_PROJECTS} ORDER BY p.created_at DESC`).all().map(facultyProjectRow)
}

export function getAnyProject(projectId) {
  const row = db.prepare(`${FACULTY_PROJECTS} WHERE p.id = ?`).get(projectId)
  if (!row) return null
  const detail = facultyProjectRow(row)
  detail.checkIns = db.prepare("SELECT id, project_id AS projectId, role, text, created_at AS createdAt FROM mentor_messages WHERE project_id=? AND role='student' AND text LIKE 'Weekly check-in%' ORDER BY created_at DESC LIMIT 8").all(projectId)
  detail.notes = listFacultyNotes(projectId)
  detail.recentMessages = db.prepare('SELECT id, project_id AS projectId, role, text, created_at AS createdAt FROM mentor_messages WHERE project_id=? ORDER BY created_at DESC LIMIT 12').all(projectId).reverse()
  return detail
}

export function getMentorSummary(projectId) {
  return parse(db.prepare('SELECT data FROM mentor_summaries WHERE project_id=?').get(projectId))
}

export function saveMentorSummary(projectId, summary) {
  const stored = { ...summary, projectId, createdAt: now() }
  db.prepare('INSERT INTO mentor_summaries(project_id,data,created_at) VALUES(?,?,?) ON CONFLICT(project_id) DO UPDATE SET data=excluded.data,created_at=excluded.created_at')
    .run(projectId, JSON.stringify(stored), stored.createdAt)
  return stored
}

// ── Faculty feedback: short notes a faculty member writes on a project; the student reads them. ──
export function listFacultyNotes(projectId) {
  return db.prepare('SELECT n.id, n.project_id AS projectId, n.faculty_id AS authorId, u.name AS authorName, n.text, n.created_at AS createdAt FROM faculty_notes n JOIN users u ON u.id = n.faculty_id WHERE n.project_id=? ORDER BY n.created_at DESC, n.rowid DESC').all(projectId)
}

export function addFacultyNote(projectId, faculty, text) {
  const note = { id: id('note'), projectId, authorId: faculty.id, authorName: faculty.name, text, createdAt: now() }
  db.prepare('INSERT INTO faculty_notes(id,project_id,faculty_id,text,created_at) VALUES(?,?,?,?,?)').run(note.id, projectId, faculty.id, text, note.createdAt)
  return note
}

/** Only the faculty member who wrote a note can delete it. */
export function deleteFacultyNote(projectId, noteId, facultyId) {
  return db.prepare('DELETE FROM faculty_notes WHERE id=? AND project_id=? AND faculty_id=?').run(noteId, projectId, facultyId).changes > 0
}

// ── Faculty mentors: each project gets one faculty mentor, matched by specialization with an equal load. ──
// The same rules as pickMentor() in src/lib/mentorAssignment.ts.
export const DEFAULT_CAPACITY = 50

export function facultyMembers() {
  return db.prepare(`SELECT u.id, u.name, u.created_at AS createdAt, COALESCE(f.specializations,'[]') AS specializations, COALESCE(f.capacity,${DEFAULT_CAPACITY}) AS capacity, COALESCE(f.department,'') AS department,
    (SELECT COUNT(DISTINCT p.student_id) FROM project_mentors m JOIN projects p ON p.id=m.project_id WHERE m.faculty_id=u.id) AS load
    FROM users u LEFT JOIN faculty_profiles f ON f.user_id=u.id WHERE u.role='faculty' ORDER BY u.created_at`).all()
    .map(row => ({ id: row.id, name: row.name, createdAt: row.createdAt, specializations: JSON.parse(row.specializations), capacity: Number(row.capacity), department: row.department, load: Number(row.load) }))
}

export function getFacultyProfile(userId) {
  return facultyMembers().find(member => member.id === userId) ?? null
}

export function saveFacultyProfile(userId, { specializations, capacity = DEFAULT_CAPACITY, department = '' }) {
  db.prepare('INSERT INTO faculty_profiles(user_id,specializations,capacity,department) VALUES(?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET specializations=excluded.specializations,capacity=excluded.capacity,department=excluded.department')
    .run(userId, JSON.stringify(specializations), capacity, department)
  return getFacultyProfile(userId)
}

const normalDepartment = (value) => String(value ?? '').trim().toLowerCase()
const sameDepartment = (a, b) => normalDepartment(a) !== '' && normalDepartment(a) === normalDepartment(b)

/** Same rule as pickMentor() in the frontend: same department + area, then same department. Nobody fits: null. */
export function pickMentor(faculty, domain, department) {
  const open = faculty.filter(item => item.load < item.capacity)
  const area = (item) => item.specializations.includes(domain)
  const home = open.filter(item => sameDepartment(item.department, department))
  const pool = [home.filter(area), home].find(group => group.length) ?? []
  if (!pool.length) return null
  return pool.reduce((best, item) => item.load < best.load || (item.load === best.load && item.createdAt < best.createdAt) ? item : best)
}

export function getMentor(projectId) {
  return db.prepare('SELECT u.id, u.name FROM project_mentors m JOIN users u ON u.id=m.faculty_id WHERE m.project_id=?').get(projectId) ?? null
}

function setMentorLocked(projectId, facultyId, method = 'manual') {
  const project = db.prepare('SELECT id,student_id AS studentId FROM projects WHERE id=?').get(projectId)
  if (!project) throw Object.assign(new Error('Project not found.'), { status: 404 })
  const target = getFacultyProfile(facultyId)
  if (!target) throw Object.assign(new Error('Faculty member not found.'), { status: 404 })
  const current = getMentor(projectId)
  const alreadySupervisesStudent = db.prepare(`SELECT 1 FROM project_mentors m JOIN projects p ON p.id=m.project_id
    WHERE m.faculty_id=? AND p.student_id=? AND p.id<>? LIMIT 1`).get(facultyId, project.studentId, projectId)
  if (current?.id !== facultyId && !alreadySupervisesStudent && target.load >= target.capacity) throw Object.assign(new Error('This faculty member has reached their student capacity.'), { status: 409 })
  db.prepare('INSERT INTO project_mentors(project_id,faculty_id,method,assigned_at) VALUES(?,?,?,?) ON CONFLICT(project_id) DO UPDATE SET faculty_id=excluded.faculty_id,method=excluded.method,assigned_at=excluded.assigned_at')
    .run(projectId, facultyId, method, now())
  return getMentor(projectId)
}

export function setMentor(projectId, facultyId, method = 'manual') {
  return withImmediateTransaction(() => setMentorLocked(projectId, facultyId, method))
}

function assignMentorLocked(project) {
  const current = getMentor(project.id)
  if (current) return current
  const row = db.prepare('SELECT data FROM profiles WHERE id=?').get(project.studentId)
  const profile = row ? JSON.parse(row.data) : null
  const alreadySupervisesStudent = new Set(db.prepare(`SELECT DISTINCT m.faculty_id AS facultyId FROM project_mentors m
    JOIN projects p ON p.id=m.project_id WHERE p.student_id=?`).all(project.studentId).map(item => item.facultyId))
  const candidates = facultyMembers().map(member => alreadySupervisesStudent.has(member.id) ? { ...member, load: member.load - 1 } : member)
  const mentor = pickMentor(candidates, project.domain, profile?.branch || profile?.course)
  return mentor ? setMentorLocked(project.id, mentor.id, 'auto') : null
}

/** Gives a project without a mentor to the best faculty member. Returns the mentor, or null when there is no faculty. */
export function assignMentor(project) {
  return withImmediateTransaction(() => assignMentorLocked(project))
}

/** Assigns every project that has no mentor yet, oldest first (for example after a faculty member signs up). */
export function assignUnassigned() {
  const rows = db.prepare('SELECT p.data FROM projects p LEFT JOIN project_mentors m ON m.project_id=p.id WHERE m.project_id IS NULL ORDER BY p.created_at').all()
  let assigned = 0
  for (const row of rows) if (assignMentor(JSON.parse(row.data))) assigned += 1
  return assigned
}

// ── Password recovery: single-use, time-limited links. Only a hash of each token is stored. ──
export const RESET_TOKEN_MINUTES = 30
const hashToken = (token) => createHash('sha256').update(token).digest('hex')

/** Starts a password reset for this email. Returns null when no account uses it (the caller must not reveal that). */
export function createPasswordReset(email) {
  const user = db.prepare('SELECT id,name,email FROM users WHERE email=?').get(String(email).trim().toLowerCase())
  if (!user) return null
  // A new request replaces any earlier link that was not used.
  db.prepare('DELETE FROM password_resets WHERE user_id=? AND used_at IS NULL').run(user.id)
  db.prepare('DELETE FROM password_resets WHERE expires_at < ?').run(Math.floor(Date.now() / 1000) - 24 * 60 * 60)
  const token = randomBytes(32).toString('base64url')
  const expiresAt = Math.floor(Date.now() / 1000) + RESET_TOKEN_MINUTES * 60
  db.prepare('INSERT INTO password_resets(id,user_id,token_hash,expires_at,created_at) VALUES(?,?,?,?,?)').run(id('rst'), user.id, hashToken(token), expiresAt, now())
  return { user, token, expiresAt }
}

/** Sets a new password with a reset token. The token works once; every open session of the account is signed out. */
export async function resetPasswordWithToken(token, password) {
  const invalid = () => Object.assign(new Error('This reset link is invalid or has expired. Request a new one.'), { status: 400 })
  const tokenHash = hashToken(String(token))
  const row = db.prepare('SELECT user_id AS userId FROM password_resets WHERE token_hash=? AND used_at IS NULL AND expires_at > ?').get(tokenHash, Math.floor(Date.now() / 1000))
  if (!row) throw invalid()
  const passwordHash = await hashPassword(password)
  // Claim the token first, so two requests with the same link cannot both succeed.
  const claimed = db.prepare('UPDATE password_resets SET used_at=? WHERE token_hash=? AND used_at IS NULL AND expires_at > ?').run(Math.floor(Date.now() / 1000), tokenHash, Math.floor(Date.now() / 1000)).changes
  if (claimed !== 1) throw invalid()
  db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(passwordHash, row.userId)
  db.prepare('DELETE FROM sessions WHERE user_id=?').run(row.userId)
  return db.prepare('SELECT id,email,role FROM users WHERE id=?').get(row.userId)
}

// ── Faculty notifications: one row per faculty member and source event, kept until the project is deleted. ──

function notifyFacultyEvent(projectId, kind, eventId, detail, createdAt = now()) {
  const mentor = getMentor(projectId)
  if (!mentor) return false
  const eventKey = `${kind}:${eventId}`
  return db.prepare('INSERT OR IGNORE INTO faculty_notifications(id,faculty_id,project_id,kind,event_key,detail,created_at) VALUES(?,?,?,?,?,?,?)')
    .run(id('ntf'), mentor.id, projectId, kind, eventKey, detail, createdAt).changes > 0
}

/**
 * Called when a student creates a project. Only its assigned mentor is notified.
 * The event key prevents duplicate delivery for the same project event.
 */
export function notifyNewProject(project) {
  return notifyFacultyEvent(project.id, 'new-project', project.id, '', project.createdAt ?? now())
}

export function listFacultyNotifications(facultyId, limit = 50) {
  return db.prepare(`SELECT n.id, n.kind, n.detail, n.project_id AS projectId, n.created_at AS createdAt, n.read_at AS readAt,
      p.data AS project, s.id AS studentId, s.data AS profile, u.name AS studentName
    FROM faculty_notifications n
    JOIN projects p ON p.id = n.project_id JOIN project_mentors m ON m.project_id = n.project_id AND m.faculty_id = n.faculty_id
    JOIN profiles s ON s.id = p.student_id JOIN users u ON u.id = s.user_id
    WHERE n.faculty_id = ? ORDER BY n.created_at DESC, n.rowid DESC LIMIT ?`).all(facultyId, limit)
    .map(row => ({ id: row.id, kind: row.kind, detail: row.detail, projectId: row.projectId, projectTitle: JSON.parse(row.project).title, studentId: row.studentId, studentName: row.studentName || JSON.parse(row.profile).name, createdAt: row.createdAt, read: Boolean(row.readAt), readAt: row.readAt ?? null }))
}

/** Marks one notification read. Only its own recipient can do that. */
export function markFacultyNotificationRead(facultyId, notificationId) {
  const found = db.prepare('SELECT id FROM faculty_notifications WHERE id=? AND faculty_id=?').get(notificationId, facultyId)
  if (!found) return false
  db.prepare('UPDATE faculty_notifications SET read_at=COALESCE(read_at, ?) WHERE id=?').run(now(), notificationId)
  return true
}

export function markAllFacultyNotificationsRead(facultyId) {
  return db.prepare('UPDATE faculty_notifications SET read_at=? WHERE faculty_id=? AND read_at IS NULL').run(now(), facultyId).changes
}

/** Faculty: the whole conversation of a project, oldest first. Callers must check the faculty role first. */
export function getFacultyMentorMessages(projectId) {
  if (!db.prepare('SELECT id FROM projects WHERE id=?').get(projectId)) throw Object.assign(new Error('Project not found.'), { status: 404 })
  return db.prepare('SELECT id, project_id AS projectId, role, text, created_at AS createdAt FROM mentor_messages WHERE project_id = ? ORDER BY created_at ASC').all(projectId)
}

export function close() {
  db.close()
}

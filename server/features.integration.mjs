// Password recovery, faculty notifications and AI provider handling.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createServer as createTcpServer } from 'node:net'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { createLlm, loadProviders } from './llm.mjs'
import { buildInsightContext } from './insights.mjs'

// The API reads the developer's .env at startup. These blanks keep local settings (provider, fallback model, email) out of the tests.
const CLEAN_ENV={LLM_PROVIDER:'',LLM_MODEL:'',LLM_REASONING_EFFORT:'',LLM_FALLBACK_PROVIDER:'',LLM_FALLBACK_API_KEY:'',LLM_FALLBACK_BASE_URL:'',LLM_FALLBACK_MODEL:'',LLM_INSIGHTS_CONTEXT_CHARS:'',SMTP_HOST:'',SMTP_USER:'',SMTP_PASS:'',MAIL_FROM:'',NODE_ENV:''}
const FACULTY_CODE = 'faculty-test-code'
const ORIGIN = 'http://localhost:5173'
let folder, dbPath, api, apiUrl, smtp, primary, fallback
const emails = []
const providerHits = { primary: 0, fallback: 0 }

const listen = (server) => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))
const unusedPort = async () => { const server = createServer(); const port = await listen(server); await new Promise(resolve => server.close(resolve)); return port }
const request = (path, { token, method = 'GET', body } = {}) => fetch(`${apiUrl}${path}`, {
  method,
  headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  body: body ? JSON.stringify(body) : undefined,
})
const json = async (path, options) => (await request(path, options)).json()

/** A tiny SMTP server that accepts every message and keeps it, so real delivery is exercised without sending anything. */
function createSmtpSink() {
  return createTcpServer(socket => {
    let buffer = '', inData = false, message = { to: [], data: '' }
    socket.setEncoding('utf8')
    socket.write('220 localhost test sink\r\n')
    socket.on('error', () => {})
    socket.on('data', chunk => {
      buffer += chunk
      for (;;) {
        if (inData) {
          const end = buffer.indexOf('\r\n.\r\n')
          if (end < 0) return
          message.data = buffer.slice(0, end); buffer = buffer.slice(end + 5); inData = false
          emails.push(message); message = { to: [], data: '' }
          socket.write('250 OK\r\n')
          continue
        }
        const lineEnd = buffer.indexOf('\r\n')
        if (lineEnd < 0) return
        const line = buffer.slice(0, lineEnd); buffer = buffer.slice(lineEnd + 2)
        const command = line.slice(0, 4).toUpperCase()
        if (command === 'EHLO' || command === 'HELO') socket.write('250 localhost\r\n')
        else if (command === 'RCPT') { message.to.push(line.replace(/^RCPT TO:\s*<?([^>\s]+)>?.*$/i, '$1')); socket.write('250 OK\r\n') }
        else if (command === 'DATA') { inData = true; socket.write('354 Go ahead\r\n') }
        else if (command === 'QUIT') { socket.write('221 Bye\r\n'); socket.end() }
        else socket.write('250 OK\r\n')
      }
    })
  })
}
/** Undoes quoted-printable encoding, so the link in an email body can be read. */
const decodeBody = (data) => data.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
const tokenFromEmail = (email) => decodeBody(email.data).match(/\/reset-password\?token=([\w-]+)/)?.[1]

const insightAnswer = (context) => ({
  answer: 'The project has no recorded progress yet.',
  evidence: [{ projectId: context.projects[0].id, fact: 'No milestone updates are saved.' }],
  recommendations: ['Ask for a check-in.'],
  caveats: [],
})
const mockProvider = (name, handler) => createServer(async (req, res) => {
  providerHits[name] += 1
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const payload = JSON.parse(Buffer.concat(chunks).toString())
  handler(payload, res)
})

before(async () => {
  folder = await mkdtemp(join(tmpdir(), 'projectmentor-features-'))
  dbPath = join(folder, 'features.sqlite')
  smtp = createSmtpSink()
  const smtpPort = await listen(smtp)
  // The main model is always over its per-minute limit, in the words Groq uses (which mention "billing").
  primary = mockProvider('primary', (_payload, res) => {
    res.writeHead(429, { 'Content-Type': 'application/json', 'retry-after': '30' })
    res.end(JSON.stringify({ error: { code: 'rate_limit_exceeded', type: 'tokens', message: 'Rate limit reached for model `big` on tokens per minute (TPM): Limit 8000, Used 6436, Requested 1735. Please try again in 30s. Need more tokens? Upgrade at https://console.example.test/settings/billing' } }))
  })
  fallback = mockProvider('fallback', (payload, res) => {
    const context = JSON.parse(payload.messages[1].content)
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(insightAnswer(context)) } }] }))
  })
  const primaryPort = await listen(primary), fallbackPort = await listen(fallback)
  const port = await unusedPort()
  apiUrl = `http://127.0.0.1:${port}`
  api = spawn(process.execPath, ['server/index.mjs'], { cwd: process.cwd(), env: {
    ...process.env,...CLEAN_ENV, PORT: String(port), FRONTEND_ORIGIN: ORIGIN, JWT_SECRET: 'features-test-only-secret', DB_PATH: dbPath, FACULTY_ACCESS_CODE: FACULTY_CODE,
    LLM_PROVIDER: 'custom', LLM_API_KEY: 'primary-key', LLM_BASE_URL: `http://127.0.0.1:${primaryPort}/v1`, LLM_MODEL: 'big',
    LLM_FALLBACK_PROVIDER: 'custom', LLM_FALLBACK_API_KEY: 'fallback-key', LLM_FALLBACK_BASE_URL: `http://127.0.0.1:${fallbackPort}/v1`, LLM_FALLBACK_MODEL: 'small',
    SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtpPort), SMTP_SECURE: 'false', SMTP_USER: '', SMTP_PASS: '', MAIL_FROM: 'Stratum <no-reply@example.test>',
  } })
  let ready = false
  for (let i = 0; i < 80; i += 1) { try { if ((await fetch(`${apiUrl}/health`)).ok) { ready = true; break } } catch {} await new Promise(resolve => setTimeout(resolve, 100)) }
  assert.equal(ready, true, 'API server should start')
})

after(async () => {
  if (api && api.exitCode === null) { api.kill(); await new Promise(resolve => api.once('exit', resolve)) }
  for (const server of [smtp, primary, fallback]) if (server) { server.closeAllConnections?.(); await new Promise(resolve => server.close(resolve)) }
  if (folder) await rm(folder, { recursive: true, force: true })
})

const registerStudent = (email, name = 'Reset Student') => json('/auth/register', { method: 'POST', body: { name, email, password: 'FirstPass123' } })
const registerFaculty = (email, name, department) => json('/auth/register', { method: 'POST', body: { name, email, password: 'SecurePass123', role: 'faculty', facultyCode: FACULTY_CODE, specializations: ['web'], capacity: 10, department } })
async function createProject(token, name, branch, title) {
  const profile = await json('/students', { method: 'POST', token, body: {
    name, rollNumber: '21CS001', course: 'Computer Science', year: '2nd year', branch,
    skills: [{ skill: 'JavaScript', category: 'programming', level: 2, selfLevel: 2 }], priorProjects: 'one', weeklyHours: 8,
    assessment: { score: 55, level: 'intermediate', strengths: ['JavaScript'], growthAreas: [], verifiedShare: 0, assessedAt: new Date().toISOString() },
  } })
  return json('/projects', { method: 'POST', token, body: { studentId: profile.id, title, description: 'A web application to record and review classroom attendance for a small student group.', domain: 'web', durationWeeks: 6 } })
}

test('health reports the configured providers and email without exposing any key', async () => {
  const text = await (await fetch(`${apiUrl}/health`)).text()
  const health = JSON.parse(text)
  assert.equal(health.providerConfigured, true)
  assert.equal(health.emailConfigured, true)
  assert.deepEqual(health.providers.map(item => `${item.role}:${item.model}`), ['primary:big', 'fallback:small'])
  assert.doesNotMatch(text, /primary-key|fallback-key|features-test-only-secret/)
})

test('password recovery: emailed single-use link, hashed token, new password, old sessions closed', async () => {
  const email = 'reset-one@example.test'
  const account = await registerStudent(email)
  assert.ok(account.token)

  const unknown = await request('/auth/forgot-password', { method: 'POST', body: { email: 'nobody-here@example.test' } })
  const known = await request('/auth/forgot-password', { method: 'POST', body: { email: 'Reset-One@Example.test' } })
  const knownBody = await known.json()
  assert.equal(unknown.status, 200); assert.equal(known.status, 200)
  assert.deepEqual(await unknown.json(), knownBody, 'the answer must not reveal whether the email is registered')
  assert.equal(knownBody.delivery, 'email')
  assert.doesNotMatch(JSON.stringify(knownBody), /token=/, 'the link is never returned to the browser')

  assert.equal(emails.length, 1, 'only the registered address receives an email')
  assert.deepEqual(emails[0].to, [email])
  const token = tokenFromEmail(emails[0])
  assert.ok(token && token.length >= 40, 'the email carries a long random token')
  assert.match(decodeBody(emails[0].data), new RegExp(`${ORIGIN}/reset-password\\?token=`))

  const db = new DatabaseSync(dbPath)
  try {
    const rows = db.prepare('SELECT token_hash AS hash, used_at AS usedAt, expires_at AS expiresAt FROM password_resets').all()
    assert.equal(rows.length, 1)
    assert.equal(rows[0].hash, createHash('sha256').update(token).digest('hex'), 'only the SHA-256 hash is stored')
    assert.notEqual(rows[0].hash, token)
    const minutes = (rows[0].expiresAt - Date.now() / 1000) / 60
    assert.ok(minutes > 25 && minutes <= 30, `expires in about 30 minutes, got ${minutes}`)
  } finally { db.close() }

  assert.equal((await request('/auth/reset-password', { method: 'POST', body: { token, password: 'short' } })).status, 422)
  assert.equal((await request('/auth/reset-password', { method: 'POST', body: { token: `${token.slice(0, -4)}AAAA`, password: 'SecondPass456' } })).status, 400)
  const done = await request('/auth/reset-password', { method: 'POST', body: { token, password: 'SecondPass456' } })
  assert.equal(done.status, 200, 'a refused weak password must not use up the token')
  const again = await request('/auth/reset-password', { method: 'POST', body: { token, password: 'ThirdPass789' } })
  assert.equal(again.status, 400)
  assert.match((await again.json()).message, /invalid or has expired/)

  assert.equal((await request('/auth/login', { method: 'POST', body: { email, password: 'FirstPass123' } })).status, 401)
  assert.equal((await request('/auth/login', { method: 'POST', body: { email, password: 'ThirdPass789' } })).status, 401)
  assert.equal((await request('/auth/login', { method: 'POST', body: { email, password: 'SecondPass456' } })).status, 200)
  assert.equal((await request('/students/me', { token: account.token })).status, 401, 'sessions opened before the reset are closed')

  const check = new DatabaseSync(dbPath)
  try {
    const stored = check.prepare('SELECT password_hash AS hash FROM users WHERE email=?').get(email)
    assert.doesNotMatch(stored.hash, /SecondPass456/, 'the new password is stored hashed')
  } finally { check.close() }
})

test('password recovery: an expired link is refused and a newer request cancels the older link', async () => {
  const email = 'reset-two@example.test'
  await registerStudent(email)
  emails.length = 0
  await request('/auth/forgot-password', { method: 'POST', body: { email } })
  await request('/auth/forgot-password', { method: 'POST', body: { email } })
  assert.equal(emails.length, 2)
  const [older, newer] = emails.map(tokenFromEmail)
  assert.notEqual(older, newer)
  assert.equal((await request('/auth/reset-password', { method: 'POST', body: { token: older, password: 'SecondPass456' } })).status, 400, 'only the latest link works')

  const db = new DatabaseSync(dbPath)
  try { db.prepare('UPDATE password_resets SET expires_at=? WHERE token_hash=?').run(Math.floor(Date.now() / 1000) - 60, createHash('sha256').update(newer).digest('hex')) } finally { db.close() }
  const expired = await request('/auth/reset-password', { method: 'POST', body: { token: newer, password: 'SecondPass456' } })
  assert.equal(expired.status, 400)
  assert.match((await expired.json()).message, /invalid or has expired/)
  assert.equal((await request('/auth/login', { method: 'POST', body: { email, password: 'FirstPass123' } })).status, 200, 'the password is unchanged')

  // A fourth request for the same address inside 15 minutes is slowed down.
  assert.equal((await request('/auth/forgot-password', { method: 'POST', body: { email } })).status, 200)
  assert.equal((await request('/auth/forgot-password', { method: 'POST', body: { email } })).status, 429)
})

test('faculty notifications: saved once for a new project, only for the mentor, and read state persists', async () => {
  const department = 'Notification Engineering'
  const early = await registerStudent('notify-early@example.test', 'Early Student')
  const earlyProject = await createProject(early.token, 'Early Student', department, 'Project made before any teacher joined')
  assert.ok(earlyProject.id)

  const mentor = await registerFaculty('notify-mentor@example.test', 'Mentor Teacher', department)
  const other = await registerFaculty('notify-other@example.test', 'Other Teacher', 'Unrelated Department')
  assert.deepEqual(await json('/faculty/notifications', { token: mentor.token }), [], 'projects that already existed are not announced as new')

  const student = await registerStudent('notify-student@example.test', 'Asha Verma')
  const project = await createProject(student.token, 'Asha Verma', department, 'Library Seat Finder')
  const views = await json('/faculty/projects', { token: mentor.token })
  assert.equal(views.find(view => view.project.id === project.id)?.mentor?.id, mentor.user.id)

  const list = await json('/faculty/notifications', { token: mentor.token })
  assert.equal(list.length, 1)
  const [note] = list
  assert.equal(note.kind, 'new-project'); assert.equal(note.projectId, project.id)
  assert.equal(note.projectTitle, 'Library Seat Finder'); assert.equal(note.studentName, 'Asha Verma')
  assert.equal(note.read, false); assert.ok(Date.parse(note.createdAt) > 0)
  assert.deepEqual(await json('/faculty/notifications', { token: other.token }), [], 'another teacher is not notified about an assigned project')

  assert.equal((await request('/faculty/notifications', { token: student.token })).status, 403)
  assert.equal((await request('/faculty/notifications')).status, 401)
  assert.notEqual((await request(`/faculty/notifications/${note.id}/read`, { method: 'POST', token: other.token })).status, 200, 'a teacher cannot change another teacher\'s notification')
  assert.equal((await json('/faculty/notifications', { token: mentor.token }))[0].read, false)

  assert.equal((await request(`/faculty/notifications/${note.id}/read`, { method: 'POST', token: mentor.token })).status, 200)
  // Signing in again later (a new session) still finds it, marked read, exactly once.
  const later = await json('/auth/login', { method: 'POST', body: { email: 'notify-mentor@example.test', password: 'SecurePass123' } })
  const afterLogin = await json('/faculty/notifications', { token: later.token })
  assert.equal(afterLogin.length, 1); assert.equal(afterLogin[0].read, true); assert.ok(afterLogin[0].readAt)

  const second = await createProject(student.token, 'Asha Verma', department, 'Hostel Mess Feedback')
  const third = await createProject(student.token, 'Asha Verma', department, 'Bus Pass Renewal')
  const unread = (await json('/faculty/notifications', { token: later.token })).filter(item => !item.read)
  assert.deepEqual(unread.map(item => item.projectId).sort(), [second.id, third.id].sort())
  assert.equal((await request('/faculty/notifications/read-all', { method: 'POST', token: later.token })).status, 200)
  assert.equal((await json('/faculty/notifications', { token: later.token })).every(item => item.read), true)

  const db = new DatabaseSync(dbPath)
  try { assert.equal(db.prepare('SELECT COUNT(*) AS n FROM faculty_notifications WHERE project_id=?').get(project.id).n, 1, 'one saved row per project and teacher') } finally { db.close() }

  // The faculty member can read the project conversation through the faculty endpoint; a student cannot.
  assert.equal((await request(`/faculty/projects/${project.id}/messages`, { token: later.token })).status, 200)
  assert.equal((await request(`/faculty/projects/${project.id}/messages`, { token: student.token })).status, 403)
})

test('AI insights: a rate-limited main model hands over to the fallback, and the answer names its source', async () => {
  const department = 'Insight Engineering'
  const teacher = await registerFaculty('insight-teacher@example.test', 'Insight Teacher', department)
  const student = await registerStudent('insight-student@example.test', 'Insight Student')
  const project = await createProject(student.token, 'Insight Student', department, 'Insight Project')
  providerHits.primary = 0; providerHits.fallback = 0
  const response = await request('/faculty/insights', { method: 'POST', token: teacher.token, body: {
    question: 'Who needs attention?',
    projects: [{ id: project.id, health: { score: 60, status: 'needs-attention', currentWeek: 1, overdueWeeks: 0, daysSinceActivity: null, reasons: ['No blueprint yet'], milestonePercent: 0, milestonesDone: 0, milestonesTotal: 0 } }],
  } })
  const result = await response.json()
  assert.equal(response.status, 200, JSON.stringify(result))
  assert.deepEqual({ ...result.source, host: result.source.host.split(':')[0] }, { kind: 'ai', role: 'fallback', provider: 'custom', model: 'small', host: '127.0.0.1' })
  assert.equal(result.evidence[0].projectId, project.id)
  assert.equal(providerHits.primary, 1, 'the long wait asked for by the main model is not served inside a dashboard request')
  assert.equal(providerHits.fallback, 1)
})

// ── The provider service on its own ──
const schema = z.object({ ok: z.boolean() })
const reply = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })
const good = () => reply(200, { choices: [{ message: { content: '{"ok":true}' } }] })
const ask = (llm) => llm.callAgent({ id: 'test', name: 'Test Agent', schema, prompt: 'Answer.', context: { a: 1 }, signal: new AbortController().signal, maxWaitMs: 50 })
const single = (fetchImpl) => createLlm({ providers: loadProviders({ LLM_PROVIDER: 'groq', LLM_API_KEY: 'k', LLM_MODEL: 'm' }), timeoutMs: 2000, fetchImpl })
const failure = async (fetchImpl) => { try { await ask(single(fetchImpl)); return null } catch (error) { return error } }

test('provider errors are classified, never answered with made-up text', async () => {
  const quota = await failure(async () => reply(429, { error: { code: 'insufficient_quota', message: 'You exceeded your current quota, please check your plan and billing details.' } }))
  assert.equal(quota.kind, 'quota'); assert.equal(quota.status, 502); assert.match(quota.message, /billing and available credits/)

  const limited = await failure(async () => reply(429, { error: { code: 'rate_limit_exceeded', message: 'Rate limit reached on tokens per minute. Please try again in 7.5s. Upgrade at https://console.example.test/settings/billing' } }))
  assert.equal(limited.kind, 'rate_limit', 'a per-minute limit is not an empty account'); assert.match(limited.message, /rate limit/i)

  const auth = await failure(async () => reply(401, { error: { message: 'Invalid API Key' } }))
  assert.equal(auth.kind, 'auth'); assert.match(auth.message, /LLM_API_KEY/)

  const network = await failure(async () => { throw new TypeError('fetch failed') })
  assert.equal(network.kind, 'network')

  const large = await failure(async () => reply(413, { error: { message: 'Request too large for model' } }))
  assert.equal(large.kind, 'too_large')

  const none = await (async () => { try { await ask(createLlm({ providers: [] })); return null } catch (error) { return error } })()
  assert.equal(none.kind, 'not_configured')
})

test('the provider is chosen by environment variables and the fallback is used only when needed', async () => {
  assert.deepEqual(loadProviders({}), [], 'no key, no provider')
  const groq = loadProviders({ LLM_PROVIDER: 'groq', LLM_API_KEY: 'k' })
  assert.equal(groq.length, 1); assert.match(groq[0].baseUrl, /api\.groq\.com/)
  const pair = loadProviders({ LLM_PROVIDER: 'groq', LLM_API_KEY: 'k', LLM_MODEL: 'big', LLM_FALLBACK_PROVIDER: 'gemini', LLM_FALLBACK_API_KEY: 'g', LLM_FALLBACK_MODEL: 'flash' })
  assert.deepEqual(pair.map(item => item.label), ['primary', 'fallback'])
  assert.notEqual(pair[0].baseUrl, pair[1].baseUrl)

  const urls = []
  const healthy = createLlm({ providers: pair, timeoutMs: 2000, fetchImpl: async (url) => { urls.push(String(url)); return good() } })
  const meta = {}
  assert.deepEqual(await healthy.callAgent({ id: 't', name: 'T', schema, prompt: 'p', context: {}, signal: new AbortController().signal, meta }), { ok: true })
  assert.equal(urls.length, 1); assert.equal(meta.provider?.role ?? meta.role, 'primary')

  const seen = []
  const failing = createLlm({ providers: pair, timeoutMs: 2000, fetchImpl: async (url, init) => {
    seen.push(init.headers.Authorization)
    return String(url).startsWith(pair[0].baseUrl) ? reply(401, { error: { message: 'Invalid API Key' } }) : good()
  } })
  assert.deepEqual(await ask(failing), { ok: true })
  assert.deepEqual(seen, ['Bearer k', 'Bearer g'], 'each provider gets only its own key')
})

test('insight context stays inside the size limit and says what it left out', () => {
  const projects = Array.from({ length: 30 }, (_, index) => ({
    id: `prj_${index}`,
    health: { score: index * 3, status: index < 10 ? 'at-risk' : 'on-track', currentWeek: 2, overdueWeeks: 0, daysSinceActivity: 3, reasons: ['r'], milestonePercent: 10, milestonesDone: 1, milestonesTotal: 8 },
    detail: { project: { id: `prj_${index}`, title: `Project ${index}`, description: 'd'.repeat(600), domain: 'web', durationWeeks: 8, createdAt: '2026-01-01T00:00:00.000Z' }, student: { id: `stu_${index}`, name: `Student ${index}`, skills: [] }, run: null, progress: [], checkIns: [], summary: null },
    mentorName: 'Teacher',
  }))
  const small = buildInsightContext({ question: 'Who is at risk?', projects: projects.slice(0, 2), maxChars: 14000 })
  assert.deepEqual(small.includedIds, ['prj_0', 'prj_1']); assert.equal(small.omitted, 0)
  const tight = buildInsightContext({ question: 'Who is at risk?', projects, maxChars: 4000 })
  assert.ok(JSON.stringify(tight.context).length <= 4000, 'the context respects the limit')
  assert.ok(tight.omitted > 0 && tight.includedIds.length + tight.omitted === 30)
  assert.ok(tight.includedIds.includes('prj_0'), 'the projects most in need of attention are kept')
  assert.match(JSON.stringify(tight.context), /left out/)
})

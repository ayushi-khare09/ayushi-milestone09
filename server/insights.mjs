/**
 * Builds the data the faculty AI-insights agent answers from. Everything here comes from saved
 * records (projects, plans, progress, check-ins, mentor summaries); nothing is invented.
 *
 * Free LLM tiers limit how many tokens one request may use, so the context is fitted to a size
 * budget: first by sending less detail per project, then, only if that is still too large, by
 * leaving out the healthiest projects and saying so.
 */
const clip = (text, max) => { const value = String(text ?? ''); return value.length > max ? `${value.slice(0, max - 1)}…` : value }
const ORDER = { 'at-risk': 0, 'needs-attention': 1, 'on-track': 2 }

function projectRecord({ id, health, detail, mentorName }, level) {
  const results = detail.run?.results
  const checkIns = (detail.checkIns ?? []).slice(0, [8, 3, 1][level]).map(item => ({ date: item.createdAt, text: clip(item.text, [500, 240, 160][level]) }))
  const summary = detail.summary
  return {
    id,
    student: { name: detail.student.name, course: detail.student.course, year: detail.student.year, weeklyHours: detail.student.weeklyHours },
    project: { title: detail.project.title, description: clip(detail.project.description, [1000, 400, 200][level]), domain: detail.project.customDomain || detail.project.domain, createdAt: detail.project.createdAt, durationWeeks: detail.project.durationWeeks },
    health,
    lastMessageAt: detail.lastMessageAt,
    lastCheckInAt: detail.lastCheckInAt,
    progress: detail.progress.map(item => ({ week: item.week, status: item.status, updatedAt: item.updatedAt })),
    recentCheckIns: checkIns,
    mentorSummary: summary ? (level < 2
      ? { summary: summary.summary, completed: summary.completed, blockers: summary.blockers, nextSteps: summary.nextSteps, attention: summary.attention, attentionReason: summary.attentionReason }
      : { summary: clip(summary.summary, 240), attention: summary.attention }) : null,
    blueprint: results ? {
      feasibility: { score: results.feasibility.score, verdict: results.feasibility.verdict, ...(level === 0 ? { recommendations: results.feasibility.recommendations } : {}) },
      scope: level === 0
        ? { summary: results.scopeAndStack.summary, objectives: results.scopeAndStack.projectObjectives, mvp: results.scopeAndStack.mvp }
        : { summary: clip(results.scopeAndStack.summary, level === 1 ? 300 : 160) },
      milestones: results.plan.milestones.map(item => level === 0
        ? { week: item.week, title: item.title, tasks: item.tasks.slice(0, 4), estimatedHours: item.estimatedHours, status: item.status }
        : { week: item.week, title: clip(item.title, 60), status: item.status }),
      risks: results.risk.risks.slice(0, [8, 4, 2][level]).map(item => level === 2 ? { title: item.title, severity: item.severity } : item),
    } : null,
    mentor: mentorName ? { name: mentorName } : null,
  }
}

/**
 * @param question the faculty member's question
 * @param projects [{ id, health, detail, mentorName }] — detail is the saved faculty view of the project
 * @param maxChars size budget for the JSON sent to the model
 */
export function buildInsightContext({ question, projects, maxChars = 14000, asOf = new Date().toISOString() }) {
  const build = (list, level, omitted = 0) => ({
    question,
    asOf,
    ...(omitted ? { note: `${omitted} healthier project(s) were left out of this request to fit the AI provider's size limit. Say so in caveats.` } : {}),
    projects: list.map(item => projectRecord(item, level)),
  })
  for (const level of [0, 1, 2]) {
    const context = build(projects, level)
    if (JSON.stringify(context).length <= maxChars) return { context, level, omitted: 0, includedIds: projects.map(item => item.id) }
  }
  // Still too large: keep the projects that most need attention.
  const ranked = [...projects].sort((a, b) => (ORDER[a.health.status] ?? 3) - (ORDER[b.health.status] ?? 3) || a.health.score - b.health.score)
  let kept = ranked.length
  while (kept > 1 && JSON.stringify(build(ranked.slice(0, kept), 2, ranked.length - kept)).length > maxChars) kept -= 1
  const list = ranked.slice(0, kept)
  return { context: build(list, 2, ranked.length - kept), level: 2, omitted: ranked.length - kept, includedIds: list.map(item => item.id) }
}

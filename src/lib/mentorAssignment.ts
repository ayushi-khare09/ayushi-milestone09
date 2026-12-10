import type { ProjectDomain } from '../types/models'

/** The areas a faculty member can choose; the same list as the project areas. */
export const SPECIALIZATIONS: { id: ProjectDomain; label: string }[] = [
  { id: 'ai_ml', label: 'AI / ML' },
  { id: 'web', label: 'Web / Full stack' },
  { id: 'mobile', label: 'Mobile' },
  { id: 'iot', label: 'IoT' },
  { id: 'data', label: 'Data' },
  { id: 'other', label: 'Other' },
]
export const DEFAULT_CAPACITY = 50
export const MAX_CAPACITY = 50
export const MAX_SPECIALIZATIONS = 3
export const specializationLabel = (id: ProjectDomain) => SPECIALIZATIONS.find(item => item.id === id)?.label ?? id

export interface MentorCandidate { id: string; createdAt: string; specializations: ProjectDomain[]; capacity: number; load: number; department?: string }

/** Department names are compared without case or extra spaces. Empty names never match. */
const normal = (value?: string) => (value ?? '').trim().toLowerCase()
export const sameDepartment = (a?: string, b?: string) => normal(a) !== '' && normal(a) === normal(b)

/**
 * Picks the faculty mentor for a new project. The server (server/store.mjs) uses the same rules.
 * Only faculty from the student's own department can be chosen, and only while they are under their limit.
 * The first group that is not empty wins, and inside it the faculty member with the fewest projects:
 * 1. Same department and same specialization.
 * 2. Same department, any specialization.
 * Ties go to the faculty member who signed up first. When nobody fits (no department, no one from that
 * department, or all of them full) the result is null and the project waits for a mentor.
 * `department` is the student's branch.
 */
export function pickMentor<T extends MentorCandidate>(faculty: T[], domain: ProjectDomain, department?: string): T | null {
  const open = faculty.filter(item => item.load < item.capacity)
  const area = (item: T) => item.specializations.includes(domain)
  const home = open.filter(item => sameDepartment(item.department, department))
  const pool = [home.filter(area), home].find(group => group.length) ?? []
  if (!pool.length) return null
  return pool.reduce((best, item) => item.load < best.load || (item.load === best.load && item.createdAt < best.createdAt) ? item : best)
}

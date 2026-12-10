import { describe, expect, it } from 'vitest'
import { DEFAULT_CAPACITY, MAX_CAPACITY, pickMentor, type MentorCandidate } from './mentorAssignment'
import type { ProjectDomain } from '../types/models'

const CSE = 'Computer Science and Engineering'
const faculty = (id: string, specializations: ProjectDomain[], load: number, capacity = DEFAULT_CAPACITY, createdAt = '2026-01-01', department = CSE): MentorCandidate => ({ id, createdAt, specializations, capacity, load, department })

describe('pickMentor', () => {
  it('uses the 50-student default and marks a full 50-student mentor unavailable', () => {
    expect(DEFAULT_CAPACITY).toBe(50)
    expect(MAX_CAPACITY).toBe(50)
    expect(pickMentor([faculty('near-full', ['web'], 49)], 'web', CSE)?.id).toBe('near-full')
    expect(pickMentor([faculty('full', ['web'], 50)], 'web', CSE)).toBeNull()
  })

  it('1: same department and same area comes first, with the fewest students', () => {
    const list = [faculty('web-busy', ['web'], 8), faculty('ai', ['ai_ml'], 0), faculty('web-free', ['web', 'data'], 3)]
    expect(pickMentor(list, 'web', CSE)?.id).toBe('web-free')
    expect(pickMentor(list, 'ai_ml', CSE)?.id).toBe('ai')
  })

  it('2: same department with another area when nobody has this area', () => {
    const list = [faculty('web-busy', ['web'], 6), faculty('data', ['data'], 2)]
    expect(pickMentor(list, 'iot', CSE)?.id).toBe('data')
  })

  it('never picks another department, even with the same area or free space', () => {
    const list = [faculty('mca-web', ['web'], 0, 15, '2026-01-01', 'Computer Applications'), faculty('cse-ai', ['ai_ml'], 9, 15, '2026-01-02', CSE)]
    expect(pickMentor(list, 'web', CSE)?.id).toBe('cse-ai')
    expect(pickMentor(list, 'web', 'Mechanical Engineering')).toBeNull()
    expect(pickMentor(list, 'web', 'Computer Applications')?.id).toBe('mca-web')
  })

  it('compares departments without capital letters or extra spaces', () => {
    const list = [faculty('a', ['web'], 1, 15, '2026-01-01', ' computer science and ENGINEERING ')]
    expect(pickMentor(list, 'web', CSE)?.id).toBe('a')
  })

  it('gives nobody when the student has no department', () => {
    const list = [faculty('a', ['web'], 0)]
    expect(pickMentor(list, 'web')).toBeNull()
    expect(pickMentor(list, 'web', '   ')).toBeNull()
  })

  it('gives a tie to the faculty member who signed up first', () => {
    expect(pickMentor([faculty('late', ['iot'], 2, 15, '2026-03-01'), faculty('early', ['iot'], 2, 15, '2026-02-01')], 'iot', CSE)?.id).toBe('early')
  })

  it('skips full mentors, and returns null when everyone in the department is full', () => {
    const list = [faculty('ai-full', ['ai_ml'], 5, 5), faculty('web', ['web'], 4), faculty('data', ['data'], 2)]
    expect(pickMentor(list, 'ai_ml', CSE)?.id).toBe('data')
    expect(pickMentor([faculty('a', ['web'], 6, 5), faculty('b', ['ai_ml'], 5, 5)], 'web', CSE)).toBeNull()
    expect(pickMentor([], 'web', CSE)).toBeNull()
  })

  it('shares 60 projects equally between two mentors of the same department and area', () => {
    const list = [faculty('a', ['web'], 0, 40), faculty('b', ['web'], 0, 40)]
    for (let i = 0; i < 60; i++) pickMentor(list, 'web', CSE)!.load += 1
    expect(list.map(item => item.load)).toEqual([30, 30])
  })
})

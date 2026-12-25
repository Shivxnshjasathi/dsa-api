import { loadIndex } from '../lib/index-store.mjs';
import { createApiHandler } from '../lib/response.mjs';

function utcDate() {
  return new Date().toISOString().slice(0, 10);
}

function hashDate(date) {
  let hash = 2166136261;
  for (const character of date) {
    hash ^= character.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function summary(problem) {
  return {
    id: problem.id,
    slug: problem.slug,
    title: problem.title,
    difficulty: problem.difficulty,
    primary_pattern: problem.primary_pattern,
    difficulty_score: problem.difficulty_score,
    estimated_minutes: problem.estimated_minutes
  };
}

export default createApiHandler(() => {
  const index = loadIndex();
  const date = utcDate();
  const completeProblems = index.problems.filter(candidate => candidate.has_statement);
  const highQualityPool = completeProblems.filter(candidate => candidate.quality_score >= 55);
  const dailyPool = highQualityPool.length
    ? highQualityPool
    : completeProblems.length
      ? completeProblems
      : index.problems;
  const problem = dailyPool[hashDate(date) % dailyPool.length];
  const patternHards = (index.byPattern.get(problem.primary_pattern) ?? [])
    .filter(candidate => candidate.difficulty === 'Hard' && candidate.id !== problem.id);
  const completeHards = patternHards.filter(candidate => candidate.has_statement);
  const hardPool = completeHards.length ? completeHards : patternHards;
  const hardBonus = hardPool.length
    ? hardPool[hashDate(`${date}:hard`) % hardPool.length]
    : null;
  return {
    count: hardBonus ? 2 : 1,
    data: {
      date,
      problem: summary(problem),
      hard_bonus: hardBonus ? summary(hardBonus) : null
    }
  };
}, 'public, max-age=0, s-maxage=3600, stale-while-revalidate=600');

import { loadIndex } from '../../lib/index-store.mjs';
import {
  getQuery,
  parseInteger,
  parseSolvedSet,
  resolvePattern,
  resolveTopic
} from '../../lib/query.mjs';
import { ApiError, createApiHandler } from '../../lib/response.mjs';

function seededShuffle(items, seed) {
  const result = [...items];
  let state = 2166136261;
  for (const char of seed) {
    state ^= char.charCodeAt(0);
    state = Math.imul(state, 16777619);
  }
  for (let i = result.length - 1; i > 0; i -= 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const j = state % (i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

export default createApiHandler(req => {
  const index = loadIndex();
  const topicValue = getQuery(req, 'topic');
  const patternValue = getQuery(req, 'pattern');
  const topic = resolveTopic(index, topicValue);
  const pattern = resolvePattern(index, patternValue);
  const difficultyValue = getQuery(req, 'difficulty');
  let difficulty = null;
  if (difficultyValue !== null) {
    difficulty = difficultyValue[0]?.toUpperCase() + difficultyValue.slice(1).toLowerCase();
    if (!['Easy', 'Medium', 'Hard'].includes(difficulty)) {
      throw new ApiError(400, 'INVALID_DIFFICULTY', '"difficulty" must be Easy, Medium, or Hard.');
    }
  }
  const count = parseInteger(getQuery(req, 'count'), 'count', { min: 1, max: 50, fallback: 10 });
  const solved = parseSolvedSet(req, index);
  const seed = getQuery(req, 'seed') ?? new Date().toISOString().slice(0, 10);
  if (seed.length > 100) throw new ApiError(400, 'INVALID_SEED', '"seed" must be 100 characters or fewer.');
  let candidates = topic?.pattern_id
    ? index.byPattern.get(topic.pattern_id) ?? []
    : topic
    ? index.byTopic.get(topic.name) ?? []
    : pattern
      ? index.byPattern.get(pattern) ?? []
      : index.problems;
  if (topic && pattern) candidates = candidates.filter(problem => problem.primary_pattern === pattern);
  if (difficulty) candidates = candidates.filter(problem => problem.difficulty === difficulty);
  candidates = candidates.filter(problem => !solved.has(problem.id));
  const completeCandidates = candidates.filter(problem => problem.has_statement);
  const incompleteCandidates = candidates.filter(problem => !problem.has_statement);
  const selected = [
    ...seededShuffle(completeCandidates, seed),
    ...seededShuffle(incompleteCandidates, `${seed}:incomplete`)
  ].slice(0, count);
  const taxonomy = index.pattern_taxonomy;
  const relatedMap = new Map();
  for (const [left, right] of index.related_pattern_pairs ?? []) {
    if (!relatedMap.has(left)) relatedMap.set(left, []);
    if (!relatedMap.has(right)) relatedMap.set(right, []);
    relatedMap.get(left).push(right);
    relatedMap.get(right).push(left);
  }
  const items = selected.map(problem => {
    const correct = taxonomy.find(entry => entry.id === problem.primary_pattern);
    const relatedIds = relatedMap.get(problem.primary_pattern) ?? [];
    const relatedEntries = relatedIds
      .map(id => index.patternsById.get(id))
      .filter(Boolean);
    const otherEntries = taxonomy.filter(
      entry => entry.id !== problem.primary_pattern && !relatedIds.includes(entry.id)
    );
    const shuffledRelated = seededShuffle(relatedEntries, `${seed}:${problem.id}:related`);
    const shuffledOthers = seededShuffle(otherEntries, `${seed}:${problem.id}:others`);
    const distractors = [...shuffledRelated.slice(0, 2), ...shuffledOthers]
      .slice(0, 3)
      .map(option => ({ id: option.id, label: option.label }));
    return {
      id: problem.id,
      title: problem.title,
      difficulty: problem.difficulty,
      options: seededShuffle(
        [{ id: correct.id, label: correct.label }, ...distractors],
        `${seed}:${problem.id}:options`
      ),
      correct_pattern: correct.id
    };
  });
  return {
    count: items.length,
    data: { seed, total_available: candidates.length, items },
    cacheControl: solved.size
      ? 'private, max-age=0, no-store'
      : 'public, max-age=0, s-maxage=60, stale-while-revalidate=30'
  };
});

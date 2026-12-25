import { createHash } from 'node:crypto';
import { loadIndex } from '../lib/index-store.mjs';
import {
  compactProblem,
  getQuery,
  parseBoolean,
  parseFields,
  parseInteger,
  parseSolvedSet,
  parseSort,
  resolvePattern,
  resolveTopic,
  selectProblems
} from '../lib/query.mjs';
import { createApiHandler, ApiError } from '../lib/response.mjs';

const defaultFields = [
  'id', 'slug', 'title', 'difficulty', 'primary_pattern', 'topics',
  'difficulty_score', 'estimated_minutes', 'interview_frequency'
];
const selectableFields = new Set([
  ...defaultFields,
  'source_id', 'sub_patterns', 'pattern_tags', 'acceptance_rate',
  'has_python_judge', 'verification_status', 'data_quality_status',
  'quality_flags', 'has_statement', 'quality_score', 'youtube_url',
  'leetcode_url', 'smart_context', 'detail_path'
]);

export function decodeCursor(value, filterSignature) {
  if (!value) return 0;
  if (!/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new ApiError(400, 'INVALID_CURSOR', '"cursor" is not valid.');
  }
  let decoded;
  try {
    const bytes = Buffer.from(value, 'base64url');
    if (bytes.toString('base64url') !== value) throw new Error('Non-canonical cursor');
    decoded = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new ApiError(400, 'INVALID_CURSOR', '"cursor" is not valid.');
  }
  if (!Number.isSafeInteger(decoded.offset) || decoded.offset < 0 || decoded.filter !== filterSignature) {
    throw new ApiError(400, 'INVALID_CURSOR', '"cursor" does not match these filters.');
  }
  return decoded.offset;
}

function encodeCursor(offset, filterSignature) {
  return Buffer.from(JSON.stringify({ offset, filter: filterSignature })).toString('base64url');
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
  const searchValue = getQuery(req, 'search');
  const search = searchValue?.trim() ?? '';
  if (search.length > 100) throw new ApiError(400, 'INVALID_SEARCH', '"search" must be 100 characters or fewer.');
  const limit = parseInteger(getQuery(req, 'limit'), 'limit', { min: 1, max: 100, fallback: 20 });
  const excludeSolved = parseBoolean(getQuery(req, 'exclude_solved'), 'exclude_solved');
  const hasStatementRaw = getQuery(req, 'has_statement');
  const hasStatement = hasStatementRaw === null ? null : parseBoolean(hasStatementRaw, 'has_statement');
  const hasJudgeRaw = getQuery(req, 'has_judge');
  const hasJudge = hasJudgeRaw === null ? null : parseBoolean(hasJudgeRaw, 'has_judge');
  const sort = parseSort(getQuery(req, 'sort'));
  const solved = parseSolvedSet(req, index);
  const selectedFields = parseFields(req, selectableFields);
  const fields = selectedFields ?? new Set(defaultFields);
  const filter = JSON.stringify({
    topic: topic?.slug ?? null,
    pattern,
    difficulty,
    search: search.toLowerCase(),
    excludeSolved,
    hasStatement,
    hasJudge,
    sort,
    solved: excludeSolved ? [...solved].sort((a, b) => a - b) : []
  });
  const filterSignature = createHash('sha256').update(filter).digest('base64url');
  const offset = decodeCursor(getQuery(req, 'cursor'), filterSignature);
  const candidates = selectProblems(index, {
    topic,
    pattern,
    difficulty,
    search,
    solved,
    excludeSolved,
    hasStatement,
    hasJudge,
    sort
  });
  const page = candidates.slice(offset, offset + limit);
  const nextOffset = offset + page.length;
  return {
    count: page.length,
    data: {
      total: candidates.length,
      limit,
      next_cursor: nextOffset < candidates.length ? encodeCursor(nextOffset, filterSignature) : null,
      filters: {
        topic: topic?.name ?? null,
        pattern,
        difficulty,
        search: search || null,
        exclude_solved: excludeSolved,
        has_statement: hasStatement,
        has_judge: hasJudge,
        sort
      },
      problems: page.map(problem => compactProblem(problem, fields))
    },
    cacheControl: excludeSolved || solved.size
      ? 'private, max-age=0, no-store'
      : 'public, max-age=0, s-maxage=300, stale-while-revalidate=60'
  };
}, 'public, max-age=0, s-maxage=300, stale-while-revalidate=60');

import { ApiError } from './response.mjs';

function rawValues(req, name) {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const values = url.searchParams.getAll(name);
  if (values.length) return values;
  const queryValue = req.query?.[name];
  if (Array.isArray(queryValue)) return queryValue.map(String);
  return queryValue === undefined ? [] : [String(queryValue)];
}

export function getQuery(req, name) {
  const values = rawValues(req, name);
  if (values.length > 1) throw new ApiError(400, 'INVALID_QUERY', `Query parameter "${name}" must appear once.`);
  return values[0] ?? null;
}

export function getRouteParam(req, name) {
  const value = req.query?.[name];
  if (Array.isArray(value) || value === undefined || value === null || value === '') {
    throw new ApiError(400, 'INVALID_ROUTE', `A valid "${name}" path parameter is required.`);
  }
  return String(value);
}

export function parseInteger(value, name, { min, max, fallback } = {}) {
  if (value === null && fallback !== undefined) return fallback;
  if (value === null || !/^\d+$/.test(value)) {
    throw new ApiError(400, 'INVALID_QUERY', `"${name}" must be an integer from ${min} to ${max}.`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new ApiError(400, 'INVALID_QUERY', `"${name}" must be an integer from ${min} to ${max}.`);
  }
  return parsed;
}

export function parseBoolean(value, name, fallback = false) {
  if (value === null) return fallback;
  if (value === 'true' || value === '1') return true;
  if (value === 'false' || value === '0') return false;
  throw new ApiError(400, 'INVALID_QUERY', `"${name}" must be true or false.`);
}

export function parseSolvedSet(req, index) {
  const solvedValue = getQuery(req, 'solved');
  const bitmaskValue = getQuery(req, 'solved_bits');
  if (solvedValue !== null && bitmaskValue !== null) {
    throw new ApiError(400, 'INVALID_QUERY', 'Use either "solved" or "solved_bits", not both.');
  }
  const solved = new Set();
  if (solvedValue !== null && solvedValue !== '') {
    if (solvedValue.length > 25000 || !/^\d+(,\d+)*$/.test(solvedValue)) {
      throw new ApiError(400, 'INVALID_SOLVED_IDS', '"solved" must be a comma-separated list of problem IDs.');
    }
    for (const token of solvedValue.split(',')) {
      const id = Number(token);
      if (!Number.isSafeInteger(id) || id < 1 || id > index.total_problems) {
        throw new ApiError(400, 'INVALID_SOLVED_IDS', `Solved problem IDs must be between 1 and ${index.total_problems}.`);
      }
      solved.add(id);
    }
  }
  if (bitmaskValue !== null && bitmaskValue !== '') {
    const maxBytes = Math.ceil(index.total_problems / 8);
    if (!/^[A-Za-z0-9_-]+$/.test(bitmaskValue) || bitmaskValue.length > Math.ceil(maxBytes * 4 / 3)) {
      throw new ApiError(400, 'INVALID_SOLVED_BITS', '"solved_bits" must be a base64url bitmask.');
    }
    const bytes = Buffer.from(bitmaskValue, 'base64url');
    if (bytes.length > maxBytes || bytes.toString('base64url') !== bitmaskValue) {
      throw new ApiError(400, 'INVALID_SOLVED_BITS', '"solved_bits" has an invalid length or encoding.');
    }
    for (let byteIndex = 0; byteIndex < bytes.length; byteIndex += 1) {
      for (let bit = 0; bit < 8; bit += 1) {
        const id = byteIndex * 8 + bit + 1;
        if (id <= index.total_problems && (bytes[byteIndex] & (1 << bit))) solved.add(id);
      }
    }
  }
  return solved;
}

export function parseFields(req, allowedFields) {
  const value = getQuery(req, 'fields');
  if (value === null || value === '') return null;
  const fields = [...new Set(value.split(',').map(field => field.trim()).filter(Boolean))];
  const invalid = fields.find(field => !allowedFields.has(field));
  if (!fields.length || invalid) {
    throw new ApiError(400, 'INVALID_FIELDS', invalid ? `Field "${invalid}" is not selectable.` : '"fields" must include at least one field.');
  }
  return new Set(fields);
}

export function compactProblem(problem, fields) {
  if (!fields) return problem;
  return Object.fromEntries([...fields].map(field => [field, problem[field]]));
}

export function resolvePattern(index, value) {
  if (!value) return null;
  const key = value.toLowerCase().trim();
  const patternId = findPatternId(index, key);
  if (patternId) return patternId;
  throw new ApiError(400, 'INVALID_PATTERN', `"${value}" is not a supported pattern.`);
}

function findPatternId(index, key) {
  const aliases = {
    dp: 'dynamic-programming',
    dynamic_programming: 'dynamic-programming',
    binarysearch: 'binary-search',
    heap: 'heap-priority-queue',
    priority_queue: 'heap-priority-queue',
    math: 'math-geometry',
    geometry: 'math-geometry',
    bit: 'bit-manipulation',
    bitwise: 'bit-manipulation',
    linkedlist: 'linked-list',
    slidingwindow: 'sliding-window'
  };
  const exact = index.patternsById.get(aliases[key] ?? key);
  if (exact) return exact.id;
  const byLabel = index.pattern_taxonomy.find(pattern => pattern.label.toLowerCase() === key);
  return byLabel?.id ?? null;
}

export function resolveTopic(index, value) {
  if (!value) return null;
  const key = value.toLowerCase().trim();
  const topic = index.topic_taxonomy.find(entry =>
    entry.slug === key || entry.name.toLowerCase() === key
  );
  if (topic) return topic;
  const patternId = findPatternId(index, key);
  if (patternId) {
    const pattern = index.patternsById.get(patternId);
    return { name: pattern.label, slug: pattern.id, pattern_id: pattern.id };
  }
  if (!topic) throw new ApiError(400, 'INVALID_TOPIC', `"${value}" is not a supported topic.`);
  return topic;
}

const difficultyOrder = { Easy: 1, Medium: 2, Hard: 3 };

export function parseSort(value) {
  if (value === null || value === '') return 'quality';
  const normalized = value.trim().toLowerCase();
  if (!['quality', 'id', 'difficulty', 'frequency'].includes(normalized)) {
    throw new ApiError(400, 'INVALID_SORT', '"sort" must be quality, id, difficulty, or frequency.');
  }
  return normalized;
}

export function selectProblems(
  index,
  {
    topic,
    pattern,
    difficulty,
    search,
    solved,
    excludeSolved,
    hasStatement = null,
    hasJudge = null,
    sort = 'quality'
  }
) {
  let candidates = topic?.pattern_id
    ? (index.byPattern.get(topic.pattern_id) ?? [])
    : topic
    ? (index.byTopic.get(topic.name) ?? [])
    : pattern
      ? (index.byPattern.get(pattern) ?? [])
      : index.problems;
  if (pattern && topic) candidates = candidates.filter(problem => problem.primary_pattern === pattern);
  if (difficulty) candidates = candidates.filter(problem => problem.difficulty === difficulty);
  if (hasStatement !== null) candidates = candidates.filter(problem => problem.has_statement === hasStatement);
  if (hasJudge !== null) candidates = candidates.filter(problem => Boolean(problem.has_python_judge) === hasJudge);
  if (excludeSolved && solved.size) candidates = candidates.filter(problem => !solved.has(problem.id));
  if (search) {
    const needle = search.toLowerCase();
    candidates = candidates.filter(problem => problem.search_text.includes(needle));
  }

  if (sort === 'id') return candidates;
  const sorted = [...candidates];
  if (sort === 'difficulty') {
    sorted.sort((a, b) =>
      difficultyOrder[a.difficulty] - difficultyOrder[b.difficulty] ||
      a.difficulty_score - b.difficulty_score ||
      b.quality_score - a.quality_score ||
      a.id - b.id
    );
  } else if (sort === 'frequency') {
    sorted.sort((a, b) =>
      b.interview_frequency - a.interview_frequency ||
      b.quality_score - a.quality_score ||
      a.difficulty_score - b.difficulty_score ||
      a.id - b.id
    );
  } else {
    sorted.sort((a, b) =>
      b.quality_score - a.quality_score ||
      b.interview_frequency - a.interview_frequency ||
      a.difficulty_score - b.difficulty_score ||
      a.id - b.id
    );
  }
  return sorted;
}

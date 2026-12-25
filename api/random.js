import { loadIndex } from '../lib/index-store.mjs';
import { getQuery } from '../lib/query.mjs';
import { ApiError, createApiHandler } from '../lib/response.mjs';

const audienceDifficulties = {
  student: new Set(['Easy', 'Medium']),
  professional: new Set(['Medium', 'Hard'])
};

function hashSeed(seed, slug) {
  let hash = 2166136261;
  for (const character of `${seed}:${slug}`) {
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
    pattern: problem.primary_pattern,
    topics: problem.topics,
    acceptanceRate: problem.acceptance_rate,
    hasPythonJudge: problem.has_python_judge,
    verificationStatus: problem.verification_status,
    dataQualityStatus: problem.data_quality_status,
    qualityFlags: problem.quality_flags,
    detailPath: problem.detail_path
  };
}

export default createApiHandler(req => {
  const index = loadIndex();
  const countValue = getQuery(req, 'count') ?? '10';
  const count = Number(countValue);
  if (!Number.isSafeInteger(count) || count < 1 || count > 50) {
    throw new ApiError(400, 'INVALID_QUERY', '"count" must be an integer between 1 and 50.');
  }

  const audienceValue = getQuery(req, 'audience')?.trim().toLowerCase() ?? '';
  const audience = audienceValue === 'pro' ? 'professional' : audienceValue;
  if (audience && !Object.hasOwn(audienceDifficulties, audience)) {
    throw new ApiError(400, 'INVALID_QUERY', '"audience" must be student or professional.');
  }

  const patternValue = getQuery(req, 'pattern')?.trim().toLowerCase() ?? '';
  const pattern = patternValue ? index.patternsById.get(patternValue) : null;
  if (patternValue && !pattern) {
    throw new ApiError(400, 'INVALID_QUERY', `"pattern" must be one of: ${index.pattern_taxonomy.map(item => item.id).join(', ')}.`);
  }

  const difficultyValue = getQuery(req, 'difficulty')?.trim().toLowerCase() ?? '';
  const difficulty = difficultyValue
    ? ({ easy: 'Easy', medium: 'Medium', hard: 'Hard' })[difficultyValue]
    : null;
  if (difficultyValue && !difficulty) {
    throw new ApiError(400, 'INVALID_QUERY', '"difficulty" must be Easy, Medium, or Hard.');
  }
  const allowedDifficulties = difficulty
    ? new Set([difficulty])
    : audience ? audienceDifficulties[audience] : null;
  const excludedValue = getQuery(req, 'exclude')?.trim() ?? '';
  const excludedSlugs = excludedValue ? excludedValue.split(',').map(slug => slug.trim()).filter(Boolean) : [];
  if (excludedSlugs.length > 100 || excludedSlugs.some(slug => !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug))) {
    throw new ApiError(400, 'INVALID_QUERY', '"exclude" must contain up to 100 comma-separated problem slugs.');
  }
  const seed = getQuery(req, 'seed')?.trim() ?? '';
  if (seed.length > 64 || /\s/.test(seed)) {
    throw new ApiError(400, 'INVALID_QUERY', '"seed" must be at most 64 characters and contain no spaces.');
  }
  const offsetValue = getQuery(req, 'offset') ?? '0';
  const offset = Number(offsetValue);
  if (!Number.isSafeInteger(offset) || offset < 0 || (!seed && offset !== 0)) {
    throw new ApiError(400, 'INVALID_QUERY', '"offset" must be a non-negative integer and requires "seed".');
  }

  const matching = !pattern && !allowedDifficulties
    ? index.problems
    : (pattern ? [pattern.id] : index.pattern_taxonomy.map(item => item.id))
      .flatMap(patternId =>
        (allowedDifficulties ? [...allowedDifficulties] : ['Easy', 'Medium', 'Hard'])
          .flatMap(level => index.byPatternDifficulty.get(`${patternId}:${level}`) ?? [])
      );
  const includeIncompleteRaw = getQuery(req, 'include_incomplete');
  const includeIncomplete = includeIncompleteRaw === 'true' || includeIncompleteRaw === '1';
  if (includeIncompleteRaw !== null && !['true', 'false', '1', '0'].includes(includeIncompleteRaw)) {
    throw new ApiError(400, 'INVALID_QUERY', '"include_incomplete" must be true or false.');
  }

  const excluded = new Set(excludedSlugs);
  const pool = matching.filter(problem => !excluded.has(problem.slug));
  let selected;
  let nextOffset = null;
  let hasMore;
  if (seed) {
    const ordered = [...pool].sort((a, b) =>
      (!includeIncomplete ? Number(b.has_statement) - Number(a.has_statement) : 0) ||
      hashSeed(seed, a.slug) - hashSeed(seed, b.slug) ||
      a.slug.localeCompare(b.slug)
    );
    selected = ordered.slice(offset, offset + count);
    const pageEnd = offset + selected.length;
    hasMore = pageEnd < ordered.length;
    if (hasMore) nextOffset = pageEnd;
  } else {
    const shuffleTake = (items, limit) => {
      const copy = [...items];
      const take = Math.min(limit, copy.length);
      for (let cursor = 0; cursor < take; cursor += 1) {
        const swapIndex = cursor + Math.floor(Math.random() * (copy.length - cursor));
        [copy[cursor], copy[swapIndex]] = [copy[swapIndex], copy[cursor]];
      }
      return copy.slice(0, take);
    };
    if (includeIncomplete) {
      selected = shuffleTake(pool, count);
    } else {
      const completePool = pool.filter(problem => problem.has_statement);
      const incompletePool = pool.filter(problem => !problem.has_statement);
      selected = [
        ...shuffleTake(completePool, count),
        ...shuffleTake(incompletePool, Math.max(0, count - completePool.length))
      ];
    }
    hasMore = selected.length < pool.length;
  }

  return {
    count: selected.length,
    data: {
      totalAvailable: matching.length,
      remaining: pool.length,
      returned: selected.length,
      hasMore,
      nextOffset,
      problems: selected.map(summary)
    },
    cacheControl: seed
      ? 'public, max-age=0, s-maxage=300, stale-while-revalidate=60'
      : 'no-store'
  };
});

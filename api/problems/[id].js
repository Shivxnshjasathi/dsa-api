import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadIndex } from '../../lib/index-store.mjs';
import { buildMissingStatementFallbackMd } from '../../lib/problem-enrichment.mjs';
import { getRouteParam, parseFields } from '../../lib/query.mjs';
import { ApiError, createApiHandler } from '../../lib/response.mjs';

const dataRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../public/data');

export default createApiHandler(req => {
  const index = loadIndex();
  const idValue = getRouteParam(req, 'id');
  if (!/^\d+$/.test(idValue)) throw new ApiError(400, 'INVALID_ID', 'Problem ID must be a positive integer.');
  const problem = index.byId.get(Number(idValue));
  if (!problem) throw new ApiError(404, 'PROBLEM_NOT_FOUND', 'No problem exists with this ID.');

  const detailPath = path.resolve(dataRoot, 'problems', `${problem.slug}.json`);
  const problemsDir = path.resolve(dataRoot, 'problems');
  if (!detailPath.startsWith(`${problemsDir}${path.sep}`)) {
    throw new ApiError(503, 'DETAIL_UNAVAILABLE', 'Problem detail is unavailable.');
  }
  let detail;
  try {
    detail = JSON.parse(readFileSync(detailPath, 'utf8'));
  } catch (error) {
    console.error(`Unable to load problem detail for ${problem.slug}:`, error);
    throw new ApiError(503, 'DETAIL_UNAVAILABLE', 'Problem detail is unavailable.');
  }

  const rawStatement = typeof detail.statementMd === 'string' ? detail.statementMd.trim() : '';
  const hasStatementText = rawStatement.length > 0;
  const patternLabel = index.patternsById.get(problem.primary_pattern)?.label ?? problem.primary_pattern;
  const statementMd = hasStatementText
    ? detail.statementMd
    : buildMissingStatementFallbackMd(problem, {
        youtubeUrl: problem.youtube_url,
        leetcodeUrl: problem.leetcode_url,
        patternLabel
      });

  const enriched = {
    ...detail,
    statementMd,
    id: problem.id,
    source_id: problem.source_id,
    primary_pattern: problem.primary_pattern,
    sub_patterns: problem.sub_patterns,
    difficulty_score: problem.difficulty_score,
    estimated_minutes: problem.estimated_minutes,
    interview_frequency: problem.interview_frequency,
    has_statement: hasStatementText,
    quality_score: problem.quality_score,
    youtube_url: problem.youtube_url,
    leetcode_url: problem.leetcode_url,
    smart_context: problem.smart_context
  };
  const allowedFields = new Set(Object.keys(enriched));
  const fields = parseFields(req, allowedFields);
  const data = fields
    ? Object.fromEntries([...fields].map(field => [field, enriched[field]]))
    : enriched;
  return {
    count: 1,
    data,
    cacheControl: 'public, max-age=300, s-maxage=3600, stale-while-revalidate=600'
  };
}, 'public, max-age=300, s-maxage=3600, stale-while-revalidate=600');

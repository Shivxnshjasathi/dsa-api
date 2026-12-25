import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { attachEnrichment, hasSolution } from './problem-enrichment.mjs';
import { ApiError } from './response.mjs';

const indexPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../public/data/intelligence-index.json'
);
let cachedIndex;

export function loadIndex() {
  if (cachedIndex) return cachedIndex;

  let index;
  try {
    index = JSON.parse(readFileSync(indexPath, 'utf8'));
  } catch (error) {
    console.error('Unable to load generated intelligence index:', error);
    throw new ApiError(503, 'DATASET_UNAVAILABLE', 'The generated intelligence index is unavailable.');
  }

  if (
    index.schema_version !== 1 ||
    !Array.isArray(index.problems) ||
    index.problems.length !== index.total_problems ||
    index.total_problems !== 3907
  ) {
    throw new ApiError(503, 'DATASET_INVALID', 'The generated intelligence index failed its integrity check.');
  }

  const enrichedProblems = [];
  const byId = new Map();
  const bySlug = new Map();
  const byPattern = new Map();
  const byTopic = new Map();
  const byPatternDifficulty = new Map();
  let withStatementCount = 0;
  let withPythonJudgeCount = 0;
  let withSolutionCount = 0;

  for (const rawProblem of index.problems) {
    if (
      !Number.isSafeInteger(rawProblem.id) ||
      rawProblem.id < 1 ||
      rawProblem.id > index.total_problems ||
      !rawProblem.slug ||
      !rawProblem.smart_context ||
      byId.has(rawProblem.id) ||
      bySlug.has(rawProblem.slug) ||
      rawProblem.detail_path !== `/data/problems/${rawProblem.slug}.json`
    ) {
      throw new ApiError(503, 'DATASET_INVALID', 'The generated intelligence index failed its integrity check.');
    }
    const problem = attachEnrichment(rawProblem);
    if (problem.has_statement) withStatementCount += 1;
    if (problem.has_python_judge) withPythonJudgeCount += 1;
    if (hasSolution(problem)) withSolutionCount += 1;

    enrichedProblems.push(problem);
    byId.set(problem.id, problem);
    bySlug.set(problem.slug, problem);
    addToMap(byPattern, problem.primary_pattern, problem);
    for (const topic of problem.topics) addToMap(byTopic, topic, problem);
    addToMap(byPatternDifficulty, `${problem.primary_pattern}:${problem.difficulty}`, problem);
  }

  if (
    byId.size !== index.total_problems ||
    bySlug.size !== index.total_problems ||
    index.pattern_taxonomy.some(pattern => !pattern.problem_count)
  ) {
    throw new ApiError(503, 'DATASET_INVALID', 'The generated intelligence index failed its integrity check.');
  }

  cachedIndex = {
    ...index,
    problems: enrichedProblems,
    byId,
    bySlug,
    byPattern,
    byTopic,
    byPatternDifficulty,
    patternsById: new Map(index.pattern_taxonomy.map(pattern => [pattern.id, pattern])),
    integrity: {
      total_problems: index.total_problems,
      index_count_matches: true,
      unique_ids: byId.size === index.total_problems,
      unique_slugs: bySlug.size === index.total_problems,
      smart_context_complete: enrichedProblems.every(problem => problem.smart_context)
    },
    catalog_quality: {
      with_statement: withStatementCount,
      missing_statement: index.total_problems - withStatementCount,
      with_python_judge: withPythonJudgeCount,
      with_solution: withSolutionCount
    }
  };
  return cachedIndex;
}

function addToMap(map, key, value) {
  const entries = map.get(key) ?? [];
  entries.push(value);
  map.set(key, entries);
}

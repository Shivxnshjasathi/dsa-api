import assert from 'node:assert/strict';
import test from 'node:test';
import dailyHandler from '../api/daily.js';
import manifestHandler from '../api/manifest.js';
import problemsHandler from '../api/problems.js';
import problemDetailHandler from '../api/problems/[id].js';
import analyzeHandler from '../api/smart/analyze.js';
import roadmapHandler from '../api/roadmaps/[topic].js';
import hardSetHandler from '../api/roadmaps/[topic]/hard-set.js';
import patternSprintHandler from '../api/drills/pattern-sprint.js';
import parsonsHandler from '../api/drills/parsons.js';
import healthHandler from '../api/health.js';
import { loadIndex } from '../lib/index-store.mjs';

function responseMock() {
  return {
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    end() { this.ended = true; return this; }
  };
}

async function invoke(handler, url, query = {}, method = 'GET') {
  const res = responseMock();
  await handler({ method, url, query }, res);
  return res;
}

test('generated index covers the full catalog with unique IDs and complete graph links', () => {
  const index = loadIndex();
  assert.equal(index.total_problems, 3907);
  assert.equal(index.byId.size, 3907);
  assert.equal(index.bySlug.size, 3907);
  assert.equal(index.integrity.unique_ids, true);
  for (const problem of index.problems) {
    const links = problem.smart_context.next_harder_ids;
    assert.ok(links.length >= 2 && links.length <= 3);
    assert.ok(links.every(id => index.byId.has(id)));
    assert.ok(links.every(id =>
      index.byId.get(id).primary_pattern === problem.primary_pattern &&
      ['Easy', 'Medium', 'Hard'].indexOf(index.byId.get(id).difficulty) >=
        ['Easy', 'Medium', 'Hard'].indexOf(problem.difficulty)
    ));
    if (problem.smart_context.warmup_id !== null) {
      const warmup = index.byId.get(problem.smart_context.warmup_id);
      assert.equal(warmup.primary_pattern, problem.primary_pattern);
      assert.ok(warmup.difficulty_score < problem.difficulty_score);
    }
    assert.ok(problem.difficulty_score >= 1 && problem.difficulty_score <= 10);
    assert.ok(problem.estimated_minutes > 0);
    assert.ok(problem.interview_frequency >= 1 && problem.interview_frequency <= 10);
  }
});

test('problem list uses the envelope, compact fields, and validated pagination cursors', async () => {
  const first = await invoke(problemsHandler, '/api/problems?limit=2&fields=id,title');
  assert.equal(first.statusCode, 200);
  assert.equal(first.body.ok, true);
  assert.equal(first.body.meta.count, 2);
  assert.equal(first.body.data.total, 3907);
  assert.deepEqual(Object.keys(first.body.data.problems[0]).sort(), ['id', 'title']);
  assert.ok(first.body.data.next_cursor);

  const second = await invoke(
    problemsHandler,
    `/api/problems?limit=2&fields=id,title&cursor=${encodeURIComponent(first.body.data.next_cursor)}`
  );
  assert.equal(second.body.ok, true);
  assert.notEqual(first.body.data.problems[0].id, second.body.data.problems[0].id);

  const excluded = await invoke(problemsHandler, '/api/problems?limit=1&solved=1&exclude_solved=true');
  assert.equal(excluded.body.ok, true);
  assert.notEqual(excluded.body.data.problems[0].id, 1);
});

test('detail endpoint loads full data and adds stable smart context', async () => {
  const index = loadIndex();
  const problem = index.problems[0];
  const response = await invoke(problemDetailHandler, `/api/problems/${problem.id}`, { id: String(problem.id) });
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.data.id, problem.id);
  assert.equal(response.body.data.slug, problem.slug);
  assert.ok(response.body.data.statementMd);
  assert.ok(response.body.data.smart_context);

  const selected = await invoke(
    problemDetailHandler,
    `/api/problems/${problem.id}?fields=id,title,smart_context`,
    { id: String(problem.id) }
  );
  assert.deepEqual(Object.keys(selected.body.data).sort(), ['id', 'smart_context', 'title']);
});

test('stateless analysis, topic roadmaps, and hard-set unlocks use solved IDs', async () => {
  const index = loadIndex();
  const analysis = await invoke(analyzeHandler, '/api/smart/analyze?solved=1');
  assert.equal(analysis.body.ok, true);
  assert.ok(analysis.body.data.pattern_mastery.length > 0);
  assert.ok(analysis.body.data.top_recommendations.length <= 5);
  assert.ok(analysis.body.data.top_recommendations.every(item => item.why_recommended));

  const pattern = index.pattern_taxonomy.find(entry =>
    (index.byPattern.get(entry.id) ?? []).some(problem => problem.difficulty === 'Hard')
  );
  const locked = await invoke(
    hardSetHandler,
    `/api/roadmaps/${pattern.id}/hard-set`,
    { topic: pattern.id }
  );
  assert.equal(locked.statusCode, 403);
  assert.equal(locked.body.ok, false);

  const progress = await invoke(
    roadmapHandler,
    `/api/roadmaps/${pattern.id}?solved=${index.roadmaps[0].modules.find(module => module.pattern === pattern.id).problem_ids.join(',')}`,
    { topic: pattern.id }
  );
  assert.equal(progress.body.data.progress.core_complete, true);
  const practice = progress.body.data.stages.find(stage => stage.id === 'practice_medium');
  assert.ok(practice.returned <= 20);
  assert.ok(practice.total >= practice.returned);
  if (practice.next_offset !== null) {
    const nextPractice = await invoke(
      roadmapHandler,
      `/api/roadmaps/${pattern.id}?solved=${index.roadmaps[0].modules.find(module => module.pattern === pattern.id).problem_ids.join(',')}&limit=2&offset=2`,
      { topic: pattern.id }
    );
    const pageIds = nextPractice.body.data.stages
      .find(stage => stage.id === 'practice_medium').problem_ids;
    assert.equal(pageIds.length, 2);
    assert.notEqual(practice.problem_ids[0], pageIds[0]);
  }
  const coreIds = index.roadmaps[0].modules.find(module => module.pattern === pattern.id).problem_ids;
  const hardSet = await invoke(
    hardSetHandler,
    `/api/roadmaps/${pattern.id}/hard-set?solved=${coreIds.join(',')}&limit=3`,
    { topic: pattern.id }
  );
  assert.equal(hardSet.body.ok, true);
  assert.ok(hardSet.body.data.problems.length <= 3);
  assert.ok(hardSet.body.data.problems.every(problem => problem.difficulty === 'Hard'));
  assert.ok(hardSet.body.data.problems.every(problem => !coreIds.includes(problem.id)));

  const firstPage = await invoke(
    hardSetHandler,
    `/api/roadmaps/${pattern.id}/hard-set?solved=${coreIds.join(',')}&limit=1&offset=0`,
    { topic: pattern.id }
  );
  const secondPage = await invoke(
    hardSetHandler,
    `/api/roadmaps/${pattern.id}/hard-set?solved=${coreIds.join(',')}&limit=1&offset=1`,
    { topic: pattern.id }
  );
  assert.notEqual(firstPage.body.data.problems[0].id, secondPage.body.data.problems[0].id);

  const bossPair = index.related_pattern_pairs[0];
  const bossCoreIds = bossPair.flatMap(id =>
    index.roadmaps[0].modules.find(module => module.pattern === id).problem_ids
  );
  const bossMix = await invoke(
    hardSetHandler,
    `/api/roadmaps/${bossPair[0]}/hard-set?solved=${bossCoreIds.join(',')}&mode=boss&limit=4`,
    { topic: bossPair[0] }
  );
  assert.equal(bossMix.body.ok, true);
  assert.equal(bossMix.body.data.mode, 'boss');
  assert.equal(new Set(bossMix.body.data.problems.map(problem => problem.primary_pattern)).size, 2);
});

test('manifest, daily, drills, and health return the common response envelope', async () => {
  for (const [handler, url, query] of [
    [manifestHandler, '/api/manifest'],
    [dailyHandler, '/api/daily'],
    [healthHandler, '/api/health'],
    [patternSprintHandler, '/api/drills/pattern-sprint?topic=dp&count=4'],
    [parsonsHandler, '/api/drills/parsons?count=5']
  ]) {
    const response = await invoke(handler, url, query ?? {});
    assert.equal(response.statusCode, 200);
    assert.equal(response.body.ok, true);
    assert.equal(response.body.meta.version, '1.0.0');
    assert.ok(Object.hasOwn(response.body, 'data'));
  }

  const daily = await invoke(dailyHandler, '/api/daily');
  assert.equal(
    daily.body.data.problem.primary_pattern,
    daily.body.data.hard_bonus.primary_pattern
  );
  const sprint = await invoke(patternSprintHandler, '/api/drills/pattern-sprint?topic=dp&count=4');
  assert.equal(sprint.body.data.items.length, 4);
});

test('API rejects non-GET methods and invalid solved IDs with error envelopes', async () => {
  const method = await invoke(healthHandler, '/api/health', {}, 'POST');
  assert.equal(method.statusCode, 405);
  assert.equal(method.body.ok, false);
  assert.equal(method.body.meta.count, 0);

  const invalid = await invoke(analyzeHandler, '/api/smart/analyze?solved=99999');
  assert.equal(invalid.statusCode, 400);
  assert.equal(invalid.body.ok, false);
  assert.equal(invalid.body.error.code, 'INVALID_SOLVED_IDS');

  const bitmask = await invoke(
    analyzeHandler,
    '/api/smart/analyze?solved_bits=Ag&fields=solved_count'
  );
  assert.equal(bitmask.body.ok, true);
  assert.equal(bitmask.body.data.solved_count, 1);
});

test('missing-description problems return YouTube walkthrough link and Markdown fallback', async () => {
  const index = loadIndex();
  const missingProblem = index.problems.find(problem => !problem.has_statement);
  assert.ok(missingProblem, 'Expected at least one missing-statement problem in catalog');

  const response = await invoke(
    problemDetailHandler,
    `/api/problems/${missingProblem.id}`,
    { id: String(missingProblem.id) }
  );
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.data.has_statement, false);
  assert.ok(response.body.data.youtube_url.startsWith('https://www.youtube.com/results?search_query='));
  assert.ok(response.body.data.leetcode_url.includes(`/problems/${missingProblem.slug}/`));
  assert.ok(response.body.data.statementMd.includes(response.body.data.youtube_url));
  assert.ok(response.body.data.statementMd.includes('YouTube'));

  const completeProblem = index.problems.find(problem => problem.has_statement);
  const completeRes = await invoke(
    problemDetailHandler,
    `/api/problems/${completeProblem.id}`,
    { id: String(completeProblem.id) }
  );
  assert.equal(completeRes.body.data.has_statement, true);
  assert.ok(completeRes.body.data.youtube_url.startsWith('https://www.youtube.com/results?search_query='));
  assert.ok(!completeRes.body.data.statementMd.includes('Description not bundled locally'));
});

test('quality sorting, filtering, daily, random, pattern sprint, and ETag/304 work properly', async () => {
  const index = loadIndex();

  // Default /api/problems sorts by quality descending and supports has_statement & has_judge filters
  const qualityList = await invoke(
    problemsHandler,
    '/api/problems?limit=5&fields=id,title,quality_score,has_statement,youtube_url'
  );
  assert.equal(qualityList.statusCode, 200);
  assert.equal(qualityList.body.data.filters.sort, 'quality');
  const scores = qualityList.body.data.problems.map(item => item.quality_score);
  assert.ok(scores[0] >= scores[scores.length - 1]);
  assert.ok(qualityList.body.data.problems.every(item => item.has_statement === true));
  assert.ok(qualityList.body.data.problems.every(item => item.youtube_url.startsWith('https://www.youtube.com/')));

  const judgedOnly = await invoke(problemsHandler, '/api/problems?has_judge=true&limit=50&fields=id,has_python_judge');
  assert.equal(judgedOnly.statusCode, 200);
  assert.ok(judgedOnly.body.data.total > 0);
  assert.ok(judgedOnly.body.data.problems.every(item => item.has_python_judge === true));

  const badSort = await invoke(problemsHandler, '/api/problems?sort=invalid');
  assert.equal(badSort.statusCode, 400);
  assert.equal(badSort.body.error.code, 'INVALID_SORT');

  // /api/daily selects complete-statement problems
  const daily = await invoke(dailyHandler, '/api/daily');
  assert.equal(index.byId.get(daily.body.data.problem.id).has_statement, true);
  if (daily.body.data.hard_bonus) {
    assert.equal(index.byId.get(daily.body.data.hard_bonus.id).has_statement, true);
  }

  // Pattern sprint uses complete problems and includes related-pattern distractors
  const sprint = await invoke(patternSprintHandler, '/api/drills/pattern-sprint?topic=dp&count=5&seed=quality-test');
  assert.equal(sprint.statusCode, 200);
  assert.ok(sprint.body.data.items.every(item => index.byId.get(item.id).has_statement));
  assert.ok(
    sprint.body.data.items.every(item => item.options.some(option => option.id === 'graphs')),
    'DP pattern sprint items should include related pattern "graphs" as a realistic distractor'
  );

  // /api/health reports catalog_quality and emits ETag + 304 Not Modified on If-None-Match
  const health = await invoke(healthHandler, '/api/health');
  assert.equal(health.statusCode, 200);
  assert.ok(health.body.data.catalog_quality.with_statement > 3000);
  assert.ok(health.body.data.catalog_quality.missing_statement > 600);
  assert.equal(health.headers['X-Content-Type-Options'], 'nosniff');
  assert.ok(health.headers.ETag);

  const notModifiedRes = responseMock();
  await healthHandler(
    { method: 'GET', url: '/api/health', query: {}, headers: { 'if-none-match': health.headers.ETag } },
    notModifiedRes
  );
  assert.equal(notModifiedRes.statusCode, 304);
  assert.equal(notModifiedRes.ended, true);
});

test('seeded /api/random keeps a stable complete-first sequence across page-size changes', async () => {
  const { default: randomHandler } = await import('../api/random.js');
  const firstPage = await invoke(
    randomHandler,
    '/api/random?pattern=tries&difficulty=Easy&seed=page-size-test&count=3&offset=0'
  );
  assert.equal(firstPage.statusCode, 200);
  const secondPage = await invoke(
    randomHandler,
    `/api/random?pattern=tries&difficulty=Easy&seed=page-size-test&count=10&offset=${firstPage.body.data.nextOffset}`
  );
  assert.equal(secondPage.statusCode, 200);
  const combined = [...firstPage.body.data.problems, ...secondPage.body.data.problems];
  const slugs = combined.map(item => item.slug);
  assert.equal(new Set(slugs).size, slugs.length, 'Changing count across pages must not repeat problems');
});

test('pattern sprint exhausts all complete candidates before using incomplete fillers', async () => {
  const index = loadIndex();
  const easyTries = (index.byPattern.get('tries') ?? []).filter(problem => problem.difficulty === 'Easy');
  const completeEasyTries = easyTries.filter(problem => problem.has_statement).length;
  const requested = Math.min(easyTries.length, completeEasyTries + 1);
  const sprint = await invoke(
    patternSprintHandler,
    `/api/drills/pattern-sprint?pattern=tries&difficulty=Easy&count=${requested}&seed=quality-test`
  );
  assert.equal(sprint.statusCode, 200);
  const returnedComplete = sprint.body.data.items.filter(item => index.byId.get(item.id).has_statement).length;
  assert.equal(returnedComplete, completeEasyTries);
});

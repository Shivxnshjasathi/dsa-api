import { ApiError } from './response.mjs';
import { resolvePattern } from './query.mjs';

const difficultyRank = { Easy: 1, Medium: 2, Hard: 3 };

export function getPatternModule(index, patternId) {
  for (const roadmap of index.roadmaps) {
    const module = roadmap.modules.find(entry => entry.pattern === patternId);
    if (module) return module;
  }
  return null;
}

export function getCoreIds(index, patternId) {
  const module = getPatternModule(index, patternId);
  if (module?.problem_ids?.length) return module.problem_ids;
  return (index.byPattern.get(patternId) ?? [])
    .slice()
    .sort((a, b) => difficultyRank[a.difficulty] - difficultyRank[b.difficulty] || a.id - b.id)
    .slice(0, 8)
    .map(problem => problem.id);
}

export function getPatternProgress(index, patternId, solved) {
  const problems = index.byPattern.get(patternId) ?? [];
  const coreIds = getCoreIds(index, patternId);
  const practiceIds = problems.filter(problem => problem.difficulty === 'Medium').map(problem => problem.id);
  const hardIds = problems.filter(problem => problem.difficulty === 'Hard').map(problem => problem.id);
  const coreSolved = coreIds.filter(id => solved.has(id)).length;
  const mediumSolved = practiceIds.filter(id => solved.has(id)).length;
  const hardSolved = hardIds.filter(id => solved.has(id)).length;
  return {
    pattern_id: patternId,
    core_ids: coreIds,
    practice_ids: practiceIds,
    hard_ids: hardIds,
    core_solved: coreSolved,
    practice_solved: mediumSolved,
    hard_solved: hardSolved,
    core_complete: coreIds.length > 0 && coreSolved === coreIds.length,
    hard_complete: hardIds.length > 0 && hardSolved === hardIds.length,
    mastery_percent: percentage(problems.filter(problem => solved.has(problem.id)).length, problems.length)
  };
}

export function analyzeLearner(index, solved) {
  const patternProgress = index.pattern_taxonomy.map(pattern => {
    const progress = getPatternProgress(index, pattern.id, solved);
    const missingHardAfterCore = progress.core_complete && progress.hard_solved < progress.hard_ids.length;
    return {
      pattern_id: pattern.id,
      id: pattern.id,
      label: pattern.label,
      mastery_percent: progress.mastery_percent,
      solved: (index.byPattern.get(pattern.id) ?? []).filter(problem => solved.has(problem.id)).length,
      total: pattern.problem_count,
      core_solved: progress.core_solved,
      core_total: progress.core_ids.length,
      skipped_tiers: [
        ...(progress.core_complete && progress.practice_solved < progress.practice_ids.length ? ['practice_medium'] : []),
        ...(missingHardAfterCore ? ['hard_gauntlet'] : [])
      ],
      core_complete: progress.core_complete,
      hard_remaining: progress.hard_ids.length - progress.hard_solved,
      core_ids: progress.core_ids,
      practice_ids: progress.practice_ids,
      hard_ids: progress.hard_ids
    };
  });
  const topicMastery = index.topic_taxonomy.map(topic => {
    const problems = index.byTopic.get(topic.name) ?? [];
    const completed = problems.filter(problem => solved.has(problem.id)).length;
    return {
      topic: topic.name,
      mastery_percent: percentage(completed, problems.length),
      solved: completed,
      total: problems.length
    };
  });

  const recommendations = rankRecommendations(index, solved, patternProgress);
  const weakest = [...patternProgress]
    .sort((a, b) => a.mastery_percent - b.mastery_percent || a.id.localeCompare(b.id))
    .slice(0, 5)
    .map(({ id, label, mastery_percent, solved: solvedCount, total, skipped_tiers }) => ({
      id,
      label,
      mastery_percent,
      solved: solvedCount,
      total,
      skipped_tiers
    }));

  const hardReady = patternProgress.some(progress => progress.core_complete && progress.hard_remaining > 0);
  const allCoreComplete = patternProgress.every(progress => progress.core_complete);
  const allHardComplete = patternProgress.every(progress => progress.hard_remaining === 0);
  return {
    solved_count: solved.size,
    topic_mastery: topicMastery,
    pattern_mastery: patternProgress.map(({ id, label, mastery_percent, solved: solvedCount, total }) => ({
      id, label, mastery_percent, solved: solvedCount, total
    })),
    weakest_patterns: weakest,
    current_readiness_tier: hardReady
      ? 'hard_gauntlet'
      : allCoreComplete && allHardComplete
        ? 'boss_mix'
        : 'learn_core',
    top_recommendations: recommendations.slice(0, 5)
  };
}

function rankRecommendations(index, solved, progressList) {
  const entries = [];
  for (const progress of progressList) {
    const metadata = index.patternsById.get(progress.pattern_id);
    const problems = index.byPattern.get(progress.pattern_id) ?? [];
    let stage;
    let candidates;
    if (!progress.core_complete) {
      stage = 'learn_core';
      candidates = progress.core_ids
        .filter(id => !solved.has(id))
        .map(id => index.byId.get(id));
    } else {
      const hardRemaining = problems.filter(problem => problem.difficulty === 'Hard' && !solved.has(problem.id));
      if (hardRemaining.length) {
        stage = 'hard_gauntlet';
        candidates = rankHardProblems(hardRemaining);
      } else {
        stage = 'practice_medium';
        candidates = problems.filter(problem => problem.difficulty === 'Medium' && !solved.has(problem.id));
      }
    }

    for (const problem of candidates) {
      entries.push({
        problem,
        stage,
        patternId: progress.pattern_id,
        patternLabel: metadata.label,
        masteryPercent: progress.mastery_percent,
        interviewFrequency: metadata.interview_frequency
      });
    }
  }

  entries.sort((a, b) =>
    Number(b.problem.has_statement) - Number(a.problem.has_statement) ||
    stagePriority(b.stage) - stagePriority(a.stage) ||
    a.masteryPercent - b.masteryPercent ||
    b.interviewFrequency - a.interviewFrequency ||
    b.problem.quality_score - a.problem.quality_score ||
    a.problem.difficulty_score - b.problem.difficulty_score ||
    a.problem.id - b.problem.id
  );
  const selected = [];
  const usedPatterns = new Set();
  for (const entry of entries) {
    if (usedPatterns.has(entry.patternId)) continue;
    selected.push(entry);
    usedPatterns.add(entry.patternId);
    if (selected.length === 5) return selected.map(recommendationRecord);
  }
  for (const entry of entries) {
    if (selected.some(current => current.problem.id === entry.problem.id)) continue;
    selected.push(entry);
    if (selected.length === 5) break;
  }
  return selected.map(recommendationRecord);
}

function recommendationRecord(entry) {
  const stageReason = entry.stage === 'learn_core'
    ? 'Continue Learn (Core)'
    : entry.stage === 'hard_gauntlet'
      ? 'Learn (Core) is complete; move into the Hard Gauntlet'
      : 'The unsolved Hard set is complete; strengthen Medium practice';
  return {
    id: entry.problem.id,
    slug: entry.problem.slug,
    title: entry.problem.title,
    difficulty: entry.problem.difficulty,
    primary_pattern: entry.problem.primary_pattern,
    difficulty_score: entry.problem.difficulty_score,
    estimated_minutes: entry.problem.estimated_minutes,
    why_recommended: `${stageReason} for ${entry.patternLabel} (${entry.masteryPercent}% overall mastery).`
  };
}

function stagePriority(stage) {
  return { learn_core: 1, practice_medium: 2, hard_gauntlet: 3 }[stage] ?? 0;
}

export function buildRoadmap(index, topic, solved, { limit = 20, offset = 0 } = {}) {
  const patternId = resolvePattern(index, topic);
  const metadata = index.patternsById.get(patternId);
  const progress = getPatternProgress(index, patternId, solved);
  const module = getPatternModule(index, patternId);
  const practiceProblems = (index.byPattern.get(patternId) ?? [])
    .filter(problem => problem.difficulty === 'Medium')
    .sort((a, b) =>
      Number(b.has_statement) - Number(a.has_statement) ||
      b.quality_score - a.quality_score ||
      a.difficulty_score - b.difficulty_score ||
      a.id - b.id
    );
  const practicePage = practiceProblems.slice(offset, offset + limit);
  const hardRemaining = rankHardProblems(
    (index.byPattern.get(patternId) ?? [])
      .filter(problem => problem.difficulty === 'Hard' && !solved.has(problem.id))
  ).slice(0, 10);
  const bossPair = findBossPair(index, patternId);
  const bossUnlocked = bossPair !== null &&
    bossPair.patterns.every(id => getPatternProgress(index, id, solved).core_complete);
  const bossProblems = bossPair
    ? bossPair.patterns.flatMap(id => index.byPattern.get(id) ?? [])
      .filter(problem => problem.difficulty === 'Hard')
    : [];
  const bossCompleted = bossProblems.filter(problem => solved.has(problem.id)).length;
  const hardCompleted = progress.hard_ids.filter(id => solved.has(id)).length;
  const stages = [
    {
      id: 'learn_core',
      title: 'Learn (Core)',
      problem_ids: progress.core_ids,
      completed: progress.core_solved,
      total: progress.core_ids.length,
      complete: progress.core_complete,
      guidance_md: module?.concept_card_md ?? null,
      key_templates_md: module?.key_templates_md ?? null
    },
    {
      id: 'practice_medium',
      title: 'Practice (Medium)',
      problem_ids: practicePage.map(problem => problem.id),
      completed: practiceProblems.filter(problem => solved.has(problem.id)).length,
      total: practiceProblems.length,
      returned: practicePage.length,
      next_offset: offset + practicePage.length < practiceProblems.length
        ? offset + practicePage.length
        : null
    },
    {
      id: 'hard_gauntlet',
      title: 'Hard Gauntlet (Post-Learn)',
      unlocked: progress.core_complete,
      problem_ids: progress.core_complete ? hardRemaining.map(problem => problem.id) : [],
      completed: hardCompleted,
      total: progress.hard_ids.length,
      remaining_count: progress.core_complete
        ? progress.hard_ids.filter(id => !solved.has(id)).length
        : progress.hard_ids.length
    },
    {
      id: 'boss_mix',
      title: 'Boss Mix (Multi-Pattern Hard)',
      unlocked: bossUnlocked,
      patterns: bossPair?.patterns ?? [],
      completed: bossCompleted,
      total: bossProblems.length,
      remaining_count: bossProblems.length - bossCompleted,
      problem_ids: bossUnlocked ? makeBossMix(index, bossPair.patterns, solved, 10).map(problem => problem.id) : []
    }
  ];
  return {
    topic: { id: patternId, label: metadata.label },
    stages,
    progress: {
      mastery_percent: progress.mastery_percent,
      core_complete: progress.core_complete,
      hard_remaining: progress.hard_ids.filter(id => !solved.has(id)).length
    }
  };
}

export function buildHardSet(index, patternId, solved, { limit, mode, offset = 0 }) {
  const progress = getPatternProgress(index, patternId, solved);
  let patterns = [patternId];
  if (mode === 'boss') {
    const pair = findBossPair(index, patternId);
    if (!pair) throw new ApiError(404, 'BOSS_SET_UNAVAILABLE', 'No configured linked pattern pair exists for this topic.');
    patterns = pair.patterns;
    const incomplete = patterns.filter(id => !getPatternProgress(index, id, solved).core_complete);
    if (incomplete.length) {
      throw new ApiError(403, 'BOSS_SET_LOCKED', 'Complete Learn (Core) in both linked patterns to unlock the Boss Mix.');
    }
  } else if (mode !== 'hard') {
    throw new ApiError(400, 'INVALID_MODE', '"mode" must be "hard" or "boss".');
  } else if (!progress.core_complete) {
    throw new ApiError(403, 'HARD_SET_LOCKED', 'Complete Learn (Core) for this topic before unlocking its Hard Gauntlet.');
  }

  const pool = patterns.flatMap(pattern => index.byPattern.get(pattern) ?? [])
    .filter(problem => problem.difficulty === 'Hard' && !solved.has(problem.id));
  const ordered = mode === 'boss'
    ? makeBossMixFromPool(pool, patterns)
    : rankHardProblems(pool);
  const totalAvailable = ordered.length;
  const selected = ordered.slice(offset, offset + limit);
  return {
    mode,
    topic: index.patternsById.get(patternId).label,
    patterns: patterns.map(id => ({ id, label: index.patternsById.get(id).label })),
    total_available: totalAvailable,
    returned: selected.length,
    next_offset: offset + selected.length < totalAvailable ? offset + selected.length : null,
    problems: selected.map((problem, rank) => ({
      id: problem.id,
      slug: problem.slug,
      title: problem.title,
      difficulty: problem.difficulty,
      primary_pattern: problem.primary_pattern,
      difficulty_score: problem.difficulty_score,
      estimated_minutes: problem.estimated_minutes,
      time_target_minutes: problem.estimated_minutes + 15,
      interview_frequency: problem.interview_frequency,
      tier: tierForRank(offset + rank, totalAvailable),
      pattern_twist: problem.sub_patterns,
      why_recommended: `Unsolved Hard problem selected from the ${index.patternsById.get(problem.primary_pattern).label} progression.`
    }))
  };
}

export function findBossPair(index, patternId) {
  const pair = index.related_pattern_pairs.find(([left, right]) => left === patternId || right === patternId);
  if (!pair) return null;
  return { patterns: pair };
}

function makeBossMix(index, patterns, solved, limit) {
  const pool = patterns.flatMap(pattern => index.byPattern.get(pattern) ?? [])
    .filter(problem => problem.difficulty === 'Hard' && !solved.has(problem.id));
  return makeBossMixFromPool(rankHardProblems(pool), patterns).slice(0, limit);
}

function makeBossMixFromPool(pool, patterns) {
  const groups = patterns.map(pattern => pool.filter(problem => problem.primary_pattern === pattern));
  const mixed = [];
  for (let cursor = 0; groups.some(group => cursor < group.length); cursor += 1) {
    for (const group of groups) {
      if (group[cursor]) mixed.push(group[cursor]);
    }
  }
  return mixed;
}

function rankHardProblems(problems) {
  return [...problems].sort((a, b) =>
    Number(b.has_statement) - Number(a.has_statement) ||
    b.quality_score - a.quality_score ||
    a.difficulty_score - b.difficulty_score ||
    (b.acceptance_rate ?? -1) - (a.acceptance_rate ?? -1) ||
    b.interview_frequency - a.interview_frequency ||
    a.id - b.id
  );
}

function tierForRank(rank, total) {
  if (total <= 1 || rank < Math.ceil(total * 0.25)) return 'Approachable Hard';
  if (rank >= Math.floor(total * 0.8)) return 'Interview Boss';
  return 'Hard Progression';
}

function percentage(completed, total) {
  return total ? Math.round((completed / total) * 100) : 0;
}

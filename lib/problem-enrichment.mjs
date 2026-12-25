export function hasStatement(problem) {
  return !problem?.quality_flags?.includes('missing-statement');
}

export function hasSolution(problem) {
  return !problem?.quality_flags?.includes('missing-solution');
}

export function hasTopics(problem) {
  return (
    !problem?.quality_flags?.includes('missing-topics') &&
    Array.isArray(problem?.topics) &&
    problem.topics.length > 0
  );
}

export function problemQualityScore(problem) {
  let score = 0;
  if (hasStatement(problem)) score += 40;
  if (problem.has_python_judge || problem.verification_status === 'python-judge-verified') {
    score += 25;
  }
  if (hasSolution(problem)) score += 15;
  if (hasTopics(problem)) score += 8;

  const freq = Number.isFinite(problem.interview_frequency)
    ? Math.min(10, Math.max(0, problem.interview_frequency))
    : 5;
  score += Math.round((freq / 10) * 8);

  if (
    Number.isFinite(problem.acceptance_rate) &&
    problem.acceptance_rate >= 20 &&
    problem.acceptance_rate <= 80
  ) {
    score += 4;
  }

  return Math.max(0, Math.min(100, score));
}

export function buildYoutubeUrl(problem) {
  const title = (problem?.title ?? problem?.slug ?? '').trim();
  const query = `LeetCode ${title} explanation python`;
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
}

export function buildLeetcodeUrl(problem) {
  return `https://leetcode.com/problems/${problem.slug}/`;
}

export function buildMissingStatementFallbackMd(problem, { youtubeUrl, leetcodeUrl, patternLabel } = {}) {
  const resolvedYoutube = youtubeUrl ?? buildYoutubeUrl(problem);
  const resolvedLeetcode = leetcodeUrl ?? buildLeetcodeUrl(problem);
  const pattern = patternLabel ?? problem.primary_pattern ?? problem.pattern ?? 'DSA';
  const topics = Array.isArray(problem.topics) && problem.topics.length
    ? problem.topics.join(', ')
    : pattern;
  const smartHint = problem.smart_context?.smart_hint;
  const commonTrap = problem.smart_context?.common_trap;

  const lines = [
    '> **Description not bundled locally** — watch a step-by-step walkthrough or open the original problem below.',
    '',
    `- **YouTube Walkthrough:** [Watch "${problem.title}" Explanation on YouTube](${resolvedYoutube})`,
    `- **Original Problem:** [Open "${problem.title}" on LeetCode](${resolvedLeetcode})`,
    '',
    '### Problem Overview',
    `- **Difficulty:** ${problem.difficulty}`,
    `- **Primary Pattern:** ${pattern}`,
    `- **Topics:** ${topics}`
  ];

  if (smartHint) {
    lines.push('', '### Approach Hint', smartHint);
  }
  if (commonTrap) {
    lines.push('', '### Common Pitfall', commonTrap);
  }

  return lines.join('\n');
}

export function attachEnrichment(problem) {
  const statementPresent = hasStatement(problem);
  return {
    ...problem,
    has_statement: statementPresent,
    quality_score: problemQualityScore(problem),
    youtube_url: buildYoutubeUrl(problem),
    leetcode_url: buildLeetcodeUrl(problem)
  };
}

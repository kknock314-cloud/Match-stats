/**
 * Authoritative Cricket Statistical Rules & 6-Ball Over Mathematics
 */

export function isValidBowlingOverNotation(oversValue) {
  if (oversValue === null || oversValue === undefined || oversValue === '') return false;
  const str = String(oversValue).trim();
  if (!/^\d+(?:\.\d)?$/.test(str)) return false;
  const parts = str.split('.');
  const completed = parseInt(parts[0], 10);
  if (!Number.isFinite(completed) || completed < 0) return false;
  if (parts.length === 2) {
    const balls = parseInt(parts[1], 10);
    if (balls < 0 || balls > 5) return false;
  }
  return true;
}

export function isValidFowOverNotation(overValue) {
  if (overValue === null || overValue === undefined || overValue === '') return false;
  const str = String(overValue).trim();
  if (!/^\d+(?:\.\d)?$/.test(str)) return false;
  const parts = str.split('.');
  if (parts.length === 2) {
    const balls = parseInt(parts[1], 10);
    return balls >= 0 && balls <= 6;
  }
  return true;
}

export function oversToBalls(oversValue) {
  if (!isValidBowlingOverNotation(oversValue)) return null;
  const str = String(oversValue).trim();
  const [ovPart, ballPart] = str.split('.');
  const completedOvers = parseInt(ovPart, 10);
  const partialBalls = ballPart !== undefined ? parseInt(ballPart, 10) : 0;
  return completedOvers * 6 + partialBalls;
}

export function ballsToOvers(totalBalls) {
  if (!Number.isInteger(totalBalls) || totalBalls < 0) return null;
  const overs = Math.floor(totalBalls / 6);
  const balls = totalBalls % 6;
  return `${overs}.${balls}`;
}

export function computeStrikeRate(runs, balls) {
  if (!Number.isInteger(runs) || !Number.isInteger(balls) || runs < 0 || balls < 0) return null;
  if (balls === 0) return runs === 0 ? 0 : null;
  return Number(((runs / balls) * 100).toFixed(2));
}

export function computeEconomyRate(runs, oversValue) {
  if (!Number.isInteger(runs) || runs < 0) return null;
  const legalBalls = oversToBalls(oversValue);
  if (legalBalls === null || legalBalls <= 0) return null;
  return Number((runs / (legalBalls / 6)).toFixed(2));
}

export function isNonNegativeInteger(val) {
  return typeof val === 'number' && Number.isInteger(val) && val >= 0;
}

export function isValidNumericValue(val) {
  return typeof val === 'number' && Number.isFinite(val) && val >= 0;
}

export function validatePlayerNameText(name) {
  const clean = String(name || '').trim();
  if (clean.length < 2) return { valid: false, reason: 'player_name_too_short' };
  if (/\d/.test(clean)) return { valid: false, reason: 'player_name_contains_merged_digits' };
  if (!/[A-Za-z]{2,}/.test(clean)) return { valid: false, reason: 'player_name_missing_letters' };

  const forbidden = /^(extras|total|did\s*not\s*bat|batter|bowler|fall\s*of\s*wickets?|powerplay|partnerships?|mandatory|batting|not\s*out|cricbuzz\s*fan\s*poll)$/i;
  if (forbidden.test(clean)) {
    return { valid: false, reason: 'non_player_keyword_in_name_slot' };
  }
  return { valid: true, reason: null };
}

export function classifyDismissalStatus(dismissalText) {
  const clean = String(dismissalText || '').trim().toLowerCase();
  if (!clean) return 'unknown';
  if (/^not\s*out\b/.test(clean)) return 'not_out';
  if (/^retired\s*hurt\b/.test(clean)) return 'retired_hurt';
  if (/^retired\s*not\s*out\b/.test(clean)) return 'retired_not_out';
  if (/^retired\s*out\b/.test(clean)) return 'retired_out';
  if (/^absent\s*hurt\b/.test(clean)) return 'absent_hurt';
  if (/^did\s*not\s*bat\b|^dnb\b/.test(clean)) return 'dnb';
  if (/^(c\s|c\s*&\s*b|b\s|lbw\b|st\s|run\s*out|hit\s*wicket|obstructing|timed\s*out)/.test(clean)) {
    return 'out';
  }
  return 'unknown';
}

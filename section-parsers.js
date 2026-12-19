/**
 * Auxiliary Scorecard Section Parsers
 * Parses Innings Headers, Extras, Total, Did Not Bat, Fall of Wickets, Powerplay, Partnerships.
 */

import { isValidFowOverNotation } from './cricket-rules.js';

export function parseInningsHeaderLine(text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  const m = clean.match(/^(.+?)\s+(\d{1,3})\s*[-\/]\s*(\d{1,2})\s*\(\s*(\d{1,3}(?:\.\d)?)\s*\)/);
  if (!m) return null;
  return {
    team: m[1].trim(),
    runs: parseInt(m[2], 10),
    wickets: parseInt(m[3], 10),
    overs: parseFloat(m[4]),
    rawText: clean,
  };
}

export function parseExtrasLine(text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!/^extras\b/i.test(clean)) return null;

  const totalMatch = clean.match(/^extras\s+(\d+)/i);
  const byes = extractBreakdownInt(clean, /\bb\s*(\d+)/i);
  const legByes = extractBreakdownInt(clean, /\blb\s*(\d+)/i);
  const wides = extractBreakdownInt(clean, /\bw\s*(\d+)/i);
  const noBalls = extractBreakdownInt(clean, /\bnb\s*(\d+)/i);
  const penalty = extractBreakdownInt(clean, /\bp\s*(\d+)/i);

  const total = totalMatch ? parseInt(totalMatch[1], 10) : null;
  const breakdownSum =
    byes !== null && legByes !== null && wides !== null && noBalls !== null && penalty !== null
      ? byes + legByes + wides + noBalls + penalty
      : null;

  return {
    total,
    byes,
    legByes,
    wides,
    noBalls,
    penalty,
    breakdownMatchesTotal: total !== null && breakdownSum !== null ? total === breakdownSum : null,
    rawText: clean,
  };
}

export function parseTotalLine(text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!/^total\b/i.test(clean)) return null;

  const m = clean.match(/total\s+(\d{1,3})(?:\s*[-\/]\s*(\d{1,2}))?\s*\(\s*(\d{1,3}(?:\.\d)?)\s*(?:ov|overs)?\s*\)/i);
  if (!m) {
    return { runs: null, wickets: null, overs: null, rawText: clean, validationStatus: 'uncertain' };
  }
  return {
    runs: parseInt(m[1], 10),
    wickets: m[2] !== undefined ? parseInt(m[2], 10) : null,
    overs: parseFloat(m[3]),
    rawText: clean,
    validationStatus: 'valid',
  };
}

export function parseDidNotBatLine(text) {
  const clean = String(text || '')
    .replace(/^did\s*not\s*bat\s*:?\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return [];
  return clean
    .split(/,\s*/)
    .map((name) => name.replace(/\((c|wk|c\s*&\s*wk)\)/gi, '').trim())
    .filter((name) => name.length >= 2 && /[A-Za-z]/.test(name));
}

export function parseFallOfWicketsRow(cells, rawLineText = '') {
  const player = String(cells.player?.text || '').trim();
  const scoreRaw = String(cells.score?.text || '').replace(/\s+/g, '');
  const overRaw = String(cells.over?.text || '').trim();

  const scoreMatch = scoreRaw.match(/^(\d{1,3})[-\/](\d{1,2})$/);
  const score = scoreMatch ? parseInt(scoreMatch[1], 10) : null;
  const wicketNumber = scoreMatch ? parseInt(scoreMatch[2], 10) : null;
  const overValid = isValidFowOverNotation(overRaw);

  return {
    player,
    score,
    wicketNumber,
    over: overValid ? parseFloat(overRaw) : null,
    overRaw,
    validationStatus: player && score !== null && wicketNumber !== null && overValid ? 'valid' : 'uncertain',
    rawText: rawLineText || `${player} ${scoreRaw} ${overRaw}`.trim(),
  };
}

export function parsePowerplayRow(rawLineText) {
  const clean = String(rawLineText || '').replace(/\s+/g, ' ').trim();
  const m = clean.match(/^(mandatory|batting|bowling|powerplay\s*\d*)\s+(\d+(?:\.\d)?)\s*[-–]\s*(\d+(?:\.\d)?)\s+(\d+)$/i);
  if (!m) return null;
  return {
    type: m[1].trim(),
    overStart: parseFloat(m[2]),
    overEnd: parseFloat(m[3]),
    runs: parseInt(m[4], 10),
    rawText: clean,
  };
}

export function parsePartnershipRow(rawLineText) {
  const clean = String(rawLineText || '').replace(/\s+/g, ' ').trim();
  const m = clean.match(
    /^([A-Za-z.'\-\s]+?)\s+(\d+)\s*\(\s*(\d+)\s*\)\s+(\d+)\s*\(\s*(\d+)\s*\)\s+([A-Za-z.'\-\s]+?)\s+(\d+)\s*\(\s*(\d+)\s*\)$/
  );
  if (!m) return null;
  return {
    leftPlayer: m[1].trim(),
    leftRuns: parseInt(m[2], 10),
    leftBalls: parseInt(m[3], 10),
    partnershipRuns: parseInt(m[4], 10),
    partnershipBalls: parseInt(m[5], 10),
    rightPlayer: m[6].trim(),
    rightRuns: parseInt(m[7], 10),
    rightBalls: parseInt(m[8], 10),
    rawText: clean,
  };
}

function extractBreakdownInt(text, regex) {
  const m = text.match(regex);
  return m ? parseInt(m[1], 10) : null;
}

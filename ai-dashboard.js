/**
 * PitchStats Pro — AI Cricket Analysis, Prediction & Trading Dashboard UI
 * Lightweight, zero-dependency, mobile-first interactive dashboard with inline SVG charts.
 */

import {
    generateFullIntelligenceReport,
    runEngineSelfTests
} from './ai-cricket-engine.js';

const state = {
    rootEl: null,
    onMatchClick: null,
    allMatches: [],
    filteredMatches: [],
    filterContext: {},
    teamA: '',
    teamB: '',
    battingFirstTeam: '', // '' | 'A' | 'B'
    phaseInnings: 'inn1', // 'inn1' | 'inn2'
    live: {
        enabled: false,
        innings: 1,
        battingSide: 'A',
        runs: '',
        wickets: '',
        overs: '',
        target: '',
        recentOversRuns: '',
        recentOversWkts: ''
    },
    oddsA: '',
    oddsB: '',
    lastTeamsSignature: '',
    initialized: false
};

function esc(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function confBadgeClass(conf) {
    if (!conf) return 'low';
    if (conf.level === 'HIGH') return 'high';
    if (conf.level === 'MEDIUM') return 'med';
    return 'low';
}

function fmtVal(v, suffix = '') {
    return (v === null || v === undefined || v === '' || Number.isNaN(v)) ? '-' : `${v}${suffix}`;
}

function fmtDelta(v, suffix = '') {
    if (v === null || v === undefined || Number.isNaN(v)) return '<span class="aid-delta-flat">-</span>';
    const cls = v > 0 ? 'aid-delta-pos' : (v < 0 ? 'aid-delta-neg' : 'aid-delta-flat');
    return `<span class="${cls}">${v > 0 ? '+' : ''}${v}${suffix}</span>`;
}

// ============================================================================
// SVG CHART RENDERERS (Pure SVG, Mobile-Optimized, Zero External Libs)
// ============================================================================

function renderVenueSparklineSvg(series, parScore) {
    if (!Array.isArray(series) || series.length < 2) {
        return '<div class="aid-kpi-sub">Need at least 2 matches with 1st innings scores to plot trend.</div>';
    }
    const w = 320, h = 96, padL = 28, padR = 10, padT = 12, padB = 20;
    const vals = series.map(d => d.inn1);
    const minV = Math.max(0, Math.min(...vals, parScore ?? Infinity) - 12);
    const maxV = Math.max(...vals, parScore ?? 0) + 12;
    const span = Math.max(1, maxV - minV);

    const xAt = (i) => padL + (i / Math.max(1, series.length - 1)) * (w - padL - padR);
    const yAt = (v) => padT + (1 - (v - minV) / span) * (h - padT - padB);

    const pts = series.map((d, i) => `${xAt(i).toFixed(1)},${yAt(d.inn1).toFixed(1)}`).join(' ');
    const areaPts = `${padL},${h - padB} ${pts} ${xAt(series.length - 1).toFixed(1)},${h - padB}`;
    const parY = parScore !== null ? yAt(parScore).toFixed(1) : null;

    const dots = series.map((d, i) => {
        const cx = xAt(i).toFixed(1);
        const cy = yAt(d.inn1).toFixed(1);
        const fill = d.result === 'CHASE' ? '#38bdf8' : '#facc15';
        return `<circle cx="${cx}" cy="${cy}" r="3.2" fill="${fill}" stroke="#07090e" stroke-width="1.2"><title>#${esc(d.matchNo)}: 1st ${d.inn1}, 2nd ${d.inn2}</title></circle>`;
    }).join('');

    return `
        <svg class="aid-svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="Venue 1st innings score trend">
            <defs>
                <linearGradient id="aidSparkGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stop-color="#facc15" stop-opacity="0.32"/>
                    <stop offset="100%" stop-color="#facc15" stop-opacity="0.01"/>
                </linearGradient>
            </defs>
            <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${h - padB}" stroke="rgba(255,255,255,0.12)" stroke-width="1"/>
            <line x1="${padL}" y1="${h - padB}" x2="${w - padR}" y2="${h - padB}" stroke="rgba(255,255,255,0.12)" stroke-width="1"/>
            <text x="${padL - 4}" y="${padT + 4}" text-anchor="end" fill="#94a3b8" font-size="8.5">${Math.round(maxV)}</text>
            <text x="${padL - 4}" y="${h - padB}" text-anchor="end" fill="#94a3b8" font-size="8.5">${Math.round(minV)}</text>
            ${parY ? `<line x1="${padL}" y1="${parY}" x2="${w - padR}" y2="${parY}" stroke="#34d399" stroke-dasharray="3,3" stroke-width="1"/><text x="${w - padR}" y="${Number(parY) - 3}" text-anchor="end" fill="#34d399" font-size="8">Par ${parScore}</text>` : ''}
            <polygon points="${areaPts}" fill="url(#aidSparkGrad)"/>
            <polyline fill="none" stroke="#facc15" stroke-width="2" stroke-linejoin="round" points="${pts}"/>
            ${dots}
            <text x="${padL}" y="${h - 4}" fill="#64748b" font-size="8">Older (#${esc(series[0].matchNo)})</text>
            <text x="${w - padR}" y="${h - 4}" text-anchor="end" fill="#64748b" font-size="8">Latest (#${esc(series[series.length - 1].matchNo)})</text>
        </svg>
    `;
}

function renderPhaseComparisonSvg(innPhases, basePhases) {
    const groups = [
        { key: 'powerplay', label: '1–6o (PP)' },
        { key: 'middle', label: '7–15o (Mid)' },
        { key: 'death', label: '16–20o (Death)' }
    ];
    const allNums = groups.flatMap(g => [innPhases[g.key]?.avgRuns ?? 0, basePhases[g.key]?.avgRuns ?? 0]);
    const maxVal = Math.max(40, ...allNums) * 1.15;
    const w = 320, h = 112, padL = 24, padR = 10, padT = 16, padB = 22;
    const plotH = h - padT - padB;
    const colW = (w - padL - padR) / groups.length;

    const bars = groups.map((g, idx) => {
        const scopeV = innPhases[g.key]?.avgRuns ?? 0;
        const baseV = basePhases[g.key]?.avgRuns ?? 0;
        const cx = padL + idx * colW + colW / 2;
        const bw = 22;
        const h1 = (scopeV / maxVal) * plotH;
        const h2 = (baseV / maxVal) * plotH;
        const y1 = padT + (plotH - h1);
        const y2 = padT + (plotH - h2);

        return `
            <rect x="${(cx - bw - 2).toFixed(1)}" y="${y1.toFixed(1)}" width="${bw}" height="${Math.max(2, h1).toFixed(1)}" rx="4" fill="#facc15"/>
            <text x="${(cx - bw / 2 - 2).toFixed(1)}" y="${(y1 - 3).toFixed(1)}" text-anchor="middle" fill="#fde047" font-size="8.5" font-weight="700">${scopeV > 0 ? Math.round(scopeV) : '-'}</text>
            <rect x="${(cx + 2).toFixed(1)}" y="${y2.toFixed(1)}" width="${bw}" height="${Math.max(2, h2).toFixed(1)}" rx="4" fill="#38bdf8" fill-opacity="0.65"/>
            <text x="${(cx + bw / 2 + 2).toFixed(1)}" y="${(y2 - 3).toFixed(1)}" text-anchor="middle" fill="#7dd3fc" font-size="8.5">${baseV > 0 ? Math.round(baseV) : '-'}</text>
            <text x="${cx.toFixed(1)}" y="${h - 6}" text-anchor="middle" fill="#cbd5e1" font-size="9" font-weight="700">${g.label}</text>
        `;
    }).join('');

    return `
        <svg class="aid-svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="Phase runs comparison">
            <line x1="${padL}" y1="${h - padB}" x2="${w - padR}" y2="${h - padB}" stroke="rgba(255,255,255,0.12)" stroke-width="1"/>
            ${bars}
        </svg>
    `;
}

function renderLiveCurveSvg(curve, liveState, target) {
    if (!Array.isArray(curve) || curve.length === 0) return '';
    const w = 320, h = 108, padL = 28, padR = 12, padT = 12, padB = 20;
    const maxOv = curve[curve.length - 1].over;
    const maxY = Math.max(
        curve[curve.length - 1].expectedCumRuns,
        liveState?.runs ?? 0,
        target ?? 0
    ) * 1.1;
    const xAt = (ov) => padL + (ov / Math.max(1, maxOv)) * (w - padL - padR);
    const yAt = (r) => padT + (1 - r / Math.max(1, maxY)) * (h - padT - padB);

    const expPts = `0,0 ` + curve.map(c => `${c.over},${c.expectedCumRuns}`).join(' ');
    const polyPts = expPts.trim().split(' ').map(pair => {
        const [ov, r] = pair.split(',').map(Number);
        return `${xAt(ov).toFixed(1)},${yAt(r).toFixed(1)}`;
    }).join(' ');

    const curOvExact = liveState ? (liveState.ballsBowled / 6) : 0;
    const liveX = xAt(curOvExact).toFixed(1);
    const liveY = yAt(liveState?.runs ?? 0).toFixed(1);

    return `
        <svg class="aid-svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="Live scoring worm vs venue expected curve">
            <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${h - padB}" stroke="rgba(255,255,255,0.12)" stroke-width="1"/>
            <line x1="${padL}" y1="${h - padB}" x2="${w - padR}" y2="${h - padB}" stroke="rgba(255,255,255,0.12)" stroke-width="1"/>
            <text x="${padL - 4}" y="${padT + 4}" text-anchor="end" fill="#94a3b8" font-size="8">${Math.round(maxY)}</text>
            <text x="${padL - 4}" y="${h - padB}" text-anchor="end" fill="#94a3b8" font-size="8">0</text>
            ${target ? `<line x1="${padL}" y1="${yAt(target).toFixed(1)}" x2="${w - padR}" y2="${yAt(target).toFixed(1)}" stroke="#f87171" stroke-dasharray="3,3" stroke-width="1"/><text x="${w - padR}" y="${(yAt(target) - 3).toFixed(1)}" text-anchor="end" fill="#f87171" font-size="8">Target ${target}</text>` : ''}
            <polyline fill="none" stroke="#38bdf8" stroke-width="1.8" stroke-dasharray="4,2" points="${polyPts}"/>
            ${liveState ? `
                <line x1="${padL}" y1="${h - padB}" x2="${liveX}" y2="${liveY}" stroke="#facc15" stroke-width="2.2"/>
                <circle cx="${liveX}" cy="${liveY}" r="4.2" fill="#facc15" stroke="#050608" stroke-width="1.4"/>
                <text x="${Math.min(w - 50, Number(liveX) + 6).toFixed(1)}" y="${Math.max(padT + 9, Number(liveY) - 6).toFixed(1)}" fill="#fde047" font-size="8.5" font-weight="800">${liveState.runs}/${liveState.wickets} (${liveState.overs}o)</text>
            ` : ''}
            <text x="${padL}" y="${h - 4}" fill="#64748b" font-size="8">0 ov</text>
            <text x="${xAt(maxOv / 2).toFixed(1)}" y="${h - 4}" text-anchor="middle" fill="#64748b" font-size="8">${Math.round(maxOv / 2)} ov</text>
            <text x="${w - padR}" y="${h - 4}" text-anchor="end" fill="#64748b" font-size="8">${maxOv} ov</text>
        </svg>
    `;
}

function renderOverRpoBarsSvg(curve) {
    if (!Array.isArray(curve) || curve.length === 0) return '';
    const slice = curve.slice(0, 20);
    const w = 320, h = 84, padL = 20, padR = 6, padT = 10, padB = 18;
    const maxRpo = Math.max(10, ...slice.map(c => c.expectedOverRuns)) * 1.12;
    const plotH = h - padT - padB;
    const step = (w - padL - padR) / slice.length;

    const rects = slice.map((c, i) => {
        const bh = (c.expectedOverRuns / maxRpo) * plotH;
        const x = padL + i * step + 1.5;
        const y = padT + (plotH - bh);
        const fill = c.over <= 6 ? '#38bdf8' : (c.over <= 15 ? '#facc15' : '#34d399');
        const showTick = c.over === 1 || c.over === 6 || c.over === 10 || c.over === 15 || c.over === 20;
        return `
            <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${Math.max(3, step - 3).toFixed(1)}" height="${Math.max(2, bh).toFixed(1)}" rx="2" fill="${fill}" fill-opacity="0.85">
                <title>Over ${c.over}: ${c.expectedOverRuns} exp RPO</title>
            </rect>
            ${showTick ? `<text x="${(x + (step - 3) / 2).toFixed(1)}" y="${h - 4}" text-anchor="middle" fill="#94a3b8" font-size="8">${c.over}</text>` : ''}
        `;
    }).join('');

    return `
        <svg class="aid-svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="Over-by-over expected RPO trend">
            <text x="${padL - 3}" y="${padT + 4}" text-anchor="end" fill="#94a3b8" font-size="8">${Math.round(maxRpo)}</text>
            <line x1="${padL}" y1="${h - padB}" x2="${w - padR}" y2="${h - padB}" stroke="rgba(255,255,255,0.1)" stroke-width="1"/>
            ${rects}
        </svg>
    `;
}

// ============================================================================
// SHELL CONSTRUCTION (Built once so inputs never lose keyboard focus)
// ============================================================================

function buildShell(root) {
    root.innerHTML = `
        <div class="aid-root">
            <!-- 1. EXECUTIVE AI MATCH INTELLIGENCE -->
            <section class="aid-hero" id="aidHeroOut"></section>

            <!-- 2. MATCHUP & WIN PROBABILITY STUDIO -->
            <details class="aid-acc" open>
                <summary class="aid-acc-sum">
                    <div class="aid-acc-left">
                        <span class="aid-acc-title">🎯 Matchup & Win Probability</span>
                    </div>
                    <div class="aid-acc-right">
                        <span class="aid-badge model">AI MODEL</span>
                        <span class="aid-chev">▾</span>
                    </div>
                </summary>
                <div class="aid-acc-body">
                    <div class="aid-control-row">
                        <div class="aid-field">
                            <label>Team A</label>
                            <select id="aidSelectTeamA"><option value="">Select Team A...</option></select>
                        </div>
                        <button type="button" class="aid-swap-btn" id="aidSwapTeamsBtn" title="Swap Teams" aria-label="Swap Teams">⇄</button>
                        <div class="aid-field">
                            <label>Team B</label>
                            <select id="aidSelectTeamB"><option value="">Select Team B...</option></select>
                        </div>
                    </div>
                    <div class="aid-field">
                        <label>Toss / Batting First</label>
                        <div class="aid-pills" id="aidTossPills">
                            <button type="button" class="aid-pill-btn active" data-toss="">Pre-Toss</button>
                            <button type="button" class="aid-pill-btn" data-toss="A" id="aidTossBtnA">Team A Bat 1st</button>
                            <button type="button" class="aid-pill-btn" data-toss="B" id="aidTossBtnB">Team B Bat 1st</button>
                        </div>
                    </div>
                    <div id="aidWinProbOut"></div>
                </div>
            </details>

            <!-- 3. SCORE PREDICTION -->
            <details class="aid-acc" open>
                <summary class="aid-acc-sum">
                    <div class="aid-acc-left">
                        <span class="aid-acc-title">📈 Score Prediction & Par</span>
                    </div>
                    <div class="aid-acc-right">
                        <span class="aid-badge model">AI MODEL</span>
                        <span class="aid-chev">▾</span>
                    </div>
                </summary>
                <div class="aid-acc-body" id="aidScoreOut"></div>
            </details>

            <!-- 4. PITCH ANALYSIS -->
            <details class="aid-acc">
                <summary class="aid-acc-sum">
                    <div class="aid-acc-left">
                        <span class="aid-acc-title">🌱 Pitch & Surface Analysis</span>
                    </div>
                    <div class="aid-acc-right">
                        <span class="aid-badge actual">ACTUAL DATA</span>
                        <span class="aid-chev">▾</span>
                    </div>
                </summary>
                <div class="aid-acc-body" id="aidPitchOut"></div>
            </details>

            <!-- 5. VENUE INTELLIGENCE -->
            <details class="aid-acc">
                <summary class="aid-acc-sum">
                    <div class="aid-acc-left">
                        <span class="aid-acc-title">🏟️ Venue Intelligence & Trend</span>
                    </div>
                    <div class="aid-acc-right">
                        <span class="aid-badge actual">ACTUAL DATA</span>
                        <span class="aid-chev">▾</span>
                    </div>
                </summary>
                <div class="aid-acc-body" id="aidVenueOut"></div>
            </details>

            <!-- 6. PHASE-WISE ANALYSIS -->
            <details class="aid-acc">
                <summary class="aid-acc-sum">
                    <div class="aid-acc-left">
                        <span class="aid-acc-title">⏱️ Phase-Wise Breakdown</span>
                    </div>
                    <div class="aid-acc-right">
                        <span class="aid-badge actual">NON-CUMULATIVE</span>
                        <span class="aid-chev">▾</span>
                    </div>
                </summary>
                <div class="aid-acc-body">
                    <div class="aid-pills" id="aidPhaseInnPills">
                        <button type="button" class="aid-pill-btn active" data-ph-inn="inn1">1st Innings Phases</button>
                        <button type="button" class="aid-pill-btn" data-ph-inn="inn2">2nd Innings Phases</button>
                    </div>
                    <div id="aidPhaseOut"></div>
                </div>
            </details>

            <!-- 7. TEAM COMPARISON & HEAD-TO-HEAD -->
            <details class="aid-acc">
                <summary class="aid-acc-sum">
                    <div class="aid-acc-left">
                        <span class="aid-acc-title">⚔️ Team Comparison & H2H</span>
                    </div>
                    <div class="aid-acc-right">
                        <span class="aid-badge actual">ACTUAL DATA</span>
                        <span class="aid-chev">▾</span>
                    </div>
                </summary>
                <div class="aid-acc-body" id="aidTeamCmpOut"></div>
            </details>

            <!-- 8. LIVE MATCH ANALYSIS CONSOLE -->
            <details class="aid-acc">
                <summary class="aid-acc-sum">
                    <div class="aid-acc-left">
                        <span class="aid-acc-title">📡 Live Match Analysis</span>
                    </div>
                    <div class="aid-acc-right">
                        <span class="aid-badge live" id="aidLiveStatusBadge">STANDBY</span>
                        <span class="aid-chev">▾</span>
                    </div>
                </summary>
                <div class="aid-acc-body">
                    <div class="aid-switch-row">
                        <span style="font-size:11.5px;font-weight:700;">Live Projection & Momentum Console</span>
                        <button type="button" class="aid-toggle-btn" id="aidLiveToggleBtn">OFF</button>
                    </div>
                    <div id="aidLiveInputsWrap" style="display:none; flex-direction:column; gap:8px;">
                        <div class="aid-grid-2">
                            <div class="aid-field">
                                <label>Innings</label>
                                <select id="aidLiveInnings">
                                    <option value="1">1st Innings</option>
                                    <option value="2">2nd Innings (Chase)</option>
                                </select>
                            </div>
                            <div class="aid-field">
                                <label>Batting Side</label>
                                <select id="aidLiveBatSide">
                                    <option value="A">Team A Batting</option>
                                    <option value="B">Team B Batting</option>
                                </select>
                            </div>
                        </div>
                        <div class="aid-grid-4">
                            <div class="aid-field"><label>Runs</label><input type="number" id="aidLiveRuns" min="0" placeholder="86"></div>
                            <div class="aid-field"><label>Wkts</label><input type="number" id="aidLiveWkts" min="0" max="10" placeholder="2"></div>
                            <div class="aid-field"><label>Overs</label><input type="number" step="0.1" id="aidLiveOvers" min="0" placeholder="10.2"></div>
                            <div class="aid-field"><label>Target</label><input type="number" id="aidLiveTarget" min="1" placeholder="2nd inn"></div>
                        </div>
                        <div class="aid-grid-2">
                            <div class="aid-field"><label>Last 2 Ov Runs (Opt)</label><input type="number" id="aidLiveRecRuns" min="0" placeholder="e.g. 22"></div>
                            <div class="aid-field"><label>Last 2 Ov Wkts (Opt)</label><input type="number" id="aidLiveRecWkts" min="0" max="10" placeholder="e.g. 0"></div>
                        </div>
                    </div>
                    <div id="aidLiveOut"></div>
                </div>
            </details>

            <!-- 9. ADVANCED TRADING INTELLIGENCE -->
            <details class="aid-acc">
                <summary class="aid-acc-sum">
                    <div class="aid-acc-left">
                        <span class="aid-acc-title">💹 Trading Intelligence & Odds</span>
                    </div>
                    <div class="aid-acc-right">
                        <span class="aid-badge trading">TRADING</span>
                        <span class="aid-chev">▾</span>
                    </div>
                </summary>
                <div class="aid-acc-body">
                    <div class="aid-grid-2">
                        <div class="aid-field">
                            <label id="aidOddsALbl">Team A Odds (Dec / Paise)</label>
                            <input type="number" step="0.01" id="aidOddsA" placeholder="e.g. 1.85 or 85">
                        </div>
                        <div class="aid-field">
                            <label id="aidOddsBLbl">Team B Odds (Dec / Paise)</label>
                            <input type="number" step="0.01" id="aidOddsB" placeholder="e.g. 2.10 or 110">
                        </div>
                    </div>
                    <div id="aidTradingOut"></div>
                </div>
            </details>

            <!-- 10. HISTORICAL MATCH SIMILARITY -->
            <details class="aid-acc">
                <summary class="aid-acc-sum">
                    <div class="aid-acc-left">
                        <span class="aid-acc-title">🧭 Historical Match Similarity</span>
                    </div>
                    <div class="aid-acc-right">
                        <span class="aid-badge actual">TOP 5 MATCHES</span>
                        <span class="aid-chev">▾</span>
                    </div>
                </summary>
                <div class="aid-acc-body" id="aidSimilarOut"></div>
            </details>

            <!-- 11. DATA ACCURACY & DIAGNOSTICS FOOTER -->
            <div class="aid-footer-bar" id="aidDiagOut"></div>
        </div>
    `;

    wireShellEvents(root);
}

function wireShellEvents(root) {
    const selA = root.querySelector('#aidSelectTeamA');
    const selB = root.querySelector('#aidSelectTeamB');
    const swapBtn = root.querySelector('#aidSwapTeamsBtn');

    selA.addEventListener('change', () => {
        state.teamA = selA.value;
        recomputeAndRender();
    });
    selB.addEventListener('change', () => {
        state.teamB = selB.value;
        recomputeAndRender();
    });
    swapBtn.addEventListener('click', () => {
        const tmp = state.teamA;
        state.teamA = state.teamB;
        state.teamB = tmp;
        selA.value = state.teamA;
        selB.value = state.teamB;
        if (state.battingFirstTeam === 'A') state.battingFirstTeam = 'B';
        else if (state.battingFirstTeam === 'B') state.battingFirstTeam = 'A';
        syncTossPills(root);
        recomputeAndRender();
    });

    root.querySelectorAll('#aidTossPills .aid-pill-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            state.battingFirstTeam = btn.getAttribute('data-toss') || '';
            syncTossPills(root);
            recomputeAndRender();
        });
    });

    root.querySelectorAll('#aidPhaseInnPills .aid-pill-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            state.phaseInnings = btn.getAttribute('data-ph-inn') || 'inn1';
            root.querySelectorAll('#aidPhaseInnPills .aid-pill-btn').forEach(b => {
                b.classList.toggle('active', b === btn);
            });
            recomputeAndRender();
        });
    });

    const liveToggle = root.querySelector('#aidLiveToggleBtn');
    const liveWrap = root.querySelector('#aidLiveInputsWrap');
    liveToggle.addEventListener('click', () => {
        state.live.enabled = !state.live.enabled;
        liveToggle.classList.toggle('on', state.live.enabled);
        liveToggle.textContent = state.live.enabled ? 'LIVE ON' : 'OFF';
        liveWrap.style.display = state.live.enabled ? 'flex' : 'none';
        const badge = root.querySelector('#aidLiveStatusBadge');
        if (badge) badge.textContent = state.live.enabled ? 'ACTIVE' : 'STANDBY';
        recomputeAndRender();
    });

    const bindInput = (id, setter) => {
        const el = root.querySelector(id);
        if (!el) return;
        const evt = el.tagName === 'SELECT' ? 'change' : 'input';
        el.addEventListener(evt, () => {
            setter(el.value);
            recomputeAndRender();
        });
    };

    bindInput('#aidLiveInnings', v => { state.live.innings = Number(v) || 1; });
    bindInput('#aidLiveBatSide', v => { state.live.battingSide = v || 'A'; });
    bindInput('#aidLiveRuns', v => { state.live.runs = v; });
    bindInput('#aidLiveWkts', v => { state.live.wickets = v; });
    bindInput('#aidLiveOvers', v => { state.live.overs = v; });
    bindInput('#aidLiveTarget', v => { state.live.target = v; });
    bindInput('#aidLiveRecRuns', v => { state.live.recentOversRuns = v; });
    bindInput('#aidLiveRecWkts', v => { state.live.recentOversWkts = v; });
    bindInput('#aidOddsA', v => { state.oddsA = v; });
    bindInput('#aidOddsB', v => { state.oddsB = v; });

    // Delegate clicks on similar / H2H match cards and self-test button
    root.addEventListener('click', (e) => {
        const matchCard = e.target.closest('[data-aid-match-id]');
        if (matchCard && typeof state.onMatchClick === 'function') {
            const id = matchCard.getAttribute('data-aid-match-id');
            if (id) state.onMatchClick(id);
            return;
        }
        const testBtn = e.target.closest('#aidRunTestsBtn');
        if (testBtn) {
            const res = runEngineSelfTests();
            const out = root.querySelector('#aidTestResultTxt');
            if (out) {
                out.innerHTML = res.allPassed
                    ? `<span style="color:#34d399;font-weight:700;">✔ All ${res.passed}/${res.total} statistical & math tests passed</span>`
                    : `<span style="color:#f87171;font-weight:700;">✖ ${res.passed}/${res.total} tests passed</span>`;
            }
        }
    });
}

function syncTossPills(root) {
    root.querySelectorAll('#aidTossPills .aid-pill-btn').forEach(b => {
        b.classList.toggle('active', (b.getAttribute('data-toss') || '') === state.battingFirstTeam);
    });
}

function syncTeamDropdowns(root, allTeams) {
    const sig = allTeams.join('|');
    if (sig === state.lastTeamsSignature) return;
    state.lastTeamsSignature = sig;

    const selA = root.querySelector('#aidSelectTeamA');
    const selB = root.querySelector('#aidSelectTeamB');
    if (!selA || !selB) return;

    const opts = allTeams.map(t => `<option value="${esc(t)}">${esc(t)}</option>`).join('');
    selA.innerHTML = `<option value="">Select Team A...</option>${opts}`;
    selB.innerHTML = `<option value="">Select Team B...</option>${opts}`;

    if (allTeams.includes(state.teamA)) selA.value = state.teamA;
    else state.teamA = '';
    if (allTeams.includes(state.teamB)) selB.value = state.teamB;
    else state.teamB = '';

    // Smart auto-pick from filtered Team if Team A not yet chosen
    const filterTeamQ = String(state.filterContext.team || '').trim().toLowerCase();
    if (!state.teamA && filterTeamQ) {
        const matched = allTeams.find(t => t.toLowerCase().includes(filterTeamQ));
        if (matched) {
            state.teamA = matched;
            selA.value = matched;
        }
    }
}

// ============================================================================
// SECTION RENDERERS
// ============================================================================

function renderHero(root, rep) {
    const el = root.querySelector('#aidHeroOut');
    if (!el) return;
    const conf = rep.venue.confidence;
    const scopeLbl = [
        rep.meta.format,
        state.filterContext.league ? state.filterContext.league.toUpperCase() : '',
        state.filterContext.venue ? state.filterContext.venue.toUpperCase() : '',
        state.filterContext.team ? state.filterContext.team.toUpperCase() : ''
    ].filter(Boolean).join(' • ');

    el.innerHTML = `
        <div class="aid-hero-head">
            <span class="aid-hero-title">🧠 AI Match Intelligence</span>
            <div class="aid-hero-meta">
                <span class="aid-badge actual">n=${rep.meta.filteredSampleSize} / ${rep.meta.totalDbMatches} DB</span>
                <span class="aid-badge ${confBadgeClass(conf)}">${esc(conf.label)} Conf (${conf.score}%)</span>
            </div>
        </div>
        <div style="font-size:10px;color:#94a3b8;font-weight:600;margin-top:-4px;">Scope: ${esc(scopeLbl || 'ALL MATCHES')}</div>
        ${conf.warning ? `<div class="aid-warn-strip"><span>⚠️</span><span>${esc(conf.warning)}</span></div>` : ''}
        <div class="aid-insight-list">
            ${rep.insights.map(ins => {
                const cls = ins.type === 'stat' ? 'actual' : (ins.type === 'pred' ? 'model' : (ins.type === 'trade' ? 'trading' : 'warn'));
                return `<div class="aid-insight-item"><span class="aid-badge ${cls}">${esc(ins.badge)}</span><span>${esc(ins.text)}</span></div>`;
            }).join('')}
        </div>
    `;
}

function renderWinProbability(root, rep) {
    const el = root.querySelector('#aidWinProbOut');
    if (!el) return;

    const btnA = root.querySelector('#aidTossBtnA');
    const btnB = root.querySelector('#aidTossBtnB');
    const lblA = root.querySelector('#aidOddsALbl');
    const lblB = root.querySelector('#aidOddsBLbl');
    const nameA = state.teamA || 'Team A';
    const nameB = state.teamB || 'Team B';
    if (btnA) btnA.textContent = `${nameA} Bat 1st`;
    if (btnB) btnB.textContent = `${nameB} Bat 1st`;
    if (lblA) lblA.textContent = `${nameA} Odds (Dec / Paise)`;
    if (lblB) lblB.textContent = `${nameB} Odds (Dec / Paise)`;

    const wp = rep.winProbability;
    if (!wp || !wp.available) {
        el.innerHTML = `<div class="aid-alert neutral">Select both <strong>Team A</strong> and <strong>Team B</strong> above to unlock Pre-Match Win Probability, Toss Impact, Head-to-Head, and Odds Edge calculations.</div>`;
        return;
    }

    el.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:2px;">
            <span style="font-size:10px;color:#9ca3af;font-weight:700;">STATISTICAL WIN PROBABILITY</span>
            <span class="aid-badge ${confBadgeClass(wp.confidence)}">${esc(wp.confidence.label)} Conf (n=${wp.confidence.sampleSize})</span>
        </div>
        ${wp.confidence.warning ? `<div class="aid-warn-strip"><span>⚠️</span><span>${esc(wp.confidence.warning)}</span></div>` : ''}
        <div class="aid-bar-block">
            <div class="aid-bar-labels">
                <span style="color:#facc15;">${esc(wp.teamA)} · ${wp.teamAProb}%</span>
                <span style="color:#38bdf8;">${wp.teamBProb}% · ${esc(wp.teamB)}</span>
            </div>
            <div class="aid-bar-track lg">
                <div class="aid-bar-seg-a" style="width:${wp.teamAProb}%"></div>
                <div class="aid-bar-seg-b" style="width:${wp.teamBProb}%"></div>
            </div>
        </div>

        <div class="aid-grid-3">
            <div class="aid-kpi">
                <span class="aid-kpi-lbl">Pre-Toss (${esc(wp.teamA)})</span>
                <span class="aid-kpi-val gold">${wp.tossImpact.preTossA}%</span>
                <span class="aid-kpi-sub">Neutral baseline</span>
            </div>
            <div class="aid-kpi">
                <span class="aid-kpi-lbl">If ${esc(wp.teamA)} Bat 1st</span>
                <span class="aid-kpi-val">${wp.tossImpact.ifABatsFirstA}%</span>
                <span class="aid-kpi-sub">Toss swing ${wp.tossImpact.swingPct}%</span>
            </div>
            <div class="aid-kpi">
                <span class="aid-kpi-lbl">If ${esc(wp.teamB)} Bat 1st</span>
                <span class="aid-kpi-val sky">${wp.tossImpact.ifBBatsFirstA}%</span>
                <span class="aid-kpi-sub">${esc(wp.teamA)} chase %</span>
            </div>
        </div>

        <div class="aid-kpi">
            <span class="aid-kpi-lbl">Toss Impact & Venue Role Edge</span>
            <span class="aid-kpi-sub" style="color:#e2e8f0;font-weight:600;">${esc(wp.tossImpact.preferredRole)}</span>
            <span class="aid-kpi-sub">Venue Bat-1st: ${fmtVal(wp.battingFirstAdvantage.batFirstWinPct, '%')} vs Chase: ${fmtVal(wp.battingFirstAdvantage.chaseWinPct, '%')} (n=${wp.battingFirstAdvantage.decided} decided)</span>
        </div>

        ${wp.reasoning.length ? `
            <div class="aid-list">
                <div style="font-size:9.5px;font-weight:800;color:#9ca3af;letter-spacing:0.4px;text-transform:uppercase;">Statistical Reasoning Factors</div>
                ${wp.reasoning.map(f => `
                    <div class="aid-list-row">
                        <div class="aid-list-top">
                            <span>${esc(f.factor)}</span>
                            <span class="aid-badge ${f.favors === wp.teamA ? 'model' : 'actual'}">Favors ${esc(f.favors)}</span>
                        </div>
                        <div class="aid-list-sub">${esc(f.detail)}</div>
                    </div>
                `).join('')}
            </div>
        ` : `<div class="aid-kpi-sub">Teams are evenly matched across available statistical factors.</div>`}
    `;
}

function renderScorePrediction(root, rep) {
    const el = root.querySelector('#aidScoreOut');
    if (!el) return;
    const sp = rep.scorePrediction;
    const pp = sp.phaseProjections;

    el.innerHTML = `
        ${sp.confidence.warning ? `<div class="aid-warn-strip"><span>⚠️</span><span>${esc(sp.confidence.warning)}</span></div>` : ''}
        <div class="aid-grid-3">
            <div class="aid-kpi highlight">
                <span class="aid-kpi-lbl">Expected 1st Inn</span>
                <span class="aid-kpi-val gold">${sp.expectedFirstInnings}</span>
                <span class="aid-kpi-sub">Range: ${sp.expectedRange.low}–${sp.expectedRange.high}</span>
            </div>
            <div class="aid-kpi emerald">
                <span class="aid-kpi-lbl">Historical Par</span>
                <span class="aid-kpi-val emerald">${sp.parScore}</span>
                <span class="aid-kpi-sub">Sample n=${sp.sampleSize}</span>
            </div>
            <div class="aid-kpi">
                <span class="aid-kpi-lbl">Spread (σ)</span>
                <span class="aid-kpi-val">±${sp.breakdown.effectiveStdDev}</span>
                <span class="aid-kpi-sub">${esc(sp.confidence.label)} Conf</span>
            </div>
        </div>

        <div class="aid-grid-3">
            <div class="aid-kpi coral">
                <span class="aid-kpi-lbl">Minimum / Low</span>
                <span class="aid-kpi-val coral">${sp.scenarios.minimum.score}</span>
                <span class="aid-kpi-sub">${esc(sp.scenarios.minimum.label)}</span>
            </div>
            <div class="aid-kpi">
                <span class="aid-kpi-lbl">Normal</span>
                <span class="aid-kpi-val gold">${sp.scenarios.normal.score}</span>
                <span class="aid-kpi-sub">${esc(sp.scenarios.normal.label)}</span>
            </div>
            <div class="aid-kpi emerald">
                <span class="aid-kpi-lbl">High-Scoring</span>
                <span class="aid-kpi-val emerald">${sp.scenarios.highScoring.score}</span>
                <span class="aid-kpi-sub">${esc(sp.scenarios.highScoring.label)}</span>
            </div>
        </div>

        <div class="aid-kpi">
            <span class="aid-kpi-lbl">Projected 1st Innings Phases (Sum = ${pp.powerplay.runs + pp.middle.runs + pp.death.runs})</span>
            <div class="aid-grid-3" style="margin-top:5px;">
                <div><div style="font-size:9px;color:#38bdf8;font-weight:700;">PP (1–6)</div><div style="font-size:15px;font-weight:800;">${pp.powerplay.runs}</div><div class="aid-kpi-sub">${pp.powerplay.rpo} RPO</div></div>
                <div><div style="font-size:9px;color:#facc15;font-weight:700;">MID (7–15)</div><div style="font-size:15px;font-weight:800;">${pp.middle.runs}</div><div class="aid-kpi-sub">${pp.mid1.runs}+${pp.mid2.runs} (${pp.middle.rpo} RPO)</div></div>
                <div><div style="font-size:9px;color:#34d399;font-weight:700;">DEATH (16–20)</div><div style="font-size:15px;font-weight:800;">${pp.death.runs}</div><div class="aid-kpi-sub">${pp.death.rpo} RPO</div></div>
            </div>
        </div>

        <div class="aid-kpi-sub">
            <strong>Model Formula:</strong> Venue Anchor ${sp.breakdown.venueAnchor}
            • Bat Adj ${sp.breakdown.battingAdj >= 0 ? '+' : ''}${sp.breakdown.battingAdj}
            • Bowl Adj ${sp.breakdown.bowlingAdj >= 0 ? '+' : ''}${sp.breakdown.bowlingAdj}
            • Trend Adj ${sp.breakdown.trendAdj >= 0 ? '+' : ''}${sp.breakdown.trendAdj}.
            Par basis: ${esc(sp.parNote)}.
        </div>
    `;
}

function renderPitchAnalysis(root, rep) {
    const el = root.querySelector('#aidPitchOut');
    if (!el) return;
    const p = rep.pitch;
    if (p.sampleSize === 0) {
        el.innerHTML = `<div class="aid-alert neutral">No scorecards in current filter scope.</div>`;
        return;
    }

    const ps = p.paceVsSpin;
    const batIdx = p.battingVsBowling.battingIndex;
    const stripCls = p.freshVsUsed.status === 'USED' ? 'warn' : (p.freshVsUsed.status === 'FRESH' ? 'high' : 'actual');

    el.innerHTML = `
        <div class="aid-bar-block">
            <div class="aid-bar-labels">
                <span style="color:#facc15;">${esc(p.battingVsBowling.verdict)}</span>
                <span style="color:#94a3b8;">Bat Index ${batIdx}/100</span>
            </div>
            <div class="aid-bar-track">
                <div class="aid-bar-seg-a" style="width:${batIdx}%"></div>
                <div class="aid-bar-seg-b" style="width:${100 - batIdx}%"></div>
            </div>
            <div class="aid-kpi-sub">${esc(p.battingVsBowling.detail)}</div>
        </div>

        ${ps.available ? `
            <div class="aid-bar-block">
                <div class="aid-bar-labels">
                    <span style="color:#c084fc;">Pace ${ps.pacePct}% (${ps.totalPaceWkts}W)</span>
                    <span style="color:#34d399;">Spin ${ps.spinPct}% (${ps.totalSpinWkts}W)</span>
                </div>
                <div class="aid-bar-track">
                    <div class="aid-bar-seg-violet" style="width:${ps.pacePct}%"></div>
                    <div class="aid-bar-seg-emerald" style="width:${ps.spinPct}%"></div>
                </div>
                <div class="aid-kpi-sub">
                    ${esc(ps.verdict)} (n=${ps.sampleMatches}m) • 1st Inn: ${ps.inn1PaceAvg}P/${ps.inn1SpinAvg}S • 2nd Inn: ${ps.inn2PaceAvg}P/${ps.inn2SpinAvg}S
                    ${ps.spinShift2nd !== null ? ` • 2nd Inn Spin Shift: ${ps.spinShift2nd >= 0 ? '+' : ''}${ps.spinShift2nd}%` : ''}
                </div>
            </div>
        ` : `<div class="aid-alert neutral">Pace vs Spin breakdown unavailable (enter Pacers/Spinners wickets in scorecards).</div>`}

        <div class="aid-grid-2">
            <div class="aid-kpi">
                <div style="display:flex;justify-content:space-between;align-items:center;">
                    <span class="aid-kpi-lbl">Fresh vs Used Strip</span>
                    <span class="aid-badge ${stripCls}">${esc(p.freshVsUsed.status)}</span>
                </div>
                <span class="aid-kpi-sub" style="color:#e2e8f0;margin-top:3px;">${esc(p.freshVsUsed.label)}</span>
                ${p.freshVsUsed.wearIndicator ? `<span class="aid-kpi-sub">${esc(p.freshVsUsed.wearIndicator)}</span>` : ''}
            </div>
            <div class="aid-kpi">
                <span class="aid-kpi-lbl">1st vs 2nd Innings Edge</span>
                <span class="aid-kpi-sub" style="color:#facc15;font-weight:700;margin-top:2px;">${esc(p.inningsAdvantage.verdict)}</span>
                <span class="aid-kpi-sub">Avg Wkts: 1st ${fmtVal(p.inningsAdvantage.avg1stWkts)} vs 2nd ${fmtVal(p.inningsAdvantage.avg2ndWkts)}${p.inningsAdvantage.rpoShift2nd !== null ? ` • 2nd RPO ${p.inningsAdvantage.rpoShift2nd >= 0 ? '+' : ''}${p.inningsAdvantage.rpoShift2nd}` : ''}</span>
            </div>
        </div>

        <div class="aid-kpi">
            <span class="aid-kpi-lbl">Expected Scoring Conditions</span>
            <span style="font-size:12.5px;font-weight:800;color:#f8fafc;">${esc(p.scoringConditions.tier)} (Avg 1st: ${p.scoringConditions.expectedAvg1st})</span>
            ${p.scoringConditions.tags.length ? `
                <div class="aid-sim-chips" style="margin-top:4px;">
                    ${p.scoringConditions.tags.map(t => `<span class="aid-chip">🌱 ${esc(t.tag)} (${t.pct}%)</span>`).join('')}
                </div>
            ` : `<span class="aid-kpi-sub">No Pitch Condition tags logged in this filter yet.</span>`}
        </div>
    `;
}

function renderVenueIntelligence(root, rep) {
    const el = root.querySelector('#aidVenueOut');
    if (!el) return;
    const v = rep.venue;
    if (v.sampleSize === 0) {
        el.innerHTML = `<div class="aid-alert neutral">No venue scorecards available in current filter scope.</div>`;
        return;
    }

    const batPct = v.batFirstWinPct ?? 50;
    const chPct = v.chaseWinPct ?? 50;

    el.innerHTML = `
        <div class="aid-grid-3">
            <div class="aid-kpi">
                <span class="aid-kpi-lbl">Avg 1st Inn</span>
                <span class="aid-kpi-val gold">${fmtVal(v.avgFirstInnings)}</span>
                <span class="aid-kpi-sub">Med ${fmtVal(v.medianFirstInnings)} • ${fmtVal(v.minFirstInnings)}–${fmtVal(v.maxFirstInnings)}</span>
            </div>
            <div class="aid-kpi">
                <span class="aid-kpi-lbl">Avg 2nd Inn</span>
                <span class="aid-kpi-val sky">${fmtVal(v.avgSecondInnings)}</span>
                <span class="aid-kpi-sub">vs Format ${fmtDelta(v.vsFormatBaseline)}</span>
            </div>
            <div class="aid-kpi emerald">
                <span class="aid-kpi-lbl">Historical Par</span>
                <span class="aid-kpi-val emerald">${fmtVal(v.historicalParScore)}</span>
                <span class="aid-kpi-sub">Def ${fmtVal(v.avgWinningFirstInnings)} • Chs ${fmtVal(v.avgChasedTarget)}</span>
            </div>
        </div>

        <div class="aid-bar-block">
            <div class="aid-bar-labels">
                <span style="color:#facc15;">Bat 1st Won: ${fmtVal(v.batFirstWinPct, '%')} (${v.batFirstWins})</span>
                <span style="color:#38bdf8;">Chase Won: ${fmtVal(v.chaseWinPct, '%')} (${v.chaseWins})</span>
            </div>
            <div class="aid-bar-track">
                <div class="aid-bar-seg-a" style="width:${batPct}%"></div>
                <div class="aid-bar-seg-b" style="width:${chPct}%"></div>
            </div>
            <div class="aid-kpi-sub">Based on ${v.decidedMatches} decided matches out of ${v.sampleSize} total.</div>
        </div>

        <div class="aid-chart-box">
            <div class="aid-chart-head">
                <span>Recent 1st Inn Scoring Trend</span>
                <span class="aid-badge ${v.recentTrend.direction === 'RISING' ? 'high' : (v.recentTrend.direction === 'FALLING' ? 'low' : 'actual')}">${esc(v.recentTrend.direction || 'N/A')}</span>
            </div>
            ${renderVenueSparklineSvg(v.scoreSeries, v.historicalParScore)}
            <div class="aid-kpi-sub">${esc(v.recentTrend.label)} • Gold dot = Defend win, Blue dot = Chase win.</div>
        </div>
    `;
}

function renderPhaseAnalysis(root, rep) {
    const el = root.querySelector('#aidPhaseOut');
    if (!el) return;
    const ph = rep.phases;
    const isInn1 = state.phaseInnings === 'inn1';
    const cur = isInn1 ? ph.inn1 : ph.inn2;
    const base = isInn1 ? ph.baselineInn1 : ph.baselineInn2;
    const exp = ph.expectedFirstInningsPhases;

    const rows = ['powerplay', 'mid1', 'mid2', 'middle', 'death'].map(k => {
        const c = cur[k];
        const b = base[k];
        const deltaR = (c.avgRuns !== null && b?.avgRuns !== null) ? Math.round((c.avgRuns - b.avgRuns) * 10) / 10 : null;
        return `
            <tr>
                <td><strong>${esc(c.label)}</strong><div style="font-size:9px;color:#64748b;">n=${c.sampleRuns}</div></td>
                <td class="num">${fmtVal(c.avgRuns)}</td>
                <td class="num">${fmtVal(c.avgWkts)}</td>
                <td class="num">${fmtVal(c.rpo)}</td>
                <td class="num">${fmtDelta(deltaR)}</td>
            </tr>
        `;
    }).join('');

    el.innerHTML = `
        ${ph.legacyConvertedTotal > 0 ? `<div class="aid-warn-strip"><span>ℹ️</span><span>Auto-converted ${ph.legacyConvertedTotal} legacy cumulative scorecard(s) into individual phase runs to keep phase averages accurate.</span></div>` : ''}
        <div class="aid-chart-box">
            <div class="aid-chart-head">
                <span>${isInn1 ? '1st' : '2nd'} Inn Phase Runs: Scope (Gold) vs DB Avg (Blue)</span>
                <span>n=${ph.phaseSampleSize}</span>
            </div>
            ${renderPhaseComparisonSvg(cur, base)}
        </div>

        <table class="aid-table">
            <thead>
                <tr>
                    <th>Phase</th>
                    <th class="num">Runs</th>
                    <th class="num">Wkts</th>
                    <th class="num">RPO</th>
                    <th class="num">vs DB</th>
                </tr>
            </thead>
            <tbody>${rows}</tbody>
        </table>

        <div class="aid-kpi">
            <div style="display:flex;justify-content:space-between;align-items:center;">
                <span class="aid-kpi-lbl">Expected 1st Inn Phase Runs (Bayesian Shrunk)</span>
                <span class="aid-badge model">AI MODEL</span>
            </div>
            <div class="aid-grid-3" style="margin-top:5px;">
                <div><div style="font-size:9px;color:#38bdf8;font-weight:700;">PP (1–6)</div><div style="font-size:14px;font-weight:800;">${exp.powerplay.expectedRuns}</div><div class="aid-kpi-sub">${exp.powerplay.expectedWkts}w • ${exp.powerplay.expectedRpo} RPO</div></div>
                <div><div style="font-size:9px;color:#facc15;font-weight:700;">MID (7–15)</div><div style="font-size:14px;font-weight:800;">${exp.middle.expectedRuns}</div><div class="aid-kpi-sub">${exp.middle.expectedWkts}w • ${exp.middle.expectedRpo} RPO</div></div>
                <div><div style="font-size:9px;color:#34d399;font-weight:700;">DEATH (16–20)</div><div style="font-size:14px;font-weight:800;">${exp.death.expectedRuns}</div><div class="aid-kpi-sub">${exp.death.expectedWkts}w • ${exp.death.expectedRpo} RPO</div></div>
            </div>
        </div>

        <div class="aid-kpi-sub"><strong>Boundaries (4s / 6s):</strong> Not tracked in scorecard database — never fabricated.</div>
    `;
}

function renderTeamComparison(root, rep) {
    const el = root.querySelector('#aidTeamCmpOut');
    if (!el) return;
    const tc = rep.teamComparison;
    if (!tc || !tc.available) {
        el.innerHTML = `<div class="aid-alert neutral">Select <strong>Team A</strong> and <strong>Team B</strong> in the Matchup panel above to compare Batting/Bowling strength, Depth, Pace vs Spin, Recent Form, and Head-to-Head stats.</div>`;
        return;
    }

    const A = tc.teamA;
    const B = tc.teamB;
    const h2h = tc.headToHead;

    const cmpBar = (label, vA, vB, max = 100) => {
        const pA = (vA + vB) === 0 ? 50 : Math.round((vA / (vA + vB)) * 100);
        return `
            <div class="aid-bar-block">
                <div class="aid-bar-labels" style="font-size:10.5px;">
                    <span style="color:#facc15;">${vA}</span>
                    <span style="color:#9ca3af;font-size:9.5px;text-transform:uppercase;">${esc(label)}</span>
                    <span style="color:#38bdf8;">${vB}</span>
                </div>
                <div class="aid-bar-track">
                    <div class="aid-bar-seg-a" style="width:${pA}%"></div>
                    <div class="aid-bar-seg-b" style="width:${100 - pA}%"></div>
                </div>
            </div>
        `;
    };

    const formDots = (seq) => seq.length
        ? `<div class="aid-form-strip">${seq.map(x => `<span class="aid-form-dot ${esc(x.result)}" title="vs ${esc(x.opponent)} (${esc(x.role)}): ${esc(x.score)}">${esc(x.result)}</span>`).join('')}</div>`
        : '<span class="aid-kpi-sub">No games</span>';

    el.innerHTML = `
        <div class="aid-grid-2">
            <div class="aid-kpi highlight">
                <span class="aid-kpi-lbl">${esc(A.name)} (n=${A.sampleSize})</span>
                <span class="aid-kpi-val gold">${fmtVal(A.winPct, '%')} Win</span>
                <span class="aid-kpi-sub">Def ${A.defend.wins}/${A.defend.played} • Chs ${A.chase.wins}/${A.chase.played}</span>
                <div style="margin-top:4px;">${formDots(A.recentForm.sequence)}</div>
            </div>
            <div class="aid-kpi">
                <span class="aid-kpi-lbl">${esc(B.name)} (n=${B.sampleSize})</span>
                <span class="aid-kpi-val sky">${fmtVal(B.winPct, '%')} Win</span>
                <span class="aid-kpi-sub">Def ${B.defend.wins}/${B.defend.played} • Chs ${B.chase.wins}/${B.chase.played}</span>
                <div style="margin-top:4px;">${formDots(B.recentForm.sequence)}</div>
            </div>
        </div>

        ${cmpBar('Batting Strength Index', A.batting.strengthIndex, B.batting.strengthIndex)}
        ${cmpBar('Bowling Strength Index', A.bowling.strengthIndex, B.bowling.strengthIndex)}
        ${cmpBar('Batting Depth / Resilience', A.batting.depthIndex, B.batting.depthIndex)}

        <table class="aid-table">
            <thead>
                <tr>
                    <th>Metric</th>
                    <th class="num" style="color:#facc15;">${esc(A.name)}</th>
                    <th class="num" style="color:#38bdf8;">${esc(B.name)}</th>
                </tr>
            </thead>
            <tbody>
                <tr><td>Avg Bat Score / RPO</td><td class="num">${fmtVal(A.batting.avgRuns)} (${fmtVal(A.batting.avgRpo)})</td><td class="num">${fmtVal(B.batting.avgRuns)} (${fmtVal(B.batting.avgRpo)})</td></tr>
                <tr><td>Avg Conceded / RPO</td><td class="num">${fmtVal(A.bowling.avgRunsConceded)} (${fmtVal(A.bowling.avgRpoConceded)})</td><td class="num">${fmtVal(B.bowling.avgRunsConceded)} (${fmtVal(B.bowling.avgRpoConceded)})</td></tr>
                <tr><td>Bowl Pace / Spin Wkts</td><td class="num">${A.paceSpinProfile.bowlPaceWkts}P / ${A.paceSpinProfile.bowlSpinWkts}S</td><td class="num">${B.paceSpinProfile.bowlPaceWkts}P / ${B.paceSpinProfile.bowlSpinWkts}S</td></tr>
                <tr><td>Bat Lost to Pace / Spin</td><td class="num">${A.paceSpinProfile.batLostToPace}P / ${A.paceSpinProfile.batLostToSpin}S</td><td class="num">${B.paceSpinProfile.batLostToPace}P / ${B.paceSpinProfile.batLostToSpin}S</td></tr>
                <tr><td>Collapse Rate (≥3w phase)</td><td class="num">${fmtVal(A.batting.collapseRatePct, '%')}</td><td class="num">${fmtVal(B.batting.collapseRatePct, '%')}</td></tr>
            </tbody>
        </table>

        <div class="aid-kpi">
            <span class="aid-kpi-lbl">Head-to-Head Record (${h2h.played} Matches)</span>
            ${h2h.played > 0 ? `
                <div style="font-size:13px;font-weight:800;margin-top:2px;">
                    <span style="color:#facc15;">${esc(A.name)} ${h2h.winsA}</span> – <span style="color:#38bdf8;">${h2h.winsB} ${esc(B.name)}</span>
                </div>
                <span class="aid-kpi-sub">H2H Avg Scores: ${esc(A.name)} ${fmtVal(h2h.avgScoreA)} vs ${esc(B.name)} ${fmtVal(h2h.avgScoreB)}</span>
                <div class="aid-list" style="margin-top:6px;">
                    ${h2h.recentMatches.map(m => `
                        <div class="aid-sim-card" data-aid-match-id="${esc(m.id)}">
                            <div class="aid-sim-head">
                                <span>#${esc(m.matchNo)} • ${esc(m.venue)}</span>
                                <span class="aid-badge actual">${m.inn1.runs}/${m.inn1.wkts} vs ${m.inn2.runs}/${m.inn2.wkts}</span>
                            </div>
                            <div class="aid-kpi-sub">🏆 ${esc(m.winner)} (tap to view scorecard)</div>
                        </div>
                    `).join('')}
                </div>
            ` : `<span class="aid-kpi-sub">No head-to-head matches between these two teams in database.</span>`}
        </div>

        ${tc.advantages.length ? `
            <div class="aid-list">
                <div style="font-size:9.5px;font-weight:800;color:#9ca3af;text-transform:uppercase;">Matchup Advantages</div>
                ${tc.advantages.map(adv => `
                    <div class="aid-list-row">
                        <div class="aid-list-top"><span>${esc(adv.category)}</span><span class="aid-badge model">${esc(adv.leader)}</span></div>
                        <div class="aid-list-sub">${esc(adv.detail)}</div>
                    </div>
                `).join('')}
            </div>
        ` : ''}
        <div class="aid-kpi-sub"><em>Batting Depth note:</em> ${esc(A.batting.depthNote)}.</div>
    `;
}

function renderLiveAnalysis(root, rep) {
    const el = root.querySelector('#aidLiveOut');
    if (!el) return;
    const live = rep.liveAnalysis;
    if (!live) {
        el.innerHTML = `<div class="aid-alert neutral">Toggle <strong>Live Mode ON</strong> above and enter live Runs, Wickets, and Overs to compute real-time Projected Score, CRR vs Expected RR, RRR, Momentum, Wicket Risk, and Updated Win Probability against your venue history.</div>`;
        return;
    }

    const batName = state.live.battingSide === 'B' ? (state.teamB || 'Team B') : (state.teamA || 'Team A');
    const bowlName = state.live.battingSide === 'B' ? (state.teamA || 'Team A') : (state.teamB || 'Team B');
    const momCls = live.momentum.score >= 60 ? 'high' : (live.momentum.score <= 40 ? 'low' : 'med');
    const riskCls = live.wicketLossRisk.score >= 70 ? 'danger' : (live.wicketLossRisk.score >= 52 ? 'warn' : 'high');

    el.innerHTML = `
        <div class="aid-grid-3">
            <div class="aid-kpi highlight">
                <span class="aid-kpi-lbl">Live Projected</span>
                <span class="aid-kpi-val gold">${live.liveProjectedScore}</span>
                <span class="aid-kpi-sub">Stage Par: ${live.expectedRunsAtStage}</span>
            </div>
            <div class="aid-kpi">
                <span class="aid-kpi-lbl">CRR vs Exp RR</span>
                <span class="aid-kpi-val ${live.crr >= live.expectedRunRate ? 'emerald' : 'coral'}">${live.crr}</span>
                <span class="aid-kpi-sub">Exp RR: ${live.expectedRunRate}</span>
            </div>
            <div class="aid-kpi">
                <span class="aid-kpi-lbl">${live.chaseMetrics ? 'Required RR' : 'Wkts vs Par'}</span>
                <span class="aid-kpi-val ${live.chaseMetrics ? (live.chaseMetrics.rrr > live.crr + 1.5 ? 'coral' : 'emerald') : 'sky'}">${live.chaseMetrics ? live.chaseMetrics.rrr : `${live.state.wickets} (${live.expectedWktsAtStage}p)`}</span>
                <span class="aid-kpi-sub">${live.chaseMetrics ? `Need ${live.chaseMetrics.runsNeeded} off ${live.chaseMetrics.ballsRemaining}b` : `Phase: ${esc(live.wicketLossRisk.currentPhase)}`}</span>
            </div>
        </div>

        <div class="aid-bar-block">
            <div class="aid-bar-labels">
                <span style="color:#34d399;">${esc(batName)} (Bat): ${live.liveWinProbability.battingTeamProb}%</span>
                <span style="color:#f87171;">${live.liveWinProbability.bowlingTeamProb}% :${esc(bowlName)}</span>
            </div>
            <div class="aid-bar-track lg">
                <div class="aid-bar-seg-emerald" style="width:${live.liveWinProbability.battingTeamProb}%"></div>
                <div class="aid-bar-seg-coral" style="width:${live.liveWinProbability.bowlingTeamProb}%"></div>
            </div>
        </div>

        <div class="aid-grid-2">
            <div class="aid-kpi">
                <div style="display:flex;justify-content:space-between;align-items:center;">
                    <span class="aid-kpi-lbl">Momentum</span>
                    <span class="aid-badge ${momCls}">${esc(live.momentum.label)}</span>
                </div>
                <span class="aid-kpi-val">${live.momentum.score}/100</span>
                <span class="aid-kpi-sub">Runs vs Par: ${live.momentum.runsDeltaVsPar >= 0 ? '+' : ''}${live.momentum.runsDeltaVsPar}</span>
            </div>
            <div class="aid-kpi">
                <div style="display:flex;justify-content:space-between;align-items:center;">
                    <span class="aid-kpi-lbl">Wicket-Loss Risk</span>
                    <span class="aid-badge ${riskCls}">${esc(live.wicketLossRisk.level)}</span>
                </div>
                <span class="aid-kpi-val">${live.wicketLossRisk.score}%</span>
                <span class="aid-kpi-sub">Wkts vs Par: ${live.momentum.wktsDeltaVsPar >= 0 ? '+' : ''}${live.momentum.wktsDeltaVsPar}</span>
            </div>
        </div>

        <div class="aid-chart-box">
            <div class="aid-chart-head">
                <span>Live Score vs Venue Expected Curve</span>
                <span>Dashed = Venue Par</span>
            </div>
            ${renderLiveCurveSvg(live.overCurve, live.state, live.chaseMetrics?.target ?? null)}
        </div>
    `;
}

function renderTradingIntelligence(root, rep) {
    const el = root.querySelector('#aidTradingOut');
    if (!el) return;
    const tr = rep.tradingIntelligence;
    const mc = tr.marketComparison;
    const col = tr.collapseIndicator;
    const eva = tr.expectedVsActual;
    const nameA = state.teamA || 'Team A';
    const nameB = state.teamB || 'Team B';

    el.innerHTML = `
        <div class="aid-grid-2">
            <div class="aid-kpi">
                <span class="aid-kpi-lbl">Expected vs Actual</span>
                <span style="font-size:11.5px;font-weight:800;color:#f8fafc;">${esc(eva.status)}</span>
                <span class="aid-kpi-sub">${eva.available ? `Runs ${eva.runsDelta >= 0 ? '+' : ''}${eva.runsDelta} • CRR ${eva.crrVsExpected >= 0 ? '+' : ''}${eva.crrVsExpected}` : 'Turn Live Mode ON to track'}</span>
            </div>
            <div class="aid-kpi">
                <span class="aid-kpi-lbl">Scoring Acceleration</span>
                <span style="font-size:11.5px;font-weight:800;color:#facc15;">${esc(tr.acceleration.label)}</span>
                <span class="aid-kpi-sub">${tr.acceleration.available ? `PP→Mid ${tr.acceleration.ppToMidDelta >= 0 ? '+' : ''}${tr.acceleration.ppToMidDelta} • Mid→Death +${tr.acceleration.midToDeathLift} RPO` : '-'}</span>
            </div>
        </div>

        <div class="aid-alert ${col.active ? 'danger' : 'neutral'}">
            <div style="display:flex;justify-content:space-between;align-items:center;">
                <strong>Batting Collapse Indicator: ${esc(col.level.replace(/_/g, ' '))}</strong>
                <span class="aid-badge ${col.active ? 'danger' : 'high'}">Risk ${col.severity}%</span>
            </div>
            <div>${col.reasons.map(r => `• ${esc(r)}`).join('<br>')}</div>
        </div>

        ${mc.available ? `
            <div class="aid-alert ${mc.signal === 'FAIRLY_PRICED' ? 'neutral' : 'trade'}">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                    <strong>Model vs Market Odds</strong>
                    <span class="aid-badge ${mc.signal === 'FAIRLY_PRICED' ? 'actual' : 'trading'}">${esc(mc.signal.replace(/_/g, ' '))}</span>
                </div>
                <div>${esc(mc.signalText)}</div>
                <table class="aid-table" style="margin-top:4px;">
                    <thead>
                        <tr><th>Side</th><th class="num">Odds</th><th class="num">Fair Mkt</th><th class="num">Model</th><th class="num">Edge</th></tr>
                    </thead>
                    <tbody>
                        <tr>
                            <td>${esc(nameA)}</td>
                            <td class="num">${fmtVal(mc.oddsA)}</td>
                            <td class="num">${fmtVal(mc.fairMarketProbA, '%')}</td>
                            <td class="num">${fmtVal(mc.modelProbA, '%')}</td>
                            <td class="num">${fmtDelta(mc.edgeA, '%')}</td>
                        </tr>
                        <tr>
                            <td>${esc(nameB)}</td>
                            <td class="num">${fmtVal(mc.oddsB)}</td>
                            <td class="num">${fmtVal(mc.fairMarketProbB, '%')}</td>
                            <td class="num">${fmtVal(mc.modelProbB, '%')}</td>
                            <td class="num">${fmtDelta(mc.edgeB, '%')}</td>
                        </tr>
                    </tbody>
                </table>
                ${mc.overroundPct !== null ? `<div class="aid-kpi-sub">Bookmaker Overround / Vig: <strong>${mc.overroundPct}%</strong> (removed for Fair Mkt %)</div>` : ''}
                <div class="aid-disclaimer">${esc(mc.disclaimer)}</div>
            </div>
        ` : `<div class="aid-alert neutral">${esc(mc.note)}</div>`}

        <div class="aid-chart-box">
            <div class="aid-chart-head">
                <span>Over-Wise Expected RPO Trend (1–20 Ov)</span>
                <span>Blue PP • Gold Mid • Green Death</span>
            </div>
            ${renderOverRpoBarsSvg(tr.overWiseTrends)}
        </div>
    `;
}

function renderSimilarMatches(root, rep) {
    const el = root.querySelector('#aidSimilarOut');
    if (!el) return;
    const sim = rep.similarMatches;
    if (!sim || !sim.matches.length) {
        el.innerHTML = `<div class="aid-alert neutral">No historical matches found for similarity comparison yet.</div>`;
        return;
    }

    const sum = sim.summary;
    el.innerHTML = `
        <div class="aid-grid-3">
            <div class="aid-kpi">
                <span class="aid-kpi-lbl">Similar Bat 1st</span>
                <span class="aid-kpi-val gold">${fmtVal(sum.batFirstWinPct, '%')}</span>
                <span class="aid-kpi-sub">${sum.batFirstWins}/${sum.decided} won</span>
            </div>
            <div class="aid-kpi">
                <span class="aid-kpi-lbl">Similar Chase</span>
                <span class="aid-kpi-val sky">${fmtVal(sum.chaseWinPct, '%')}</span>
                <span class="aid-kpi-sub">${sum.chaseWins}/${sum.decided} won</span>
            </div>
            <div class="aid-kpi">
                <span class="aid-kpi-lbl">Avg 1st / 2nd</span>
                <span class="aid-kpi-val">${sum.avgFirstInnings} / ${sum.avgSecondInnings}</span>
                <span class="aid-kpi-sub">Top ${sum.count} analogs</span>
            </div>
        </div>

        <div class="aid-list">
            ${sim.matches.map(({ match: m, similarityPct, matchedFactors }) => `
                <div class="aid-sim-card" data-aid-match-id="${esc(m.id)}">
                    <div class="aid-sim-head">
                        <span>${esc(m.team1)} vs ${esc(m.team2)} <span style="color:#94a3b8;font-weight:600;">#${esc(m.matchNo)}</span></span>
                        <span class="aid-badge ${similarityPct >= 75 ? 'high' : 'model'}">${similarityPct}% Match</span>
                    </div>
                    <div class="aid-kpi-sub">${esc(m.venue)} • 1st: <strong>${m.inn1.runs}/${m.inn1.wkts}</strong> • 2nd: <strong>${m.inn2.runs}/${m.inn2.wkts}</strong> • 🏆 ${esc(m.winner)}</div>
                    <div class="aid-sim-chips">
                        ${matchedFactors.map(f => `<span class="aid-chip">${esc(f)}</span>`).join('')}
                    </div>
                </div>
            `).join('')}
        </div>
    `;
}

function renderDiagnostics(root, rep) {
    const el = root.querySelector('#aidDiagOut');
    if (!el) return;
    el.innerHTML = `
        <div class="aid-footer-row">
            <span><strong>Data Integrity:</strong> <span class="aid-badge actual">ACTUAL</span> = Firestore DB • <span class="aid-badge model">AI MODEL</span> = Statistical projection</span>
            <button type="button" class="aid-test-btn" id="aidRunTestsBtn">▶ Verify Math</button>
        </div>
        <div id="aidTestResultTxt" class="aid-disclaimer">Zero fake statistics • Missing fields explicitly labeled • Phase runs strictly isolated from cumulative totals.</div>
    `;
}

// ============================================================================
// PUBLIC API
// ============================================================================

function recomputeAndRender() {
    if (!state.rootEl) return;
    const prevA = state.teamA;
    let report = generateFullIntelligenceReport({
        allMatches: state.allMatches,
        filteredMatches: state.filteredMatches,
        context: {
            ...state.filterContext,
            teamA: state.teamA,
            teamB: state.teamB,
            battingFirstTeam: state.battingFirstTeam || null,
            oddsA: state.oddsA,
            oddsB: state.oddsB,
            live: state.live
        }
    });

    syncTeamDropdowns(state.rootEl, report.meta.allTeams);
    if (state.teamA !== prevA) {
        report = generateFullIntelligenceReport({
            allMatches: state.allMatches,
            filteredMatches: state.filteredMatches,
            context: {
                ...state.filterContext,
                teamA: state.teamA,
                teamB: state.teamB,
                battingFirstTeam: state.battingFirstTeam || null,
                oddsA: state.oddsA,
                oddsB: state.oddsB,
                live: state.live
            }
        });
    }
    renderHero(state.rootEl, report);
    renderWinProbability(state.rootEl, report);
    renderScorePrediction(state.rootEl, report);
    renderPitchAnalysis(state.rootEl, report);
    renderVenueIntelligence(state.rootEl, report);
    renderPhaseAnalysis(state.rootEl, report);
    renderTeamComparison(state.rootEl, report);
    renderLiveAnalysis(state.rootEl, report);
    renderTradingIntelligence(state.rootEl, report);
    renderSimilarMatches(state.rootEl, report);
    renderDiagnostics(state.rootEl, report);
}

export function initAiDashboard(rootId, options = {}) {
    const root = document.getElementById(rootId);
    if (!root) return false;
    state.rootEl = root;
    state.onMatchClick = typeof options.onMatchClick === 'function' ? options.onMatchClick : null;
    if (!state.initialized) {
        buildShell(root);
        state.initialized = true;
    }
    return true;
}

export function updateAiDashboard({ allMatches = [], filteredMatches = [], context = {} }) {
    state.allMatches = Array.isArray(allMatches) ? allMatches : [];
    state.filteredMatches = Array.isArray(filteredMatches) ? filteredMatches : [];
    state.filterContext = context || {};
    if (state.initialized) {
        recomputeAndRender();
    }
}

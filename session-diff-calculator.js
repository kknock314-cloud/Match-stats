/**
 * PitchStats Pro — Session-wise Run Difference Calculator
 * 100% Client-Side, Pure Reusable Logic + Mobile-First Comparison UI
 *
 * Rules:
 * - Cumulative "Pass" scores -> Individual Session Runs:
 *   * Session 1 (1–6):   Pass at 6 overs
 *   * Session 2 (7–10):  Pass at 10 overs − Pass at 6 overs
 *   * Session 3 (11–15): Pass at 15 overs − Pass at 10 overs
 *   * Session 4 (16–20): Actual final innings score − Pass at 15 overs
 * - Always uses the ACTUAL final innings score for the final session (never the 20-over Pass).
 * - Handles incomplete innings (all out before 20, chase before 20, innings ending before 15/10/6).
 * - Cricket overs notation: 17.3 = 17 overs and 3 balls (105 legal balls), NOT 17.3 decimal.
 * - Never treats missing Pass values as zero.
 * - Never outputs negative session runs or invents unavailable sessions.
 */

export function parseOversStrict(ovRaw) {
    if (ovRaw === null || ovRaw === undefined || String(ovRaw).trim() === '') {
        return { valid: false, whole: 0, balls: 0, totalBalls: 0, display: '', error: 'Missing overs value' };
    }
    const str = String(ovRaw).trim();
    if (!/^\d+(?:\.\d)?$/.test(str)) {
        return { valid: false, whole: 0, balls: 0, totalBalls: 0, display: str, error: `Invalid overs format "${str}"` };
    }
    const parts = str.split('.');
    const whole = parseInt(parts[0], 10);
    const balls = parts.length > 1 ? parseInt(parts[1], 10) : 0;
    if (balls < 0 || balls > 5) {
        return {
            valid: false,
            whole,
            balls,
            totalBalls: 0,
            display: str,
            error: `Invalid cricket overs "${str}" — ball digit (.${balls}) must be between .0 and .5`
        };
    }
    const totalBalls = whole * 6 + balls;
    return {
        valid: true,
        whole,
        balls,
        totalBalls,
        display: `${whole}.${balls}`,
        error: null
    };
}

function parseOptionalInt(val) {
    if (val === null || val === undefined || String(val).trim() === '') return null;
    const n = Number(String(val).trim());
    if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0) return NaN;
    return n;
}

/**
 * Compute session-wise runs for a single innings from cumulative Pass scores + actual final score.
 * @param {object} input - { teamName, pass6, pass10, pass15, finalRuns, overs, wickets, isAllOut, isChased }
 */
export function calculateInningsSessions(input = {}) {
    const teamName = String(input.teamName || '').trim() || 'Innings';
    const errors = [];
    const warnings = [];

    const finalRuns = parseOptionalInt(input.finalRuns);
    if (finalRuns === null || Number.isNaN(finalRuns)) {
        errors.push(`${teamName}: Valid actual final innings score is required.`);
    }

    const ov = parseOversStrict(input.overs);
    if (!ov.valid) {
        errors.push(`${teamName}: ${ov.error}`);
    }

    const pass6 = parseOptionalInt(input.pass6);
    const pass10 = parseOptionalInt(input.pass10);
    const pass15 = parseOptionalInt(input.pass15);

    if (Number.isNaN(pass6)) errors.push(`${teamName}: 6-over Pass must be a non-negative integer.`);
    if (Number.isNaN(pass10)) errors.push(`${teamName}: 10-over Pass must be a non-negative integer.`);
    if (Number.isNaN(pass15)) errors.push(`${teamName}: 15-over Pass must be a non-negative integer.`);

    if (errors.length > 0) {
        return {
            valid: false,
            teamName,
            finalRuns,
            oversDisplay: ov.display || String(input.overs || ''),
            totalBalls: ov.totalBalls || 0,
            sessions: [],
            sessionSum: null,
            matchesFinal: false,
            errors,
            warnings
        };
    }

    const totalBalls = ov.totalBalls; // 6ov=36, 10ov=60, 15ov=90, 20ov=120
    const endLabel = ov.balls === 0 ? `${ov.whole}` : ov.display;

    const wickets = parseOptionalInt(input.wickets);
    const isAllOut = Boolean(input.isAllOut) || (wickets !== null && !Number.isNaN(wickets) && wickets >= 10);
    const isChased = Boolean(input.isChased);
    const isIncomplete = totalBalls < 120;

    // Validate cumulative ordering across whichever Pass values are provided
    if (pass6 !== null && pass10 !== null && pass10 < pass6) {
        errors.push(`${teamName}: 10-over Pass (${pass10}) cannot be less than 6-over Pass (${pass6}).`);
    }
    if (pass10 !== null && pass15 !== null && pass15 < pass10) {
        errors.push(`${teamName}: 15-over Pass (${pass15}) cannot be less than 10-over Pass (${pass10}).`);
    }
    if (pass6 !== null && pass15 !== null && pass15 < pass6) {
        errors.push(`${teamName}: 15-over Pass (${pass15}) cannot be less than 6-over Pass (${pass6}).`);
    }
    if (pass6 !== null && pass6 > finalRuns) {
        errors.push(`${teamName}: 6-over Pass (${pass6}) exceeds actual final score (${finalRuns}).`);
    }
    if (pass10 !== null && pass10 > finalRuns) {
        errors.push(`${teamName}: 10-over Pass (${pass10}) exceeds actual final score (${finalRuns}).`);
    }
    if (pass15 !== null && pass15 > finalRuns) {
        errors.push(`${teamName}: 15-over Pass (${pass15}) exceeds actual final score (${finalRuns}).`);
    }

    if (errors.length > 0) {
        return {
            valid: false,
            teamName,
            finalRuns,
            oversDisplay: ov.display,
            totalBalls,
            sessions: [],
            sessionSum: null,
            matchesFinal: false,
            errors,
            warnings
        };
    }

    // Build the 4 canonical sessions based strictly on actual ending over
    const sessions = [];

    // Case 1: Innings ended at or before 6.0 overs (0..36 balls)
    if (totalBalls <= 36) {
        sessions.push({
            slot: 1,
            label: `1–${endLabel}`,
            startOver: 1,
            endDisplay: ov.display,
            runs: finalRuns,
            status: isIncomplete ? (isAllOut ? 'all_out' : (isChased ? 'chased' : 'incomplete')) : 'complete',
            note: isAllOut ? `All out at ${ov.display} ov` : (isChased ? `Chased at ${ov.display} ov` : '')
        });
    }
    // Case 2: Innings ended between 6.1 and 10.0 overs (37..60 balls)
    else if (totalBalls <= 60) {
        if (pass6 === null) {
            errors.push(`${teamName}: Missing 6-over Pass score (required since innings ended at ${ov.display} ov).`);
        } else {
            sessions.push({ slot: 1, label: '1–6', startOver: 1, endDisplay: '6.0', runs: pass6, status: 'complete', note: '' });
            sessions.push({
                slot: 2,
                label: totalBalls === 60 ? '7–10' : `7–${endLabel}`,
                startOver: 7,
                endDisplay: ov.display,
                runs: finalRuns - pass6,
                status: totalBalls < 60 ? (isAllOut ? 'all_out' : (isChased ? 'chased' : 'incomplete')) : 'complete',
                note: isAllOut ? `All out at ${ov.display} ov` : (isChased ? `Chased at ${ov.display} ov` : '')
            });
        }
    }
    // Case 3: Innings ended between 10.1 and 15.0 overs (61..90 balls)
    else if (totalBalls <= 90) {
        if (pass6 === null || pass10 === null) {
            if (pass6 === null) errors.push(`${teamName}: Missing 6-over Pass score.`);
            if (pass10 === null) errors.push(`${teamName}: Missing 10-over Pass score.`);
        } else {
            sessions.push({ slot: 1, label: '1–6', startOver: 1, endDisplay: '6.0', runs: pass6, status: 'complete', note: '' });
            sessions.push({ slot: 2, label: '7–10', startOver: 7, endDisplay: '10.0', runs: pass10 - pass6, status: 'complete', note: '' });
            sessions.push({
                slot: 3,
                label: totalBalls === 90 ? '11–15' : `11–${endLabel}`,
                startOver: 11,
                endDisplay: ov.display,
                runs: finalRuns - pass10,
                status: totalBalls < 90 ? (isAllOut ? 'all_out' : (isChased ? 'chased' : 'incomplete')) : 'complete',
                note: isAllOut ? `All out at ${ov.display} ov` : (isChased ? `Chased at ${ov.display} ov` : '')
            });
        }
    }
    // Case 4: Innings ended between 15.1 and 20.0+ overs (>90 balls)
    else {
        if (pass6 === null || pass10 === null || pass15 === null) {
            if (pass6 === null) errors.push(`${teamName}: Missing 6-over Pass score.`);
            if (pass10 === null) errors.push(`${teamName}: Missing 10-over Pass score.`);
            if (pass15 === null) errors.push(`${teamName}: Missing 15-over Pass score.`);
        } else {
            sessions.push({ slot: 1, label: '1–6', startOver: 1, endDisplay: '6.0', runs: pass6, status: 'complete', note: '' });
            sessions.push({ slot: 2, label: '7–10', startOver: 7, endDisplay: '10.0', runs: pass10 - pass6, status: 'complete', note: '' });
            sessions.push({ slot: 3, label: '11–15', startOver: 11, endDisplay: '15.0', runs: pass15 - pass10, status: 'complete', note: '' });
            sessions.push({
                slot: 4,
                label: totalBalls >= 120 ? '16–20' : `16–${endLabel}`,
                startOver: 16,
                endDisplay: totalBalls >= 120 ? '20.0' : ov.display,
                runs: finalRuns - pass15,
                status: totalBalls < 120 ? (isAllOut ? 'all_out' : (isChased ? 'chased' : 'incomplete')) : 'complete',
                note: isAllOut && totalBalls < 120
                    ? `All out at ${ov.display} ov`
                    : (isChased && totalBalls < 120 ? `Chased at ${ov.display} ov` : '')
            });
        }
    }

    // Strict non-negative & sum-integrity check
    for (const s of sessions) {
        if (s.runs < 0) {
            errors.push(`${teamName}: Negative runs (${s.runs}) calculated for ${s.label} overs.`);
        }
    }

    const sessionSum = sessions.reduce((acc, s) => acc + s.runs, 0);
    const matchesFinal = errors.length === 0 && sessions.length > 0 && sessionSum === finalRuns;

    if (errors.length === 0 && !matchesFinal) {
        errors.push(`${teamName}: Sum of session runs (${sessionSum}) does not match actual final score (${finalRuns}).`);
    }

    return {
        valid: errors.length === 0 && matchesFinal,
        teamName,
        finalRuns,
        oversDisplay: ov.display,
        totalBalls,
        isAllOut,
        isChased,
        sessions,
        sessionSum,
        matchesFinal,
        errors,
        warnings
    };
}

/**
 * Compare both innings session-by-session and highlight the biggest run difference.
 */
export function compareInningsSessions(inn1Input, inn2Input) {
    const inn1 = calculateInningsSessions(inn1Input);
    const inn2 = calculateInningsSessions(inn2Input);
    const t1 = inn1.teamName || '1st Innings';
    const t2 = inn2.teamName || '2nd Innings';

    const rows = [];
    const slotDefs = [
        { slot: 1, defaultLabel: '1–6' },
        { slot: 2, defaultLabel: '7–10' },
        { slot: 3, defaultLabel: '11–15' },
        { slot: 4, defaultLabel: '16–20' }
    ];

    let biggestSlot = null;
    let biggestDiff = -1;

    for (const def of slotDefs) {
        const s1 = inn1.valid ? inn1.sessions.find(x => x.slot === def.slot) : null;
        const s2 = inn2.valid ? inn2.sessions.find(x => x.slot === def.slot) : null;
        if (!s1 && !s2) continue;

        const r1 = s1 ? s1.runs : null;
        const r2 = s2 ? s2.runs : null;
        const diff = (r1 !== null && r2 !== null) ? Math.abs(r1 - r2) : null;
        let leader = 'Unavailable';
        let leaderSide = 'none';
        if (r1 !== null && r2 !== null) {
            if (r1 > r2) { leader = t1; leaderSide = 'inn1'; }
            else if (r2 > r1) { leader = t2; leaderSide = 'inn2'; }
            else { leader = 'Tied'; leaderSide = 'tie'; }
        }

        const labelDisplay = (s1 && s2 && s1.label !== s2.label)
            ? `${def.defaultLabel} (${s2.label})`
            : (s2?.label || s1?.label || def.defaultLabel);

        if (diff !== null && diff > biggestDiff) {
            biggestDiff = diff;
            biggestSlot = def.slot;
        }

        rows.push({
            slot: def.slot,
            label: labelDisplay,
            inn1Runs: r1,
            inn2Runs: r2,
            inn1Label: s1?.label || '—',
            inn2Label: s2?.label || '—',
            inn2Note: s2?.note || '',
            diff,
            leader,
            leaderSide,
            isBiggest: false
        });
    }

    if (biggestSlot !== null && biggestDiff > 0) {
        const target = rows.find(r => r.slot === biggestSlot);
        if (target) target.isBiggest = true;
    }

    return {
        inn1,
        inn2,
        rows,
        biggestDiff: biggestDiff > 0 ? biggestDiff : 0,
        biggestRow: rows.find(r => r.isBiggest) || null,
        bothValid: inn1.valid && inn2.valid
    };
}

/**
 * Mount the interactive Session-wise Run Difference Calculator UI inside containerEl.
 */
export function createSessionDiffTool(containerEl) {
    if (!containerEl) return { refresh: () => {} };

    const esc = (s) => String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

    containerEl.innerHTML = `
        <section class="ai-card" style="padding:14px;">
            <div class="ai-setup-top" style="margin-bottom:10px;">
                <div>
                    <div class="ai-kicker">CUMULATIVE PASS CONVERTER</div>
                    <div class="ai-scope-txt" style="color:#f8fafc;font-size:13.5px;font-weight:800;">⚡ Session-wise Run Difference</div>
                </div>
                <button type="button" class="btn-outline" id="sdLoadExampleBtn" style="padding:4px 9px;font-size:10.5px;">Example</button>
            </div>

            <div style="display:grid;grid-template-columns:1fr;gap:10px;">
                <!-- 1st Innings -->
                <div style="background:rgba(9,13,20,0.72);border:1px solid rgba(250,204,21,0.22);border-radius:12px;padding:10px;">
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:7px;">
                        <span style="font-size:10.5px;font-weight:800;color:#facc15;text-transform:uppercase;letter-spacing:0.5px;">1st Innings</span>
                        <input type="text" id="sdTeam1" placeholder="Team 1 name (optional)" style="max-width:170px;padding:5px 8px;font-size:11.5px;border-radius:8px;">
                    </div>
                    <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:6px;">
                        <div class="form-group"><label style="font-size:9px;">6o Pass</label><input type="number" id="sd1P6" min="0" placeholder="54" style="padding:7px 6px;text-align:center;font-size:12.5px;"></div>
                        <div class="form-group"><label style="font-size:9px;">10o Pass</label><input type="number" id="sd1P10" min="0" placeholder="100" style="padding:7px 6px;text-align:center;font-size:12.5px;"></div>
                        <div class="form-group"><label style="font-size:9px;">15o Pass</label><input type="number" id="sd1P15" min="0" placeholder="146" style="padding:7px 6px;text-align:center;font-size:12.5px;"></div>
                    </div>
                    <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-top:6px;">
                        <div class="form-group"><label style="font-size:9px;">Final Score (Actual)</label><input type="number" id="sd1Final" min="0" placeholder="174" style="padding:7px 6px;text-align:center;font-size:12.5px;"></div>
                        <div class="form-group"><label style="font-size:9px;">Overs (e.g. 20.0)</label><input type="number" step="0.1" id="sd1Overs" min="0" placeholder="20.0" style="padding:7px 6px;text-align:center;font-size:12.5px;"></div>
                    </div>
                </div>

                <!-- 2nd Innings -->
                <div style="background:rgba(9,13,20,0.72);border:1px solid rgba(56,189,248,0.22);border-radius:12px;padding:10px;">
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:7px;">
                        <span style="font-size:10.5px;font-weight:800;color:#38bdf8;text-transform:uppercase;letter-spacing:0.5px;">2nd Innings</span>
                        <input type="text" id="sdTeam2" placeholder="Team 2 name (optional)" style="max-width:170px;padding:5px 8px;font-size:11.5px;border-radius:8px;">
                    </div>
                    <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:6px;">
                        <div class="form-group"><label style="font-size:9px;">6o Pass</label><input type="number" id="sd2P6" min="0" placeholder="43" style="padding:7px 6px;text-align:center;font-size:12.5px;"></div>
                        <div class="form-group"><label style="font-size:9px;">10o Pass</label><input type="number" id="sd2P10" min="0" placeholder="62" style="padding:7px 6px;text-align:center;font-size:12.5px;"></div>
                        <div class="form-group"><label style="font-size:9px;">15o Pass</label><input type="number" id="sd2P15" min="0" placeholder="96" style="padding:7px 6px;text-align:center;font-size:12.5px;"></div>
                    </div>
                    <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-top:6px;">
                        <div class="form-group"><label style="font-size:9px;">Final Score (Actual)</label><input type="number" id="sd2Final" min="0" placeholder="122" style="padding:7px 6px;text-align:center;font-size:12.5px;"></div>
                        <div class="form-group"><label style="font-size:9px;">Overs (e.g. 17.3)</label><input type="number" step="0.1" id="sd2Overs" min="0" placeholder="20.0" style="padding:7px 6px;text-align:center;font-size:12.5px;"></div>
                    </div>
                    <div style="display:flex;gap:14px;margin-top:7px;font-size:11px;color:#cbd5e1;">
                        <label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;">
                            <input type="checkbox" id="sd2AllOut" style="width:14px;height:14px;accent-color:#facc15;"> All Out
                        </label>
                        <label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;">
                            <input type="checkbox" id="sd2Chased" style="width:14px;height:14px;accent-color:#38bdf8;"> Target Chased
                        </label>
                    </div>
                </div>
            </div>

            <div style="display:grid;grid-template-columns:1fr auto;gap:8px;margin-top:10px;">
                <button type="button" class="btn-primary" id="sdCalcBtn" style="padding:10px;font-size:12.5px;">Calculate Session Difference</button>
                <button type="button" class="pr-btn-secondary" id="sdClearBtn" style="padding:10px 13px;font-size:12px;">Clear</button>
            </div>

            <div id="sdResultsMount" style="margin-top:12px;"></div>
        </section>
    `;

    const val = (id) => containerEl.querySelector(`#${id}`)?.value ?? '';
    const chk = (id) => Boolean(containerEl.querySelector(`#${id}`)?.checked);
    const resultsEl = containerEl.querySelector('#sdResultsMount');

    function renderInningsCard(res, accentColor) {
        if (!res.valid) {
            return `
                <div style="background:rgba(239,68,68,0.09);border:1px solid rgba(248,113,113,0.35);border-radius:11px;padding:9px 11px;font-size:11.5px;color:#fecaca;">
                    <strong style="color:#f87171;">${esc(res.teamName)} — Unavailable / Error</strong>
                    <ul style="margin:4px 0 0 15px;display:flex;flex-direction:column;gap:2px;">
                        ${res.errors.map(e => `<li>${esc(e)}</li>`).join('')}
                    </ul>
                </div>`;
        }
        return `
            <div style="background:rgba(9,13,20,0.75);border:1px solid rgba(255,255,255,0.08);border-radius:11px;padding:9px 11px;">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
                    <strong style="color:${accentColor};font-size:12px;">${esc(res.teamName)}</strong>
                    <span style="font-size:10.5px;color:#94a3b8;">Total: <strong style="color:#f8fafc;">${res.sessionSum}</strong> (${esc(res.oversDisplay)} ov)</span>
                </div>
                <div style="display:grid;grid-template-columns:repeat(${Math.min(4, Math.max(1, res.sessions.length))},1fr);gap:5px;">
                    ${res.sessions.map(s => `
                        <div style="background:rgba(16,22,34,0.92);border:1px solid rgba(255,255,255,0.06);border-radius:8px;padding:6px 4px;text-align:center;">
                            <span style="display:block;font-size:9px;font-weight:700;color:#94a3b8;">${esc(s.label)} ov</span>
                            <strong style="display:block;font-size:14px;color:${accentColor};margin-top:1px;">${s.runs}</strong>
                            ${s.note ? `<span style="display:block;font-size:8.5px;color:#fde68a;margin-top:1px;">${esc(s.note)}</span>` : ''}
                        </div>
                    `).join('')}
                </div>
            </div>`;
    }

    function runCalculation() {
        const cmp = compareInningsSessions(
            {
                teamName: val('sdTeam1') || '1st Innings',
                pass6: val('sd1P6'),
                pass10: val('sd1P10'),
                pass15: val('sd1P15'),
                finalRuns: val('sd1Final'),
                overs: val('sd1Overs')
            },
            {
                teamName: val('sdTeam2') || '2nd Innings',
                pass6: val('sd2P6'),
                pass10: val('sd2P10'),
                pass15: val('sd2P15'),
                finalRuns: val('sd2Final'),
                overs: val('sd2Overs'),
                isAllOut: chk('sd2AllOut'),
                isChased: chk('sd2Chased')
            }
        );

        const t1Name = cmp.inn1.teamName || '1st Innings';
        const t2Name = cmp.inn2.teamName || '2nd Innings';

        const cardsHtml = `
            <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:10px;">
                ${renderInningsCard(cmp.inn1, '#facc15')}
                ${renderInningsCard(cmp.inn2, '#38bdf8')}
            </div>`;

        let tableHtml = '';
        if (cmp.rows.length > 0) {
            tableHtml = `
                <div style="background:rgba(9,13,20,0.82);border:1px solid rgba(250,204,21,0.22);border-radius:12px;padding:10px;overflow-x:auto;">
                    <div style="font-size:10px;font-weight:800;text-transform:uppercase;letter-spacing:0.5px;color:#facc15;margin-bottom:6px;">
                        Session Comparison ${cmp.biggestRow ? `• Biggest Gap: ${esc(cmp.biggestRow.label)} ov (${cmp.biggestRow.diff} runs)` : ''}
                    </div>
                    <table class="crex-table" style="min-width:300px;">
                        <thead>
                            <tr>
                                <th style="text-align:left;">Over Session</th>
                                <th>${esc(t1Name)}</th>
                                <th>${esc(t2Name)}</th>
                                <th>Difference</th>
                                <th>Leader</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${cmp.rows.map(r => {
                                const rowStyle = r.isBiggest
                                    ? 'background:rgba(250,204,21,0.14);outline:1px solid rgba(250,204,21,0.45);'
                                    : '';
                                const leaderColor = r.leaderSide === 'inn1' ? '#facc15' : (r.leaderSide === 'inn2' ? '#38bdf8' : '#94a3b8');
                                return `<tr style="${rowStyle}">
                                    <td style="text-align:left;font-weight:700;color:#f8fafc;">${esc(r.label)}${r.isBiggest ? ' 🔥' : ''}</td>
                                    <td style="color:#fde047;font-weight:700;">${r.inn1Runs !== null ? r.inn1Runs : '—'}</td>
                                    <td style="color:#7dd3fc;font-weight:700;">${r.inn2Runs !== null ? r.inn2Runs : '—'}</td>
                                    <td style="font-weight:800;color:${r.isBiggest ? '#facc15' : '#f8fafc'};">${r.diff !== null ? r.diff : '—'}</td>
                                    <td style="font-weight:700;color:${leaderColor};">${esc(r.leader)}</td>
                                </tr>`;
                            }).join('')}
                        </tbody>
                    </table>
                </div>`;
        }

        resultsEl.innerHTML = cardsHtml + tableHtml;
    }

    containerEl.querySelector('#sdCalcBtn')?.addEventListener('click', runCalculation);
    containerEl.querySelector('#sdClearBtn')?.addEventListener('click', () => {
        ['sdTeam1', 'sd1P6', 'sd1P10', 'sd1P15', 'sd1Final', 'sd1Overs', 'sdTeam2', 'sd2P6', 'sd2P10', 'sd2P15', 'sd2Final', 'sd2Overs'].forEach(id => {
            const el = containerEl.querySelector(`#${id}`);
            if (el) el.value = '';
        });
        const a1 = containerEl.querySelector('#sd2AllOut'); if (a1) a1.checked = false;
        const a2 = containerEl.querySelector('#sd2Chased'); if (a2) a2.checked = false;
        resultsEl.innerHTML = '';
    });
    containerEl.querySelector('#sdLoadExampleBtn')?.addEventListener('click', () => {
        containerEl.querySelector('#sdTeam1').value = 'Team A';
        containerEl.querySelector('#sd1P6').value = '54';
        containerEl.querySelector('#sd1P10').value = '100';
        containerEl.querySelector('#sd1P15').value = '146';
        containerEl.querySelector('#sd1Final').value = '174';
        containerEl.querySelector('#sd1Overs').value = '20.0';
        containerEl.querySelector('#sdTeam2').value = 'Team B';
        containerEl.querySelector('#sd2P6').value = '43';
        containerEl.querySelector('#sd2P10').value = '62';
        containerEl.querySelector('#sd2P15').value = '96';
        containerEl.querySelector('#sd2Final').value = '122';
        containerEl.querySelector('#sd2Overs').value = '20.0';
        containerEl.querySelector('#sd2AllOut').checked = false;
        containerEl.querySelector('#sd2Chased').checked = false;
        runCalculation();
    });

    return {
        refresh() {},
        runCalculation
    };
}


/**
 * Parse Fall of Wickets (FoW) overs from OCR text and count phase-wise wickets
 * strictly using 6-ball cricket over brackets:
 *   - 1–6 Overs   (0.1 to 6.0  -> balls 1..36)
 *   - 7–10 Overs  (6.1 to 10.0 -> balls 37..60)
 *   - 11–15 Overs (10.1 to 15.0 -> balls 61..90)
 *   - 16–20 Overs (15.1 to 20.0 -> balls 91..120+)
 */
export function parseFallOfWicketsPhases(rawText) {
    const text = String(rawText || '');
    const fowIdx = text.search(/fall\s*of\s*wickets?/i);
    const slice = fowIdx >= 0 ? text.slice(fowIdx) : text;
    // Stop at Powerplay / Partnerships / Bowling header if present after FoW
    const stopMatch = slice.slice(15).search(/\b(powerplay|partnerships?|mandatory)\b/i);
    const fowBlock = stopMatch >= 0 ? slice.slice(0, stopMatch + 15) : slice;

    const counts = { ov6Wkt: 0, ov10Wkt: 0, ov15Wkt: 0, ov20Wkt: 0, total: 0, overs: [] };
    const lines = fowBlock.split(/\r?\n/);

    for (const ln of lines) {
        const clean = ln.trim();
        if (!clean || /fall\s*of\s*wickets?|score\s+over/i.test(clean)) continue;
        // Match cricket over token at the end of a FoW line (e.g. "34 - 1   4.2", "49-3 6.6", "114 - 10 18.2")
        // Note: Cricbuzz sometimes displays 6.6 instead of 7.0 for the 6th ball of the 7th over or end of over 6.
        const m = clean.match(/(\d{1,3}\s*[-/]\s*\d{1,2})\s+(\d{1,2}\.\d)/);
        if (!m) continue;
        const ovStr = m[2];
        const [wStr, bStr] = ovStr.split('.');
        const whole = parseInt(wStr, 10);
        const ball = parseInt(bStr, 10);
        if (!Number.isFinite(whole) || !Number.isFinite(ball)) continue;

        // Normalize 6.6 -> 7.0 (end of 7th over? actually in some apps x.6 = (x+1).0)
        const totalBalls = whole * 6 + ball;
        if (totalBalls <= 0) continue;

        counts.overs.push(ovStr);
        counts.total++;
        if (totalBalls <= 36) counts.ov6Wkt++;
        else if (totalBalls <= 60) counts.ov10Wkt++;
        else if (totalBalls <= 90) counts.ov15Wkt++;
        else counts.ov20Wkt++;
    }

    return counts;
}

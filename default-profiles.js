/**
 * Pixel-Calibrated Normalized Cricbuzz Layout Profiles
 * Derived directly from horizontal ink projections across all 9 Cricbuzz screenshots.
 * Notice separate chevron cutoffs: Batting (0.935) vs Bowling (0.944) so ER digits never clip.
 */

export const DEFAULT_LAYOUT_PROFILES = [
  {
    id: 'cricbuzz_android_dark_v1',
    name: 'Cricbuzz Android Scorecard (Dark Theme)',
    screenshotType: 'mixed_scorecard',
    theme: 'dark',
    version: 1,
    aspectRatioRange: [0.40, 0.62],
    chromeBottomNormY: 0.145,
    rightChevronCutoffX: 0.942,
    headerPatterns: {
      batting: ['Batter', 'R', 'B', '4s', '6s', 'SR'],
      bowling: ['Bowler', 'O', 'M', 'R', 'W', 'ER'],
      fall_of_wickets: ['Fall of Wickets', 'Score', 'Over'],
      powerplay: ['Powerplay', 'Over', 'Runs'],
      partnerships: ['Partnerships'],
    },
    sections: {
      batting: {
        rowStyle: 'two_line_with_dismissal',
        rightChevronCutoffX: 0.935,
        expectedRowHeightNorm: [0.052, 0.075],
        columns: {
          player: { xMin: 0.015, xMax: 0.468, dataType: 'text' },
          runs: { xMin: 0.468, xMax: 0.570, dataType: 'numericInt' },
          balls: { xMin: 0.570, xMax: 0.662, dataType: 'numericInt' },
          fours: { xMin: 0.662, xMax: 0.738, dataType: 'numericInt' },
          sixes: { xMin: 0.738, xMax: 0.812, dataType: 'numericInt' },
          strikeRate: { xMin: 0.812, xMax: 0.935, dataType: 'numericFloat' },
        },
      },
      bowling: {
        rowStyle: 'single_line',
        rightChevronCutoffX: 0.944,
        expectedRowHeightNorm: [0.036, 0.056],
        columns: {
          player: { xMin: 0.015, xMax: 0.470, dataType: 'text' },
          overs: { xMin: 0.470, xMax: 0.575, dataType: 'numericFloat' },
          maidens: { xMin: 0.575, xMax: 0.665, dataType: 'numericInt' },
          runs: { xMin: 0.665, xMax: 0.762, dataType: 'numericInt' },
          wickets: { xMin: 0.762, xMax: 0.845, dataType: 'numericInt' },
          economy: { xMin: 0.845, xMax: 0.944, dataType: 'numericFloat' },
        },
      },
      fall_of_wickets: {
        rowStyle: 'single_line',
        rightChevronCutoffX: 0.965,
        expectedRowHeightNorm: [0.034, 0.055],
        columns: {
          player: { xMin: 0.015, xMax: 0.580, dataType: 'text' },
          score: { xMin: 0.580, xMax: 0.805, dataType: 'numericOverScore' },
          over: { xMin: 0.805, xMax: 0.965, dataType: 'numericFloat' },
        },
      },
      powerplay: {
        rowStyle: 'single_line',
        rightChevronCutoffX: 0.965,
        expectedRowHeightNorm: [0.034, 0.055],
        columns: {
          type: { xMin: 0.015, xMax: 0.585, dataType: 'text' },
          over: { xMin: 0.585, xMax: 0.805, dataType: 'numericOverScore' },
          runs: { xMin: 0.805, xMax: 0.965, dataType: 'numericInt' },
        },
      },
    },
    preprocessing: {
      strategy: 'dark_ui_invert_enhance',
      invert: true,
      suppressGreenIcons: true,
      numericUpscale: 2.5,
      textUpscale: 2.0,
    },
    confidenceThresholds: { high: 82, medium: 62, uncertain: 60 },
    learnedSamples: 9,
  },
  {
    id: 'cricbuzz_android_light_v1',
    name: 'Cricbuzz Android Scorecard (Light Theme)',
    screenshotType: 'mixed_scorecard',
    theme: 'light',
    version: 1,
    aspectRatioRange: [0.40, 0.65],
    chromeBottomNormY: 0.145,
    rightChevronCutoffX: 0.942,
    headerPatterns: {
      batting: ['Batter', 'R', 'B', '4s', '6s', 'SR'],
      bowling: ['Bowler', 'O', 'M', 'R', 'W', 'ER'],
      fall_of_wickets: ['Fall of Wickets', 'Score', 'Over'],
      powerplay: ['Powerplay', 'Over', 'Runs'],
      partnerships: ['Partnerships'],
    },
    sections: {
      batting: {
        rowStyle: 'two_line_with_dismissal',
        rightChevronCutoffX: 0.935,
        expectedRowHeightNorm: [0.052, 0.075],
        columns: {
          player: { xMin: 0.015, xMax: 0.468, dataType: 'text' },
          runs: { xMin: 0.468, xMax: 0.570, dataType: 'numericInt' },
          balls: { xMin: 0.570, xMax: 0.662, dataType: 'numericInt' },
          fours: { xMin: 0.662, xMax: 0.738, dataType: 'numericInt' },
          sixes: { xMin: 0.738, xMax: 0.812, dataType: 'numericInt' },
          strikeRate: { xMin: 0.812, xMax: 0.935, dataType: 'numericFloat' },
        },
      },
      bowling: {
        rowStyle: 'single_line',
        rightChevronCutoffX: 0.944,
        expectedRowHeightNorm: [0.036, 0.056],
        columns: {
          player: { xMin: 0.015, xMax: 0.470, dataType: 'text' },
          overs: { xMin: 0.470, xMax: 0.575, dataType: 'numericFloat' },
          maidens: { xMin: 0.575, xMax: 0.665, dataType: 'numericInt' },
          runs: { xMin: 0.665, xMax: 0.762, dataType: 'numericInt' },
          wickets: { xMin: 0.762, xMax: 0.845, dataType: 'numericInt' },
          economy: { xMin: 0.845, xMax: 0.944, dataType: 'numericFloat' },
        },
      },
      fall_of_wickets: {
        rowStyle: 'single_line',
        rightChevronCutoffX: 0.965,
        expectedRowHeightNorm: [0.034, 0.055],
        columns: {
          player: { xMin: 0.015, xMax: 0.580, dataType: 'text' },
          score: { xMin: 0.580, xMax: 0.805, dataType: 'numericOverScore' },
          over: { xMin: 0.805, xMax: 0.965, dataType: 'numericFloat' },
        },
      },
      powerplay: {
        rowStyle: 'single_line',
        rightChevronCutoffX: 0.965,
        expectedRowHeightNorm: [0.034, 0.055],
        columns: {
          type: { xMin: 0.015, xMax: 0.585, dataType: 'text' },
          over: { xMin: 0.585, xMax: 0.805, dataType: 'numericOverScore' },
          runs: { xMin: 0.805, xMax: 0.965, dataType: 'numericInt' },
        },
      },
    },
    preprocessing: {
      strategy: 'light_ui_clean_enhance',
      invert: false,
      suppressGreenIcons: true,
      numericUpscale: 2.5,
      textUpscale: 2.0,
    },
    confidenceThresholds: { high: 82, medium: 62, uncertain: 60 },
    learnedSamples: 1,
  },
];

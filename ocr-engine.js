/**
 * Cricbuzz Screenshot OCR Recognition & Orchestration Engine
 */

import { createOcrToken, isVerticallyClipped } from './geometry.js';
import { decodeImageSource, frameToBlob } from './image-utils.js';
import { CVBackend } from './cv-backend.js';
import { ColourDetector } from './colour-detector.js';
import { ImageAnalyzer } from './image-analyzer.js';
import { ImagePreprocessor } from './image-preprocessor.js';
import { LayoutDetector } from './layout-detector.js';
import { RowDetector } from './row-detector.js';
import { ColumnDetector } from './column-detector.js';
import { SpatialMapper } from './spatial-mapper.js';
import { TextNormalizer } from './text-normalizer.js';
import { ConfidenceEngine } from './confidence-engine.js';
import { BattingParser } from './batting-parser.js';
import { BowlingParser } from './bowling-parser.js';
import {
  parseInningsHeaderLine,
  parseExtrasLine,
  parseTotalLine,
  parseDidNotBatLine,
  parseFallOfWicketsRow,
  parsePowerplayRow,
  parsePartnershipRow,
} from './section-parsers.js';
import { ScorecardValidator } from './scorecard-validator.js';
import { IndexedDBManager } from './indexeddb-manager.js';
import { LayoutProfileManager } from './layout-profile-manager.js';

export const DEFAULT_OCR_CONFIG = {
  cvBackend: 'auto',
  maxProcessingWidth: 1440,
  numericCropUpscale: 2.5,
  textCropUpscale: 2.0,
  rightChevronCutoffX: 0.942,
  chromeTopMaxY: 0.145,
  tolerances: {
    rowMergeRatio: 0.48,
    columnOverlapMinRatio: 0.25,
    columnEdgePadding: 0.018,
    strikeRateTolerance: 0.65,
    economyTolerance: 0.16,
    edgeClipMarginY: 0.012,
  },
  confidenceThresholds: {
    high: 82,
    medium: 62,
    uncertain: 60,
    numericMin: 68,
    nameMin: 62,
  },
  tesseract: {
    language: 'eng',
    oem: 1,
    workerPath: null,
    corePath: null,
    langPath: null,
    regions: {
      playerName: { psm: 7, whitelist: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz .'-()" },
      dismissal: { psm: 7, whitelist: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz .'-()/&" },
      numericInt: { psm: 7, whitelist: '0123456789' },
      numericFloat: { psm: 7, whitelist: '0123456789.' },
      numericOverScore: { psm: 7, whitelist: '0123456789.-() ' },
      header: { psm: 7, whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 -()' },
      freeLine: { psm: 6, whitelist: '' },
    },
  },
};

export class OcrEngine {
  constructor(userConfig = {}) {
    this.config = deepMerge(DEFAULT_OCR_CONFIG, userConfig);
    this.cv = new CVBackend(this.config);
    this.colourDetector = new ColourDetector();
    this.analyzer = new ImageAnalyzer(this.colourDetector);
    this.preprocessor = new ImagePreprocessor(this.cv, this.colourDetector, this.config);
    this.layoutDetector = new LayoutDetector(this.cv, this.colourDetector, this.config);
    this.rowDetector = new RowDetector(this.config);
    this.columnDetector = new ColumnDetector(this.config);
    this.spatialMapper = new SpatialMapper(this.config);
    this.normalizer = new TextNormalizer();
    this.confidenceEngine = new ConfidenceEngine(this.config);
    this.battingParser = new BattingParser(this.normalizer, this.confidenceEngine);
    this.bowlingParser = new BowlingParser(this.normalizer, this.confidenceEngine);
    this.validator = new ScorecardValidator(this.confidenceEngine, this.config);
    this.dbManager = new IndexedDBManager();
    this.profileManager = new LayoutProfileManager(this.dbManager);

    this.tesseractWorker = null;
    this.tesseractReady = false;
  }

  async initialize({ initTesseract = true, onProgress = null } = {}) {
    await this.profileManager.initialize();

    if (!initTesseract) return this;
    if (this.tesseractReady && this.tesseractWorker) return this;

    const TesseractLib = this._resolveTesseractGlobal();
    if (!TesseractLib || typeof TesseractLib.createWorker !== 'function') {
      throw new Error(
        'Tesseract.js library not loaded. Include assets/tesseract/tesseract.min.js or CDN fallback before running live OCR.'
      );
    }

    const tCfg = this.config.tesseract;
    const workerOpts = {
      logger: (msg) => {
        if (typeof onProgress === 'function') {
          onProgress({
            stage: 'tesseract',
            status: msg.status,
            progress: Number(((msg.progress || 0) * 100).toFixed(1)),
          });
        }
      },
    };
    if (tCfg.workerPath) workerOpts.workerPath = tCfg.workerPath;
    if (tCfg.corePath) workerOpts.corePath = tCfg.corePath;
    if (tCfg.langPath) workerOpts.langPath = tCfg.langPath;

    this.tesseractWorker = await TesseractLib.createWorker(tCfg.language || 'eng', tCfg.oem ?? 1, workerOpts);
    this.tesseractReady = true;
    return this;
  }

  async terminate() {
    if (this.tesseractWorker && typeof this.tesseractWorker.terminate === 'function') {
      await this.tesseractWorker.terminate();
      this.tesseractWorker = null;
      this.tesseractReady = false;
    }
  }

  async processScreenshot(imageSource, { onProgress = null, learnProfile = true } = {}) {
    const startMs = nowMs();
    const emit = (stage, progress, detail = '') => {
      if (typeof onProgress === 'function') onProgress({ stage, progress, detail });
    };

    emit('decode', 5, 'Decoding screenshot pixels');
    const rawFrame = await decodeImageSource(imageSource);

    emit('analyze', 12, 'Analyzing resolution, theme, contrast & overlays');
    const analysis = this.analyzer.analyze(rawFrame);
    const working = this.preprocessor.prepareWorkingFrame(rawFrame, analysis);
    const frame = working.frame;

    emit('profile', 18, 'Matching IndexedDB layout profile');
    const { profile } = await this.profileManager.matchProfile(analysis);

    emit('layout', 25, 'Running CV divider & band geometry detection');
    const geometry = this.layoutDetector.detectGeometry(frame, analysis, profile);

    await this.initialize({ initTesseract: true, onProgress });

    emit('ocr_regions', 35, `Running region-based OCR across ${geometry.bands.length} bands`);
    const allTokens = [];
    const substituteRowFlags = new Map();

    for (let i = 0; i < geometry.bands.length; i++) {
      const band = geometry.bands[i];
      const scanBox = {
        x: Math.round(frame.width * 0.01),
        y: band.bbox.y,
        width: Math.min(frame.width - Math.round(frame.width * 0.02), geometry.tableRegion.rightChevronCutoffX),
        height: band.bbox.height,
      };
      const tokens = await this._recognizeRegion(frame, scanBox, {
        regionType: 'freeLine',
        analysis,
        psm: 6,
      });

      for (const tok of tokens) {
        tok.colorMeta = this.colourDetector.analyzeRegionColor(frame, tok.bbox, analysis.theme);
      }
      allTokens.push(...tokens);

      emit(
        'ocr_regions',
        35 + Math.round(((i + 1) / Math.max(1, geometry.bands.length)) * 35),
        `Scanned band ${i + 1}/${geometry.bands.length}`
      );
    }

    emit('ocr_refine', 74, 'Refining player names & numeric columns with specialized whitelists');
    const preliminary = this.processRecognizedTokens(allTokens, {
      imageWidth: frame.width,
      imageHeight: frame.height,
      originalWidth: working.originalWidth,
      originalHeight: working.originalHeight,
      theme: analysis.theme,
      dividers: geometry.dividers,
      profile,
      analysis,
      geometry,
    });

    const refinedTokens = [...allTokens];
    const targetRecords = [...(preliminary.batting || []), ...(preliminary.bowling || [])];

    for (let rIdx = 0; rIdx < targetRecords.length; rIdx++) {
      const rec = targetRecords[rIdx];
      const sectionType = rec.recordType;
      const colModel = preliminary._internalColumnModels?.[sectionType];
      if (!colModel || !rec.rowBBox) continue;

      const primaryRowY = rec.fields?.player?.bbox?.y ?? rec.rowBBox.y;
      const primaryRowH = Math.max(
        rec.fields?.player?.bbox?.height ?? 18,
        Math.round(frame.height * 0.024)
      );

      const nameCol = colModel.columns.player;
      if (nameCol) {
        const nameBox = {
          x: nameCol.xMin,
          y: Math.max(0, primaryRowY - 4),
          width: nameCol.width,
          height: Math.min(frame.height - Math.max(0, primaryRowY - 4), primaryRowH + 8),
        };
        const nameRes = await this._recognizeRegionWithMeta(frame, nameBox, {
          regionType: 'playerName',
          analysis,
          psm: this.config.tesseract.regions.playerName.psm,
          whitelist: this.config.tesseract.regions.playerName.whitelist,
        });
        if (nameRes.substituteArrowDetected) {
          substituteRowFlags.set(Math.round(primaryRowY / 10), true);
        }
        if (nameRes.tokens.length > 0) {
          this._replaceTokensInBox(refinedTokens, nameBox, nameRes.tokens, frame, analysis.theme);
        }
      }

      for (const colKey of colModel.orderedKeys) {
        if (colKey === 'player') continue;
        const col = colModel.columns[colKey];
        const cellBox = {
          x: col.xMin,
          y: Math.max(0, primaryRowY - 4),
          width: col.width,
          height: Math.min(frame.height - Math.max(0, primaryRowY - 4), primaryRowH + 8),
        };
        const regionKey = col.dataType === 'numericInt' ? 'numericInt' : 'numericFloat';
        const tRegion = this.config.tesseract.regions[regionKey];

        let cellRes = await this._recognizeRegionWithMeta(frame, cellBox, {
          regionType: 'numeric',
          analysis,
          psm: tRegion.psm,
          whitelist: tRegion.whitelist,
        });

        const avgConf = cellRes.tokens.length
          ? cellRes.tokens.reduce((a, t) => a + t.confidence, 0) / cellRes.tokens.length
          : 0;
        if (cellRes.tokens.length === 0 || avgConf < this.config.confidenceThresholds.numericMin) {
          const retryRes = await this._recognizeRegionWithMeta(frame, cellBox, {
            regionType: 'numeric',
            analysis,
            psm: tRegion.psm,
            whitelist: tRegion.whitelist,
            useSauvolaRetry: true,
          });
          const retryConf = retryRes.tokens.length
            ? retryRes.tokens.reduce((a, t) => a + t.confidence, 0) / retryRes.tokens.length
            : 0;
          if (retryRes.tokens.length > 0 && retryConf > avgConf) {
            cellRes = retryRes;
          }
        }

        if (cellRes.tokens.length > 0) {
          this._replaceTokensInBox(refinedTokens, cellBox, cellRes.tokens, frame, analysis.theme);
        }
      }
    }

    emit('spatial_and_validate', 90, 'Running spatial association & 5-level cricket validation');
    const finalResult = this.processRecognizedTokens(refinedTokens, {
      imageWidth: frame.width,
      imageHeight: frame.height,
      originalWidth: working.originalWidth,
      originalHeight: working.originalHeight,
      theme: analysis.theme,
      dividers: geometry.dividers,
      profile,
      analysis,
      geometry,
      substituteRowFlags,
    });

    if (learnProfile && finalResult._internalColumnModels) {
      for (const [secType, colModel] of Object.entries(finalResult._internalColumnModels)) {
        await this.profileManager.learnFromCalibration(profile, secType, colModel, {
          overallConfidence: finalResult.overallConfidence,
          theme: analysis.theme,
          aspectRatio: analysis.aspectRatio,
        });
      }
    }

    const elapsedMs = Number((nowMs() - startMs).toFixed(1));
    const memoryMB = getHeapMemoryMB();

    delete finalResult._internalColumnModels;
    finalResult.metrics = {
      processingTimeMs: elapsedMs,
      memoryHeapUsedMB: memoryMB,
      cvBackend: this.cv.activeBackend,
      preprocessingStrategy: analysis.selectedStrategy.name,
      profileId: profile.id,
      bandsDetected: geometry.bands.length,
      dividersDetected: geometry.dividers.length,
    };

    emit('complete', 100, `Completed in ${elapsedMs} ms`);
    return finalResult;
  }

  processRecognizedTokens(
    rawTokens,
    {
      imageWidth,
      imageHeight,
      originalWidth = imageWidth,
      originalHeight = imageHeight,
      theme = 'dark',
      dividers = [],
      profile = null,
      analysis = null,
      substituteRowFlags = new Map(),
    }
  ) {
    const activeProfile = profile || this._defaultProfileForTheme(theme);
    const chromeMinY = Math.round(imageHeight * (activeProfile.chromeBottomNormY ?? this.config.chromeTopMaxY ?? 0.145));
    const overlayMask = analysis?.moveToTopOverlay?.detected
      ? analysis.moveToTopOverlay.normalizedBBox
      : null;

    const filteredTokens = [];
    for (const tok of rawTokens) {
      if (!tok || !tok.text || !tok.text.trim()) continue;
      if (tok.centerY < chromeMinY) continue;
      if (overlayMask && this._insideNormalizedBox(tok, overlayMask)) continue;
      if (/^move\s+to\s+top$/i.test(tok.text.trim())) continue;
      filteredTokens.push(tok);
    }

    const lines = this.rowDetector.clusterIntoLines(filteredTokens, imageWidth, imageHeight, dividers);
    const segmented = this._segmentLinesIntoSections(lines);

    const allBattingRecords = [];
    const allBowlingRecords = [];
    const allWarnings = [];
    const allUnclassified = [];
    const fallOfWickets = [];
    const powerplay = [];
    const partnerships = [];
    const inningsHeaders = [];
    let matchBanner = null;
    let extras = null;
    let total = null;
    let didNotBat = [];
    let activeInningsTeam = null;
    const internalColumnModels = {};
    let hasExplicitBattingHeader = false;
    let hasExplicitBowlingHeader = false;

    for (const sec of segmented.sections) {
      if (sec.type === 'match_banner') {
        matchBanner = sec.lines.map((l) => l.text).join(' ').trim();
        continue;
      }

      if (sec.type === 'innings_header') {
        for (const l of sec.lines) {
          const parsed = parseInningsHeaderLine(l.text);
          if (parsed) {
            inningsHeaders.push(parsed);
            activeInningsTeam = parsed.team;
          }
        }
        continue;
      }

      if (sec.type === 'extras') {
        const parsed = parseExtrasLine(sec.lines.map((l) => l.text).join(' '));
        if (parsed) extras = parsed;
        continue;
      }

      if (sec.type === 'total') {
        const parsed = parseTotalLine(sec.lines.map((l) => l.text).join(' '));
        if (parsed) total = parsed;
        continue;
      }

      if (sec.type === 'did_not_bat') {
        const dnbLines = sec.lines.filter((l) => !/^did\s*not\s*bat$/i.test(l.text.trim()));
        for (const l of dnbLines) {
          const clip = isVerticallyClipped(l.bbox, imageHeight, this.config.tolerances.edgeClipMarginY);
          const names = parseDidNotBatLine(l.text);
          didNotBat.push(...names);
          if (clip.clippedBottom) {
            allWarnings.push({ level: 2, code: 'did_not_bat_vertically_clipped_bottom', rawText: l.text });
          }
        }
        continue;
      }

      if (sec.type === 'fan_poll') continue;

      if (sec.type === 'batting') {
        if (sec.headerLine) hasExplicitBattingHeader = true;
        const colModel = this.columnDetector.detectColumns('batting', sec.headerLine, imageWidth, activeProfile);
        internalColumnModels.batting = colModel;

        const { rows, orphanDismissals } = this.rowDetector.groupBattingLines(sec.bodyLines, imageHeight, dividers);
        for (const orph of orphanDismissals) {
          allWarnings.push({ level: 2, code: 'orphan_scrolled_dismissal_ignored', rawText: orph.text, bbox: orph.bbox });
        }

        const mappedRows = rows.map((r) => ({
          ...r,
          substituteArrowDetected: substituteRowFlags.get(Math.round(r.primaryLine.bbox.y / 10)) || false,
          spatial: this.spatialMapper.mapRowTokensToColumns(r.primaryLine, colModel, imageWidth, imageHeight),
        }));

        const parsed = this.battingParser.parseRows(mappedRows, {
          imageWidth,
          imageHeight,
          inningsTeam: activeInningsTeam,
        });
        allBattingRecords.push(...parsed.records);
        allWarnings.push(...parsed.warnings);
        allUnclassified.push(...parsed.unclassifiedTokens);
        continue;
      }

      if (sec.type === 'bowling') {
        if (sec.headerLine) hasExplicitBowlingHeader = true;
        const colModel = this.columnDetector.detectColumns('bowling', sec.headerLine, imageWidth, activeProfile);
        internalColumnModels.bowling = colModel;

        const mappedRows = sec.bodyLines.map((line) => ({
          primaryLine: line,
          substituteArrowDetected: false,
          spatial: this.spatialMapper.mapRowTokensToColumns(line, colModel, imageWidth, imageHeight),
        }));

        const parsed = this.bowlingParser.parseRows(mappedRows, {
          imageWidth,
          imageHeight,
          inningsTeam: activeInningsTeam,
        });
        allBowlingRecords.push(...parsed.records);
        allWarnings.push(...parsed.warnings);
        allUnclassified.push(...parsed.unclassifiedTokens);
        continue;
      }

      if (sec.type === 'fall_of_wickets') {
        const colModel = this.columnDetector.detectColumns('fall_of_wickets', sec.headerLine, imageWidth, activeProfile);
        internalColumnModels.fall_of_wickets = colModel;
        for (const line of sec.bodyLines) {
          const spatial = this.spatialMapper.mapRowTokensToColumns(line, colModel, imageWidth, imageHeight);
          const fow = parseFallOfWicketsRow(spatial.cells, line.text);
          if (fow.player) fallOfWickets.push(fow);
          if (spatial.unclassifiedTokens.length) allUnclassified.push(...spatial.unclassifiedTokens);
        }
        continue;
      }

      if (sec.type === 'powerplay') {
        for (const line of sec.bodyLines) {
          const clip = isVerticallyClipped(line.bbox, imageHeight, this.config.tolerances.edgeClipMarginY);
          const pp = parsePowerplayRow(line.text);
          if (pp) {
            pp.clipped = clip.clipped;
            powerplay.push(pp);
          } else if (clip.clippedBottom) {
            allWarnings.push({ level: 2, code: 'powerplay_row_clipped_bottom', rawText: line.text });
          } else {
            allUnclassified.push(...line.tokens);
          }
        }
        continue;
      }

      if (sec.type === 'partnerships') {
        for (const line of sec.bodyLines) {
          const p = parsePartnershipRow(line.text);
          if (p) partnerships.push(p);
          else allUnclassified.push(...line.tokens);
        }
        continue;
      }

      for (const line of sec.lines || []) {
        allUnclassified.push(...line.tokens);
      }
    }

    const isFullBattingVisible = hasExplicitBattingHeader && total !== null && extras !== null;
    const isFullBowlingVisible = hasExplicitBowlingHeader && (fallOfWickets.length > 0 || total !== null);
    const valRes = this.validator.validateAll({
      battingRecords: allBattingRecords,
      bowlingRecords: allBowlingRecords,
      extras,
      total,
      isFullBattingVisible,
      isFullBowlingVisible,
    });
    allWarnings.push(...valRes.warnings);

    const records = [...allBattingRecords, ...allBowlingRecords];
    const sectionSummary = segmented.sections.map((s) => ({
      type: s.type,
      headerlessInferred: Boolean(s.headerlessInferred),
      rowCount: s.bodyLines ? s.bodyLines.length : (s.lines ? s.lines.length : 0),
    }));
    const screenshotType = this.layoutDetector.classifyScreenshotType(sectionSummary);
    const overallConfidence = this.confidenceEngine.computeOverallConfidence(
      records,
      allWarnings,
      allUnclassified.length
    );

    return {
      screenshotType,
      imageDimensions: { width: originalWidth, height: originalHeight },
      theme,
      records,
      batting: allBattingRecords,
      bowling: allBowlingRecords,
      extras,
      total,
      didNotBat,
      fallOfWickets,
      powerplay,
      partnerships,
      matchInfo: { banner: matchBanner, inningsHeaders },
      sections: sectionSummary,
      unclassifiedTokens: allUnclassified,
      warnings: allWarnings,
      overallConfidence,
      _internalColumnModels: internalColumnModels,
    };
  }

  _segmentLinesIntoSections(lines) {
    const sections = [];
    let current = null;

    const pushCurrent = () => {
      if (current) sections.push(current);
      current = null;
    };

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const headerHit = this.layoutDetector.classifySectionHeaderText(line.text, {
        normalizedY: line.normalizedCenterY,
      });

      if (headerHit) {
        if (headerHit.type === 'fan_poll') {
          pushCurrent();
          current = { type: 'fan_poll', headerLine: line, lines: [line], bodyLines: [] };
          continue;
        }
        if (['extras', 'total', 'innings_header', 'match_banner'].includes(headerHit.type)) {
          pushCurrent();
          sections.push({ type: headerHit.type, headerLine: null, lines: [line], bodyLines: [] });
          continue;
        }
        if (headerHit.type === 'did_not_bat') {
          pushCurrent();
          current = { type: 'did_not_bat', headerLine: line, lines: [line], bodyLines: [] };
          continue;
        }
        pushCurrent();
        current = {
          type: headerHit.type,
          headerLine: line,
          lines: [line],
          bodyLines: [],
          headerlessInferred: false,
        };
        continue;
      }

      if (current && (current.type === 'fan_poll' || current.type === 'did_not_bat')) {
        current.lines.push(line);
        continue;
      }

      if (!current) {
        const inferred = this._inferHeaderlessSectionType(lines, i);
        current = { type: inferred, headerLine: null, lines: [], bodyLines: [], headerlessInferred: true };
      }

      current.lines.push(line);
      current.bodyLines.push(line);
    }

    pushCurrent();
    return { sections };
  }

  _inferHeaderlessSectionType(lines, startIndex) {
    const sample = lines.slice(startIndex, startIndex + 5);
    const sampleTexts = sample.map((l) => l.text);

    for (let j = startIndex; j < Math.min(lines.length, startIndex + 8); j++) {
      const t = lines[j].text.trim().toLowerCase();
      if (/^extras\b/.test(t) || /^total\b/.test(t)) return 'batting';
      if (/^powerplay\b/.test(t)) return 'fall_of_wickets';
      if (/^partnerships?\b/.test(t)) return 'powerplay';
    }

    for (const text of sampleTexts) {
      if (/\b\d{1,3}\s*[-\/]\s*\d{1,2}\s+\d{1,2}\.\d\b/.test(text)) return 'fall_of_wickets';
      if (/^(not\s*out|c\s+.+\bb\s+|b\s+[A-Z]|lbw\b|run\s*out)/i.test(text.trim())) return 'batting';
      if (/\d+\(\d+\)\s+\d+\(\d+\)/.test(text)) return 'partnerships';
    }

    const first = sample[0];
    if (first) {
      const numericTokens = first.tokens.filter((t) => t.normalizedCenterX > 0.45 && /\d/.test(t.text));
      if (numericTokens.length >= 4) return 'batting';
    }
    return 'unknown';
  }

  async _recognizeRegion(frame, bbox, opts) {
    const res = await this._recognizeRegionWithMeta(frame, bbox, opts);
    return res.tokens;
  }

  async _recognizeRegionWithMeta(frame, bbox, { regionType = 'general', analysis, psm = 6, whitelist = '', useSauvolaRetry = false }) {
    const prep = useSauvolaRetry
      ? this.preprocessor.preprocessRetryBinarized(frame, bbox, analysis, regionType)
      : this.preprocessor.preprocessRegion(frame, bbox, { regionType, analysis });

    const blob = await frameToBlob(prep.processedFrame, 'image/png');
    await this.tesseractWorker.setParameters({
      tessedit_pageseg_mode: String(psm),
      tessedit_char_whitelist: whitelist || '',
    });

    const result = await this.tesseractWorker.recognize(blob, {}, { text: true, blocks: true });
    const rawWords = this._extractWordsFromTesseractResult(result?.data);

    const tokens = [];
    for (const w of rawWords) {
      const txt = String(w.text || '').trim();
      if (!txt) continue;

      const wb = w.bbox || { x0: 0, y0: 0, x1: prep.processedFrame.width, y1: prep.processedFrame.height };
      const unpadX0 = Math.max(0, wb.x0 - prep.padPx);
      const unpadY0 = Math.max(0, wb.y0 - prep.padPx);
      const unpadX1 = Math.max(unpadX0 + 1, wb.x1 - prep.padPx);
      const unpadY1 = Math.max(unpadY0 + 1, wb.y1 - prep.padPx);

      const fullBox = {
        x: Math.round(prep.cropOffsetX + unpadX0 / prep.scaleX),
        y: Math.round(prep.cropOffsetY + unpadY0 / prep.scaleY),
        width: Math.max(1, Math.round((unpadX1 - unpadX0) / prep.scaleX)),
        height: Math.max(1, Math.round((unpadY1 - unpadY0) / prep.scaleY)),
      };

      tokens.push(
        createOcrToken({
          text: txt,
          rawText: txt,
          confidence: w.confidence ?? 0,
          bbox: fullBox,
          imageWidth: frame.width,
          imageHeight: frame.height,
          regionType,
        })
      );
    }

    return {
      tokens,
      substituteArrowDetected: prep.substituteArrowDetected,
      strategyName: prep.strategyName,
    };
  }

  _extractWordsFromTesseractResult(data) {
    if (!data) return [];
    if (Array.isArray(data.words) && data.words.length > 0) return data.words;
    const words = [];
    if (Array.isArray(data.blocks)) {
      for (const block of data.blocks) {
        for (const para of block.paragraphs || []) {
          for (const line of para.lines || []) {
            for (const word of line.words || []) words.push(word);
          }
        }
      }
    }
    return words;
  }

  _replaceTokensInBox(tokenList, box, newTokens, frame, theme) {
    for (let i = tokenList.length - 1; i >= 0; i--) {
      const t = tokenList[i];
      if (
        t.centerX >= box.x &&
        t.centerX <= box.x + box.width &&
        t.centerY >= box.y &&
        t.centerY <= box.y + box.height
      ) {
        tokenList.splice(i, 1);
      }
    }
    for (const nt of newTokens) {
      nt.colorMeta = this.colourDetector.analyzeRegionColor(frame, nt.bbox, theme);
      tokenList.push(nt);
    }
  }

  _insideNormalizedBox(token, normBox) {
    return (
      token.normalizedCenterX >= normBox.normalizedX &&
      token.normalizedCenterX <= normBox.normalizedX + normBox.normalizedWidth &&
      token.normalizedCenterY >= normBox.normalizedY &&
      token.normalizedCenterY <= normBox.normalizedY + normBox.normalizedHeight
    );
  }

  _defaultProfileForTheme(theme) {
    return {
      id: `fallback_${theme}`,
      theme,
      chromeBottomNormY: 0.145,
      rightChevronCutoffX: 0.942,
      sections: {
        batting: {
          rightChevronCutoffX: 0.935,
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
          rightChevronCutoffX: 0.944,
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
          rightChevronCutoffX: 0.965,
          columns: {
            player: { xMin: 0.015, xMax: 0.580, dataType: 'text' },
            score: { xMin: 0.580, xMax: 0.805, dataType: 'numericOverScore' },
            over: { xMin: 0.805, xMax: 0.965, dataType: 'numericFloat' },
          },
        },
      },
    };
  }

  _resolveTesseractGlobal() {
    if (typeof globalThis !== 'undefined' && globalThis.Tesseract) {
      return globalThis.Tesseract;
    }
    return null;
  }
}

function deepMerge(target, source) {
  const out = { ...target };
  if (!source || typeof source !== 'object') return out;
  for (const [k, v] of Object.entries(source)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && target[k] && typeof target[k] === 'object') {
      out[k] = deepMerge(target[k], v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function nowMs() {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') return performance.now();
  return Date.now();
}

function getHeapMemoryMB() {
  if (typeof performance !== 'undefined' && performance.memory) {
    return Number((performance.memory.usedJSHeapSize / (1024 * 1024)).toFixed(2));
  }
  if (typeof process !== 'undefined' && typeof process.memoryUsage === 'function') {
    return Number((process.memoryUsage().heapUsed / (1024 * 1024)).toFixed(2));
  }
  return null;
}

/**
 * Context-Aware Text Normalization & OCR Confusion Correction Engine
 * NEVER applies numeric confusion replacements to player names or dismissals.
 */

const NUMERIC_CONFUSION_MAP = {
  O: '0', o: '0', Q: '0', D: '0',
  I: '1', l: '1', '|': '1', '!': '1',
  S: '5', s: '5', B: '8', Z: '2', z: '2', g: '9', ',': '.',
};

export class TextNormalizer {
  normalizePlayerName(rawText, { substituteArrowDetected = false } = {}) {
    const original = String(rawText ?? '');
    let cleaned = original
      .replace(/[←→↔↖↗↙↘⬅➡]/g, ' ')
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/[|_~`^•·]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    let isSubstitute = Boolean(substituteArrowDetected) || /[←⬅]/.test(original);
    if (/\s*(<-|<|\+|\*)$/.test(cleaned)) {
      isSubstitute = true;
      cleaned = cleaned.replace(/\s*(<-|<|\+|\*)$/, '').trim();
    }

    let roleTag = null;
    const roleMatch = cleaned.match(/\((c\s*&\s*wk|wk\s*&\s*c|wk|c)\)/i);
    if (roleMatch) {
      roleTag = roleMatch[1].toLowerCase().replace(/\s+/g, ' ');
      cleaned = cleaned.replace(roleMatch[0], '').replace(/\s+/g, ' ').trim();
    }

    cleaned = cleaned.replace(/^[^A-Za-z]+/, '').replace(/[^A-Za-z.'\-]+$/, '').trim();
    const hasMergedDigits = /\d/.test(cleaned);

    return {
      value: cleaned,
      rawText: original,
      roleTag,
      isSubstitute,
      hasMergedDigits,
      correctionsApplied: cleaned !== original.trim() ? ['name_whitespace_or_tag_normalized'] : [],
    };
  }

  normalizeDismissal(rawText) {
    const original = String(rawText ?? '');
    let cleaned = original
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/\s+/g, ' ')
      .trim();

    const corrections = [];
    if (/^Ibw\b/.test(cleaned)) {
      cleaned = cleaned.replace(/^Ibw\b/, 'lbw');
      corrections.push('Ibw_to_lbw');
    }
    if (/^not\s*out$/i.test(cleaned)) {
      cleaned = 'not out';
    }

    return {
      value: cleaned,
      rawText: original,
      correctionsApplied: corrections,
    };
  }

  normalizeInteger(rawText, fieldName = 'numeric') {
    const original = String(rawText ?? '').trim();
    if (!original) {
      return { value: null, rawText: original, correctionsApplied: [], validSyntax: true };
    }

    let working = original;
    const corrections = [];
    if (/^[0-9OoIl|SBZz]+[vV>]$/.test(working)) {
      working = working.slice(0, -1);
      corrections.push('stripped_trailing_chevron_artifact');
    }

    let mapped = '';
    for (const ch of working) {
      if (ch >= '0' && ch <= '9') {
        mapped += ch;
      } else if (Object.prototype.hasOwnProperty.call(NUMERIC_CONFUSION_MAP, ch) && ch !== ',') {
        mapped += NUMERIC_CONFUSION_MAP[ch];
        corrections.push(`confusion_${ch}_to_${NUMERIC_CONFUSION_MAP[ch]}`);
      } else if (ch === ' ') {
        continue;
      } else {
        mapped += ch;
      }
    }

    if (!/^\d+$/.test(mapped)) {
      return {
        value: null,
        rawText: original,
        normalizedText: mapped,
        correctionsApplied: corrections,
        validSyntax: false,
        reason: `non_integer_token_in_${fieldName}`,
      };
    }

    return {
      value: parseInt(mapped, 10),
      rawText: original,
      normalizedText: mapped,
      correctionsApplied: corrections,
      validSyntax: true,
    };
  }

  normalizeDecimal(rawText, fieldName = 'decimal') {
    const original = String(rawText ?? '').trim();
    if (!original) {
      return { value: null, rawText: original, correctionsApplied: [], validSyntax: true };
    }

    let working = original;
    const corrections = [];
    if (/^[0-9OoIl|SBZz.,]+[vV>]$/.test(working)) {
      working = working.slice(0, -1);
      corrections.push('stripped_trailing_chevron_artifact');
    }

    let mapped = '';
    for (const ch of working) {
      if ((ch >= '0' && ch <= '9') || ch === '.') {
        mapped += ch;
      } else if (Object.prototype.hasOwnProperty.call(NUMERIC_CONFUSION_MAP, ch)) {
        mapped += NUMERIC_CONFUSION_MAP[ch];
        corrections.push(`confusion_${ch}_to_${NUMERIC_CONFUSION_MAP[ch]}`);
      } else if (ch === ' ') {
        continue;
      } else {
        mapped += ch;
      }
    }

    if (/\.\.+/.test(mapped)) {
      mapped = mapped.replace(/\.\.+/, '.');
      corrections.push('collapsed_duplicate_decimal');
    }

    if (!/^\d+(?:\.\d+)?$/.test(mapped)) {
      return {
        value: null,
        rawText: original,
        normalizedText: mapped,
        correctionsApplied: corrections,
        validSyntax: false,
        reason: `non_decimal_token_in_${fieldName}`,
      };
    }

    return {
      value: parseFloat(mapped),
      rawText: original,
      normalizedText: mapped,
      correctionsApplied: corrections,
      validSyntax: true,
    };
  }
}

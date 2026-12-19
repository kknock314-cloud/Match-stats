/**
 * Universal Test Runner (Node CLI via `npm test` + Browser Demo UI import)
 */

import { runValidationTests } from './validation-tests.js';
import { runOcrRegressionTests } from './ocr-tests.js';

export async function runAllTestSuites() {
  const validation = await runValidationTests();
  const ocrRegression = await runOcrRegressionTests();
  const total = validation.total + ocrRegression.total;
  const passed = validation.passed + ocrRegression.passed;
  const failed = validation.failed + ocrRegression.failed;
  return { total, passed, failed, suites: [validation, ocrRegression] };
}

if (typeof process !== 'undefined' && process.argv?.[1]?.endsWith('run-tests.mjs')) {
  runAllTestSuites()
    .then((summary) => {
      for (const s of summary.suites) {
        console.log(`\n=== ${s.suite} (${s.passed}/${s.total}) ===`);
        for (const r of s.results) {
          console.log(`  [${r.passed ? 'PASS' : 'FAIL'}] ${r.name}${r.error ? ' -> ' + r.error : ''}`);
        }
      }
      console.log(`\nTOTAL: ${summary.passed}/${summary.total} passed, ${summary.failed} failed.`);
      if (summary.failed > 0) process.exit(1);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}

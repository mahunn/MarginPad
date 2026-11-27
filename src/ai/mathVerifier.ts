/**
 * Client-side deterministic math equivalence verifier, symbolic solver & 2D function evaluator
 * powered by @cortex-js/compute-engine.
 * Runs 100% in the browser ($0 cost) to verify whether two LaTeX math expressions are
 * genuinely unequal, solve/simplify expressions, and sample 2D curves for interactive graph cards.
 */

let cePromise: Promise<any> | null = null;

async function getComputeEngine() {
  if (!cePromise) {
    cePromise = import('@cortex-js/compute-engine').then(
      (mod) => new mod.ComputeEngine()
    );
  }
  return cePromise;
}

export function normalizeMathLatex(raw: string): string {
  return raw
    .trim()
    .replace(/^\$+|\$+$/g, '')
    .replace(/\\text\{[^}]*\}/g, ' ')
    .replace(/\\(?:quad|qquad|displaystyle|!|,|;| )/g, ' ')
    .replace(/\\left\s*([([{|])/g, '$1')
    .replace(/\\right\s*([)\]}|])/g, '$1')
    .replace(/×|\\times/g, ' \\cdot ')
    .replace(/÷|\\div/g, ' / ')
    .replace(/−/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripEquationSides(latex: string): string[] {
  const cleaned = normalizeMathLatex(latex);
  return cleaned
    .replace(/\\implies|\\Rightarrow|\\iff|\\Leftrightarrow|->/g, '=')
    .split('=')
    .map((s) => s.trim())
    .filter(Boolean);
}

const PROBE_POINTS: Record<string, number>[] = [
  { x: 1.37, y: -0.83, z: 2.11, t: 1.53, a: 1.29, b: -1.71, n: 3 },
  { x: -2.19, y: 1.67, z: -1.31, t: 0.79, a: -0.93, b: 2.23, n: 4 },
  { x: 3.83, y: 2.41, z: 0.59, t: -1.43, a: 2.17, b: 0.61, n: 5 },
  { x: 0.71, y: -1.91, z: -2.07, t: 2.39, a: -1.57, b: -0.89, n: 2 },
];

function evaluateNumericAt(ce: any, expr: any, bindings: Record<string, number>): number | null {
  try {
    const subbed = expr.subs(bindings);
    const val = subbed.N().valueOf();
    if (typeof val === 'number' && Number.isFinite(val)) {
      return val;
    }
    const numVal = Number(subbed.N().numericValue);
    if (Number.isFinite(numVal)) {
      return numVal;
    }
  } catch {
    // ignore evaluation errors at singular points
  }
  return null;
}

function areSingleExpressionsEquivalent(ce: any, latexA: string, latexB: string): boolean | null {
  const cleanA = normalizeMathLatex(latexA);
  const cleanB = normalizeMathLatex(latexB);
  if (!cleanA || !cleanB) return null;
  if (cleanA.replace(/\s+/g, '') === cleanB.replace(/\s+/g, '')) return true;

  try {
    const exprA = ce.parse(cleanA);
    const exprB = ce.parse(cleanB);
    if (!exprA.isValid || !exprB.isValid) return null;

    const symbolicEq = exprA.isEqual(exprB);
    if (symbolicEq === true) return true;

    const diff = ce.parse(`(${cleanA}) - (${cleanB})`).simplify();
    if (diff.isValid && (diff.isZero === true || diff.isEqual(ce.parse('0')) === true)) {
      return true;
    }

    let validSampleCount = 0;
    let allClose = true;
    for (const pt of PROBE_POINTS) {
      const valA = evaluateNumericAt(ce, exprA, pt);
      const valB = evaluateNumericAt(ce, exprB, pt);
      if (valA === null || valB === null) continue;
      validSampleCount++;
      const scale = Math.max(1, Math.abs(valA), Math.abs(valB));
      if (Math.abs(valA - valB) > 1e-6 * scale) {
        allClose = false;
        break;
      }
    }

    if (validSampleCount >= 2) {
      return allClose;
    }

    if (typeof symbolicEq === 'boolean') {
      return symbolicEq;
    }
  } catch {
    return null;
  }

  return null;
}

function hasFreeVariables(_ce: any, expr: any): boolean {
  try {
    const syms: string[] = expr.symbols ?? expr.freeVars ?? [];
    if (Array.isArray(syms) && syms.length > 0) {
      return syms.some((s) => !['Pi', 'ExponentialE', 'ImaginaryUnit'].includes(s));
    }
    const ltx = String(expr.latex ?? '');
    return /[a-zA-Z]/.test(ltx.replace(/\\[a-zA-Z]+/g, ''));
  } catch {
    return false;
  }
}

export async function verifyMistakeWithCAS(
  wrongLatex: string,
  correctedLatex: string
): Promise<{ verifiedDistinct: boolean; checkedByCAS: boolean }> {
  if (!wrongLatex.trim() || !correctedLatex.trim()) {
    return { verifiedDistinct: true, checkedByCAS: false };
  }

  try {
    const ce = await getComputeEngine();
    const wrongSides = stripEquationSides(wrongLatex);
    const rightSides = stripEquationSides(correctedLatex);

    if (wrongSides.length === 1 && rightSides.length === 1) {
      const eq = areSingleExpressionsEquivalent(ce, wrongSides[0], rightSides[0]);
      if (eq !== null) {
        return { verifiedDistinct: !eq, checkedByCAS: true };
      }
      return { verifiedDistinct: true, checkedByCAS: false };
    }

    if (wrongSides.length === 1 && rightSides.length === 2) {
      const eqRhs = areSingleExpressionsEquivalent(ce, wrongSides[0], rightSides[1]);
      if (eqRhs === true) {
        return { verifiedDistinct: false, checkedByCAS: true };
      }
    } else if (wrongSides.length === 2 && rightSides.length === 1) {
      const eqRhs = areSingleExpressionsEquivalent(ce, wrongSides[1], rightSides[0]);
      if (eqRhs === true) {
        return { verifiedDistinct: false, checkedByCAS: true };
      }
    }

    if (wrongSides.length >= 2 && rightSides.length >= 2) {
      const wL = wrongSides[wrongSides.length - 2];
      const wR = wrongSides[wrongSides.length - 1];
      const rL = rightSides[rightSides.length - 2];
      const rR = rightSides[rightSides.length - 1];

      const directMatch =
        (areSingleExpressionsEquivalent(ce, wL, rL) === true &&
          areSingleExpressionsEquivalent(ce, wR, rR) === true) ||
        (areSingleExpressionsEquivalent(ce, wL, rR) === true &&
          areSingleExpressionsEquivalent(ce, wR, rL) === true);

      if (directMatch) {
        return { verifiedDistinct: false, checkedByCAS: true };
      }

      const diffWrong = ce.parse(`(${wL}) - (${wR})`).simplify();
      const diffRight = ce.parse(`(${rL}) - (${rR})`).simplify();

      if (diffWrong.isValid && diffRight.isValid) {
        const eqDiff =
          areSingleExpressionsEquivalent(ce, diffWrong.latex, diffRight.latex) === true ||
          areSingleExpressionsEquivalent(ce, diffWrong.latex, `-(${diffRight.latex})`) === true;
        if (eqDiff) {
          return { verifiedDistinct: false, checkedByCAS: true };
        }

        if (hasFreeVariables(ce, diffWrong) && hasFreeVariables(ce, diffRight)) {
          const ratios: number[] = [];
          let validProbes = 0;
          for (const pt of PROBE_POINTS) {
            const vW = evaluateNumericAt(ce, diffWrong, pt);
            const vR = evaluateNumericAt(ce, diffRight, pt);
            if (vW === null || vR === null) continue;
            validProbes++;
            if (Math.abs(vR) > 1e-7 && Math.abs(vW) > 1e-7) {
              ratios.push(vW / vR);
            }
          }
          if (validProbes >= 3 && ratios.length === validProbes) {
            const firstRatio = ratios[0];
            const isConstantMultiple =
              Math.abs(firstRatio) > 1e-5 &&
              ratios.every((r) => Math.abs(r - firstRatio) <= 1e-5 * Math.abs(firstRatio));
            if (isConstantMultiple) {
              return { verifiedDistinct: false, checkedByCAS: true };
            }
          }
        }

        return { verifiedDistinct: true, checkedByCAS: true };
      }
    }
  } catch {
    // Non-algebraic physics/logic expressions gracefully pass through
  }

  return { verifiedDistinct: true, checkedByCAS: false };
}

export async function evaluateFunctionForGraph(
  rawLatex: string,
  xMin = -10,
  xMax = 10,
  numSamples = 180
): Promise<{
  displayFormula: string;
  points: [number, number | null][];
  roots: number[];
}> {
  const firstStep = rawLatex.split('|')[0]?.trim() || rawLatex.trim();
  const sides = stripEquationSides(firstStep);

  let rhsFormula = firstStep;
  let displayFormula = firstStep;

  if (sides.length >= 2) {
    const lhs = sides[0];
    const rhs = sides[1];
    if (/^(?:y|f\s*\(\s*x\s*\)|g\s*\(\s*x\s*\))$/i.test(lhs)) {
      rhsFormula = rhs;
      displayFormula = `y = ${rhs}`;
    } else if (/^(?:y|f\s*\(\s*x\s*\)|g\s*\(\s*x\s*\))$/i.test(rhs)) {
      rhsFormula = lhs;
      displayFormula = `y = ${lhs}`;
    } else {
      rhsFormula = `(${lhs}) - (${rhs})`;
      displayFormula = `y = (${lhs}) - (${rhs})`;
    }
  } else if (sides.length === 1) {
    rhsFormula = sides[0];
    displayFormula = `y = ${sides[0]}`;
  }

  const ce = await getComputeEngine();
  const parsed = ce.parse(normalizeMathLatex(rhsFormula));

  const points: [number, number | null][] = [];
  const roots: number[] = [];
  const step = (xMax - xMin) / numSamples;

  let prevX: number | null = null;
  let prevY: number | null = null;

  for (let i = 0; i <= numSamples; i++) {
    const x = +(xMin + i * step).toFixed(4);
    const y = evaluateNumericAt(ce, parsed, { x, t: x, n: x });
    if (y !== null && Math.abs(y) < 1e6) {
      points.push([x, y]);
      if (Math.abs(y) < 1e-7) {
        if (roots.every((r) => Math.abs(r - x) > step * 1.5)) {
          roots.push(+x.toFixed(2));
        }
      } else if (prevY !== null && prevX !== null && prevY * y < 0 && Math.abs(y - prevY) < 50) {
        const rootX = prevX - (prevY * (x - prevX)) / (y - prevY);
        if (roots.every((r) => Math.abs(r - rootX) > step * 1.5)) {
          roots.push(+rootX.toFixed(2));
        }
      }
      prevX = x;
      prevY = y;
    } else {
      points.push([x, null]);
      prevX = null;
      prevY = null;
    }
  }

  return {
    displayFormula,
    points,
    roots: roots.slice(0, 6),
  };
}

/**
 * Apple Math Notes-style instant local CAS solver & simplifier ($0 offline).
 * Simplifies algebraic expressions, evaluates arithmetic, or solves equations for x.
 */
export async function solveOrSimplifyWithCAS(rawLatex: string): Promise<{
  inputLatex: string;
  resultLatex: string;
  label: string;
}> {
  const lines = rawLatex
    .split(/\n|\|/)
    .map((l) => l.trim())
    .filter(Boolean);
  const targetLine = lines[lines.length - 1] || rawLatex.trim();
  const cleaned = normalizeMathLatex(targetLine).replace(/=\s*\??$/, '');
  const sides = stripEquationSides(cleaned);

  try {
    const ce = await getComputeEngine();

    if (sides.length === 1) {
      const expr = ce.parse(sides[0]);
      if (expr.isValid) {
        const simplified = expr.simplify();
        const simpLatex = String(simplified.latex || sides[0]);
        if (!hasFreeVariables(ce, simplified)) {
          const numVal = evaluateNumericAt(ce, simplified, {});
          if (numVal !== null) {
            const rounded = Number.isInteger(numVal)
              ? String(numVal)
              : String(+numVal.toFixed(4));
            return {
              inputLatex: sides[0],
              resultLatex:
                simpLatex !== rounded && simpLatex !== sides[0]
                  ? `${simpLatex} = ${rounded}`
                  : rounded,
              label: 'Evaluated',
            };
          }
        }
        return {
          inputLatex: sides[0],
          resultLatex: simpLatex,
          label: 'Simplified',
        };
      }
    }

    if (sides.length >= 2) {
      const lhs = sides[sides.length - 2];
      const rhs = sides[sides.length - 1];
      const diffExpr = ce.parse(`(${lhs}) - (${rhs})`).simplify();
      const graphEval = await evaluateFunctionForGraph(`${lhs} = ${rhs}`, -50, 50, 400);

      if (graphEval.roots.length > 0) {
        const rootsStr = graphEval.roots
          .map((r) => (Math.abs(r - Math.round(r)) < 0.015 ? String(Math.round(r)) : String(r)))
          .join(',\\; x = ');
        return {
          inputLatex: `${lhs} = ${rhs}`,
          resultLatex: `x = ${rootsStr}`,
          label: 'Solved by CAS',
        };
      }

      if (diffExpr.isValid) {
        return {
          inputLatex: `${lhs} = ${rhs}`,
          resultLatex: `${diffExpr.latex} = 0`,
          label: 'Normalized Form',
        };
      }
    }
  } catch {
    // fallback below
  }

  return {
    inputLatex: targetLine,
    resultLatex: targetLine,
    label: 'Expression',
  };
}

/**
 * Deterministic step-by-step symbolic CAS auditor:
 * Given transcribed steps [S1, S2, ...], verifies whether each step follows algebraically
 * from the previous step using CortexJS Compute Engine, and computes the exact corrected
 * Ghost Ink step whenever a vision model (such as a 3B local Ollama model) misses an error
 * or echoes the wrong expression as the fix.
 */
export async function auditTranscribedStepsWithCAS(
  steps: { stepId: string; latex: string }[]
): Promise<{
  stepId: string;
  wrongExpression: string;
  ghostLatex: string;
  categorySlug: string;
  categoryTitle: string;
  socraticHint: string;
  shortExplanation: string;
} | null> {
  if (steps.length < 2) return null;

  try {
    const ce = await getComputeEngine();

    for (let i = 1; i < steps.length; i++) {
      const prev = steps[i - 1];
      const curr = steps[i];
      const check = await verifyMistakeWithCAS(curr.latex, prev.latex);
      if (!check.checkedByCAS || !check.verifiedDistinct) {
        continue;
      }

      // curr does NOT follow algebraically from prev! Compute the clean corrected step from prev:
      const prevSides = stripEquationSides(prev.latex);
      const currSides = stripEquationSides(curr.latex);
      let correctedLatex = prev.latex;

      if (prevSides.length >= 2) {
        const pL = prevSides[prevSides.length - 2];
        const pR = prevSides[prevSides.length - 1];
        const cL = currSides[0] ?? '';

        // If user wrote "x = ..." on the current step, solve prev for x
        if (/^[a-zA-Z]$/.test(cL.trim()) && currSides.length >= 2) {
          const solved = await solveOrSimplifyWithCAS(`${pL} = ${pR}`);
          if (solved.resultLatex && solved.resultLatex !== `${pL} = ${pR}`) {
            correctedLatex = solved.resultLatex;
          }
        } else {
          // Expand/simplify LHS and RHS of prev step
          const expL = ce.parse(pL).expand().simplify();
          const expR = ce.parse(pR).expand().simplify();
          const nextL = expL.isValid && expL.latex ? String(expL.latex) : pL;
          const nextR = expR.isValid && expR.latex ? String(expR.latex) : pR;
          if (`${nextL} = ${nextR}`.replace(/\s+/g, '') !== curr.latex.replace(/\s+/g, '')) {
            correctedLatex = `${nextL} = ${nextR}`;
          } else {
            const solved = await solveOrSimplifyWithCAS(`${pL} = ${pR}`);
            correctedLatex = solved.resultLatex;
          }
        }
      } else if (prevSides.length === 1) {
        const simp = ce.parse(prevSides[0]).expand().simplify();
        if (simp.isValid && simp.latex) {
          correctedLatex = String(simp.latex);
        }
      }

      const hasBrackets = /[()]/.test(prev.latex) && !/[()]/.test(curr.latex);
      return {
        stepId: curr.stepId,
        wrongExpression: curr.latex,
        ghostLatex: correctedLatex,
        categorySlug: hasBrackets ? 'distributive-property' : 'algebraic-step-error',
        categoryTitle: hasBrackets ? 'Distributive Multiplication' : 'Algebraic Step Error',
        socraticHint: hasBrackets
          ? 'When expanding the brackets from the step above, did every term inside get multiplied?'
          : `Does ${curr.stepId} preserve equality with ${prev.stepId} above?`,
        shortExplanation: `From ${prev.latex}, simplifying gives ${correctedLatex}.`,
      };
    }
  } catch {
    // ignore CAS parse errors
  }

  return null;
}

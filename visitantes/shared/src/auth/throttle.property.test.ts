import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { emptyThrottleState, isBlocked, registerAttempt } from './throttle';

// Modelo de referência do Req. 3.3, sem nada de throttle.ts: a cada consulta refaz a
// sequência inteira de tentativas registradas. Os valores vêm do requisito.
const MIN = 60 * 1000;
const WINDOW_MS = 15 * MIN;
const BLOCK_MS = 15 * MIN;
const MAX_FAILURES = 5;

type Attempt = { at: number; success: boolean };

/**
 * Instantes das falhas que causam bloqueio: cada falha que fecha 5 falhas seguidas (sem
 * sucesso entre elas) em que a 1ª está a menos de 15 min da 5ª.
 */
function modelTriggers(recorded: readonly Attempt[]): number[] {
  const triggers: number[] = [];
  recorded.forEach((attempt, j) => {
    if (attempt.success) return;
    // A falha j e as falhas logo antes dela, até o último sucesso (da mais nova para a mais antiga).
    const run: number[] = [];
    for (let i = j; i >= 0 && run.length < MAX_FAILURES; i--) {
      const previous = recorded[i]!;
      if (previous.success) break;
      run.push(previous.at);
    }
    if (run.length === MAX_FAILURES && attempt.at - run[MAX_FAILURES - 1]! < WINDOW_MS) triggers.push(attempt.at);
  });
  return triggers;
}

/** Bloqueado em `t` (nunca anterior à última tentativa) se `t` está a menos de 15 min de uma 5ª falha. */
function modelBlocked(recorded: readonly Attempt[], t: number): boolean {
  return modelTriggers(recorded).some((fifth) => t - fifth < BLOCK_MS);
}

// Gerador. O instante de cada tentativa é o anterior mais um intervalo, ou fica ancorado
// 15 min (±1 ms) depois de uma tentativa recente, para cair nos limites da janela e do
// bloqueio (os dois têm 15 min). Os instantes nunca diminuem.
type Timing = { kind: 'gap'; ms: number } | { kind: 'anchor'; back: number; delta: number };
type Step = { success: boolean; timing: Timing; probe: number };
type GeneratedAttempt = Attempt & { probe: number };

// Intervalos curtos na maioria, para que 5 falhas caibam em 15 min e o bloqueio aconteça com frequência.
const gapMsArb = fc.oneof(
  { arbitrary: fc.constantFrom(0, 1), weight: 1 },
  { arbitrary: fc.integer({ min: 0, max: 3 * MIN }), weight: 4 },
  { arbitrary: fc.integer({ min: 0, max: 20 * MIN }), weight: 1 },
);

const timingArb: fc.Arbitrary<Timing> = fc.oneof(
  { arbitrary: fc.record({ kind: fc.constant('gap' as const), ms: gapMsArb }), weight: 4 },
  {
    arbitrary: fc.record({
      kind: fc.constant('anchor' as const),
      back: fc.integer({ min: 1, max: 6 }),
      delta: fc.constantFrom(-1, 0, 1),
    }),
    weight: 1,
  },
);

const stepArb: fc.Arbitrary<Step> = fc.record({
  success: fc.nat({ max: 5 }).map((n) => n === 0), // 1 sucesso para 5 falhas
  timing: timingArb,
  probe: fc.integer({ min: 0, max: 2 * BLOCK_MS }), // consulta extra depois da tentativa
});

function buildAttempts(start: number, steps: readonly Step[]): GeneratedAttempt[] {
  const attempts: GeneratedAttempt[] = [];
  let previous = start;
  steps.forEach((step, i) => {
    let at = previous;
    if (step.timing.kind === 'gap') {
      at = previous + step.timing.ms;
    } else {
      const base = attempts[i - step.timing.back];
      if (base !== undefined) at = Math.max(previous, base.at + WINDOW_MS + step.timing.delta);
    }
    attempts.push({ at, success: step.success, probe: at + step.probe });
    previous = at;
  });
  return attempts;
}

const T0 = Date.UTC(2026, 11, 1, 12, 0, 0);
const attemptsArb = fc
  .tuple(fc.integer({ min: 0, max: 24 * 60 * MIN }), fc.array(stepArb, { maxLength: 40, size: 'medium' }))
  .map(([offset, steps]) => buildAttempts(T0 + offset, steps));

/** Instantes consultados depois da tentativa `a`: ela mesma, os limites de 15 min, a consulta extra e a próxima. */
function queryTimes(a: GeneratedAttempt, next: GeneratedAttempt | undefined): number[] {
  const times = [a.at, a.at + BLOCK_MS - 1, a.at + BLOCK_MS, a.probe];
  if (next !== undefined) times.push(next.at);
  return times;
}

describe('Property 6: Bloqueio por tentativas', () => {
  // Feature: visitantes-app, Property 6: Bloqueio por tentativas
  // **Validates: Requirements 3.3**
  it('isBlocked depois de registerAttempt sucessivos é igual ao modelo', async () => {
    await fc.assert(
      fc.property(attemptsArb, (attempts) => {
        let state = emptyThrottleState();
        const recorded: Attempt[] = [];
        attempts.forEach((a, i) => {
          state = registerAttempt(state, a.at, a.success);
          recorded.push({ at: a.at, success: a.success });
          for (const t of queryTimes(a, attempts[i + 1])) {
            expect(isBlocked(state, t), `tentativa ${i}, consulta em ${t}`).toBe(modelBlocked(recorded, t));
          }
        });
      }),
      { numRuns: 200 },
    );
  });

  // Feature: visitantes-app, Property 6: Bloqueio por tentativas
  // **Validates: Requirements 3.3**
  it('no uso da API (429 sem registrar a tentativa), respostas e isBlocked são iguais ao modelo', async () => {
    await fc.assert(
      fc.property(attemptsArb, (attempts) => {
        let state = emptyThrottleState();
        // No modelo, só as tentativas que não receberam 429 entram na sequência registrada.
        const modelRecorded: Attempt[] = [];
        attempts.forEach((a, i) => {
          const blocked = isBlocked(state, a.at);
          const modelSays429 = modelBlocked(modelRecorded, a.at);
          expect(blocked, `resposta 429 da tentativa ${i}`).toBe(modelSays429);

          if (!blocked) state = registerAttempt(state, a.at, a.success);
          if (!modelSays429) modelRecorded.push({ at: a.at, success: a.success });

          for (const t of queryTimes(a, attempts[i + 1])) {
            expect(isBlocked(state, t), `tentativa ${i}, consulta em ${t}`).toBe(modelBlocked(modelRecorded, t));
          }
        });
      }),
      { numRuns: 200 },
    );
  });
});

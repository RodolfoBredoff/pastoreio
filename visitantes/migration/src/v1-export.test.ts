// Formato do export da v1 (v1-export.ts): a fixture de exemplo passa, e arquivos com formato ou
// integridade quebrados são recusados com a indicação do campo.
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, expectTypeOf, it } from 'vitest';
import type { z } from 'zod';
import { parseV1Export, readV1Export, V1ExportError, v1ExportSchema, type V1Export } from './v1-export.ts';

const SAMPLE_PATH = new URL('./fixtures/export-v1.sample.json', import.meta.url);

async function sample(): Promise<V1Export> {
  return JSON.parse(await readFile(SAMPLE_PATH, 'utf8')) as V1Export;
}

/** Copia a fixture, aplica a alteração e devolve a mensagem de erro de parseV1Export. */
async function rejection(change: (data: V1Export) => void): Promise<string> {
  const data = await sample();
  change(data);
  try {
    parseV1Export(data);
  } catch (error) {
    expect(error).toBeInstanceOf(V1ExportError);
    return (error as Error).message;
  }
  throw new Error('parseV1Export aceitou um export inválido');
}

describe('esquema do export da v1', () => {
  it('as interfaces e o esquema zod descrevem o mesmo formato', () => {
    expectTypeOf<z.infer<typeof v1ExportSchema>>().toEqualTypeOf<V1Export>();
  });

  it('aceita a fixture de exemplo e mantém os valores', async () => {
    const data = parseV1Export(await sample());
    expect(data.counts.events).toBe(data.events.length);
    expect(data.users.map((u) => u.role)).toEqual(['coordinator', 'leader', 'secretary']);
    expect(data.visitors[0]?.notes).toBe('Gosta de louvor.\nPrefere contato à noite.');
    expect(data.visitors[0]?.createdAt).toBe('2026-03-02T00:10:00.000001Z');
  });

  it('recusa campo a mais (minimização de dados) e campo faltando', async () => {
    expect(await rejection((d) => Object.assign(d.users[0]!, { passwordHash: 'x' }))).toContain('passwordHash');
    expect(await rejection((d) => delete (d.visitors[0] as Partial<V1Export['visitors'][0]>).stageEnteredAt))
      .toContain('stageEnteredAt');
  });

  it('recusa data e hora fora do formato UTC com microssegundos', async () => {
    expect(await rejection((d) => (d.events[0]!.createdAt = '2026-02-10T20:00:00.000Z'))).toContain('createdAt');
    expect(await rejection((d) => (d.events[0]!.createdAt = '2026-02-10T20:00:00.000000-03:00'))).toContain('createdAt');
    expect(await rejection((d) => (d.visitors[0]!.firstVisitDate = '2026-02-30'))).toContain('firstVisitDate');
  });

  it('recusa export que não veio de transação somente leitura', async () => {
    expect(await rejection((d) => ((d.source as { transactionReadOnly: boolean }).transactionReadOnly = false)))
      .toContain('transactionReadOnly');
  });

  it('recusa contagens diferentes das listas (arquivo truncado)', async () => {
    expect(await rejection((d) => d.events.pop())).toMatch(/counts\.events|contagem/);
    expect(await rejection((d) => (d.counts.usersByRole.leader = 2))).toContain('usersByRole');
  });

  it('recusa referências quebradas e ids repetidos', async () => {
    expect(await rejection((d) => (d.stages[0]!.workflowId = 'b2b2b2b2-0000-4000-8000-0000000000ff'))).toContain(
      'não exportado',
    );
    expect(await rejection((d) => (d.visitors[0]!.stageId = 'c3c3c3c3-0000-4000-8000-000000000005'))).toContain(
      'etapa de outro workflow',
    );
    expect(await rejection((d) => (d.events[0]!.createdBy = 'a1a1a1a1-0000-4000-8000-0000000000ff'))).toContain(
      'não está em users',
    );
    expect(await rejection((d) => (d.events[1]!.id = d.events[0]!.id))).toContain('id repetido');
  });

  it('aceita evento apontando para etapa já excluída (a v1 não tem chave estrangeira ali)', async () => {
    const data = await sample();
    expect(data.stages.some((s) => s.id === data.events[5]!.toStageId)).toBe(false);
    expect(() => parseV1Export(data)).not.toThrow();
  });
});

describe('readV1Export', () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'v1-export-'));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('confere o SHA-256 impresso pelo export-v1.sh antes de interpretar', async () => {
    const raw = await readFile(SAMPLE_PATH);
    const sha256 = createHash('sha256').update(raw).digest('hex');
    const path = join(dir, 'export.json');
    await writeFile(path, raw);

    const loaded = await readV1Export(path, sha256.toUpperCase());
    expect(loaded).toMatchObject({ sha256, bytes: raw.length });
    expect(loaded.data.counts.visitors).toBe(3);
    await expect(readV1Export(path, '0'.repeat(64))).rejects.toThrow(/SHA-256/);
  });

  it('recusa arquivo que não é JSON', async () => {
    const path = join(dir, 'quebrado.json');
    await writeFile(path, '{"schemaVersion": 1, ');
    await expect(readV1Export(path)).rejects.toThrow(/não é JSON válido/);
  });
});

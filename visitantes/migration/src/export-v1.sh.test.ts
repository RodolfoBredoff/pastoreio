// export-v1.sh com `docker` e `aws` falsos no PATH: nenhum teste fala com Postgres, AWS ou a EC2.
// O `docker` falso guarda o SQL recebido e devolve a fixture como se fosse a saída do psql; o `aws`
// falso confere o --checksum-sha256 como o S3 faria e grava o corpo num "S3" local.
// Confere argumentos, pré-requisitos, permissões do arquivo temporário, limpeza em sucesso e em
// erro, e a única linha impressa no stdout.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const SCRIPT = fileURLToPath(new URL('./export-v1.sh', import.meta.url));
const SQL = fileURLToPath(new URL('./export-v1.sql', import.meta.url));
const SAMPLE = fileURLToPath(new URL('./fixtures/export-v1.sample.json', import.meta.url));
const CONTAINER = 'pequenos-grupos-postgres';
const BUCKET = 'pastoreio-visitantes-migracao';

const FAKE_DOCKER = `#!/usr/bin/env bash
set -euo pipefail
{ printf 'docker'; printf ' [%s]' "$@"; echo; } >> "$FAKE_DIR/calls.log"
case "$1" in
  ps) [ -z "\${FAKE_CONTAINERS:-}" ] || printf '%s\\n' $FAKE_CONTAINERS ;;
  exec)
    cat > "$FAKE_DIR/stdin.sql"
    if [ -n "\${FAKE_PSQL_FAIL:-}" ]; then echo 'psql:<stdin>:40: ERROR:  relation "x" does not exist' >&2; exit 3; fi
    cat "$FAKE_PSQL_OUTPUT" ;;
  *) exit 1 ;;
esac
`;

const FAKE_AWS = `#!/usr/bin/env bash
set -euo pipefail
{ printf 'aws'; printf ' [%s]' "$@"; echo; } >> "$FAKE_DIR/calls.log"
if [ "$1 $2" = "sts get-caller-identity" ]; then echo 123456789012; exit 0; fi
if [ "$1 $2" = "s3api put-object" ]; then
  [ -z "\${FAKE_S3_FAIL:-}" ] || { echo 'An error occurred (AccessDenied) when calling the PutObject operation' >&2; exit 254; }
  shift 2
  body=''; key=''; bucket=''; sse=''; sum=''
  while [ $# -gt 0 ]; do
    case "$1" in
      --body) body=$2; shift 2 ;;
      --key) key=$2; shift 2 ;;
      --bucket) bucket=$2; shift 2 ;;
      --server-side-encryption) sse=$2; shift 2 ;;
      --checksum-sha256) sum=$2; shift 2 ;;
      *) shift ;;
    esac
  done
  python3 -c 'import os,sys; p=sys.argv[1]; print(oct(os.stat(p).st_mode & 0o777), oct(os.stat(os.path.dirname(p)).st_mode & 0o777))' "$body" > "$FAKE_DIR/body-mode"
  actual=$(python3 -c 'import base64,hashlib,sys; print(base64.b64encode(hashlib.sha256(open(sys.argv[1],"rb").read()).digest()).decode())' "$body")
  [ "$actual" = "$sum" ] || { echo 'An error occurred (BadDigest)' >&2; exit 254; }
  mkdir -p "$FAKE_DIR/s3/$bucket/$(dirname "$key")"
  cp "$body" "$FAKE_DIR/s3/$bucket/$key"
  echo "$sse"
  exit 0
fi
exit 1
`;

type Run = { code: number; stdout: string; stderr: string };

let root: string;
let binDir: string;
let fakeDir: string;
let tmp: string;

function run(args: string[], env: Record<string, string> = {}): Promise<Run> {
  return new Promise((resolve) => {
    execFile(
      'bash',
      [SCRIPT, ...args],
      {
        env: {
          PATH: `${binDir}${delimiter}${process.env.PATH ?? ''}`,
          HOME: root,
          TMPDIR: tmp,
          FAKE_DIR: fakeDir,
          FAKE_CONTAINERS: `outro-container ${CONTAINER}`,
          FAKE_PSQL_OUTPUT: join(root, 'psql-output.json'),
          ...env,
        },
      },
      (error, stdout, stderr) => resolve({ code: error ? Number(error.code ?? 1) : 0, stdout, stderr }),
    );
  });
}

async function calls(): Promise<string> {
  return readFile(join(fakeDir, 'calls.log'), 'utf8').catch(() => '');
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'export-v1-sh-'));
  binDir = join(root, 'bin');
  await mkdir(binDir);
  await writeFile(join(binDir, 'docker'), FAKE_DOCKER);
  await writeFile(join(binDir, 'aws'), FAKE_AWS);
  await chmod(join(binDir, 'docker'), 0o755);
  await chmod(join(binDir, 'aws'), 0o755);
  // A saída do psql é uma linha só (-At), como a do export-v1.sql
  const sample = JSON.parse(await readFile(SAMPLE, 'utf8')) as unknown;
  await writeFile(join(root, 'psql-output.json'), `${JSON.stringify(sample)}\n`);
  await writeFile(
    join(root, 'psql-not-read-only.json'),
    `${JSON.stringify({ ...(sample as object), source: { ...(sample as { source: object }).source, transactionReadOnly: false } })}\n`,
  );
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

beforeEach(async () => {
  fakeDir = await mkdtemp(join(root, 'fake-'));
  tmp = await mkdtemp(join(root, 'tmp-'));
});

describe('export-v1.sh', () => {
  it('lê pelo psql do container, envia com SSE e checksum, apaga o arquivo e imprime só o resumo', async () => {
    const r = await run(['--bucket', BUCKET]);
    expect(r.stderr).not.toContain('ERRO');
    expect(r.code).toBe(0);

    const lines = r.stdout.trim().split('\n');
    expect(lines).toHaveLength(1);
    const summary = JSON.parse(lines[0]!) as { ok: boolean; uri: string; bytes: number; sha256: string; sse: string };
    const sent = await readFile(join(root, 'psql-output.json'));
    expect(summary).toEqual({
      ok: true,
      uri: expect.stringMatching(new RegExp(`^s3://${BUCKET}/migracao/visitantes-v1-\\d{8}T\\d{6}Z\\.json$`)),
      bytes: sent.length,
      sha256: createHash('sha256').update(sent).digest('hex'),
      sse: 'AES256',
    });

    // O "S3" recebeu exatamente a saída do psql
    const key = summary.uri.replace(`s3://${BUCKET}/`, '');
    expect(await readFile(join(fakeDir, 's3', BUCKET, key))).toEqual(sent);
    // O psql recebeu o export-v1.sql inteiro e rodou dentro do container certo, sem psqlrc
    expect(await readFile(join(fakeDir, 'stdin.sql'), 'utf8')).toBe(await readFile(SQL, 'utf8'));
    const log = await calls();
    expect(log).toContain(
      `docker [exec] [-i] [${CONTAINER}] [sh] [-c] [exec psql -X -q -At -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"]`,
    );
    expect(log).toMatch(/aws \[s3api\] \[put-object\].*\[--server-side-encryption\] \[AES256\]/);
    expect(log).toMatch(/\[--expected-bucket-owner\] \[123456789012\]/);
    expect(log).toMatch(/\[--content-type\] \[application\/json\]/);
    // Arquivo temporário só do dono (umask 077) e nada sobrando em TMPDIR
    expect((await readFile(join(fakeDir, 'body-mode'), 'utf8')).trim()).toBe('0o600 0o700');
    expect(await readdir(tmp)).toEqual([]);
    // Nenhum dado pessoal no que o SSM vai mostrar
    expect(r.stdout + r.stderr).not.toMatch(/Visitante|example\.org/);
  });

  it('aceita prefixo, região e SSE-KMS', async () => {
    const r = await run(['--bucket', BUCKET, '--prefix', 'outro/prefixo/', '--region', 'sa-east-1', '--sse', 'aws:kms']);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ uri: expect.stringContaining(`s3://${BUCKET}/outro/prefixo/visitantes-v1-`), sse: 'aws:kms' });
    expect(await calls()).toMatch(/put-object\].*\[--region\] \[sa-east-1\]/);
  });

  it('sem bucket ou com argumento inválido, para antes de ler o banco', async () => {
    for (const args of [[], ['--bucket', 'Bucket_Invalido'], ['--bucket', BUCKET, '--prefix', '../x'], ['--bucket', BUCKET, '--sse', 'none'], ['--bucket']]) {
      const r = await run(args);
      expect(r.code, args.join(' ')).toBe(2);
      expect(r.stderr).toContain('ERRO');
    }
    expect(await calls()).toBe('');
  });

  it('o bucket pode vir de EXPORT_BUCKET', async () => {
    const r = await run([], { EXPORT_BUCKET: BUCKET });
    expect(r.code).toBe(0);
  });

  it('container parado: erro claro, nada enviado', async () => {
    const r = await run(['--bucket', BUCKET], { FAKE_CONTAINERS: 'outro-container' });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain(`container ${CONTAINER} não está rodando`);
    expect(await calls()).not.toContain('put-object');
  });

  it('falha no psql: nada enviado e o arquivo temporário é apagado', async () => {
    const r = await run(['--bucket', BUCKET], { FAKE_PSQL_FAIL: '1' });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('a consulta do export falhou');
    expect(await calls()).not.toContain('put-object');
    expect(await readdir(tmp)).toEqual([]);
  });

  it('export que não veio de transação somente leitura não é enviado', async () => {
    const r = await run(['--bucket', BUCKET], { FAKE_PSQL_OUTPUT: join(root, 'psql-not-read-only.json') });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('READ ONLY');
    expect(await calls()).not.toContain('put-object');
    expect(await readdir(tmp)).toEqual([]);
  });

  it('falha no envio ao S3: sai com erro e o arquivo temporário é apagado', async () => {
    const r = await run(['--bucket', BUCKET], { FAKE_S3_FAIL: '1' });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('falha no envio ao S3');
    expect(r.stdout).toBe('');
    expect(await readdir(tmp)).toEqual([]);
  });
});

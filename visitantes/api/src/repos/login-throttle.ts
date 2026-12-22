// SQL da tabela `login_throttle` (Req. 3.3; design, "Autenticação", item "Bloqueio").
//
// Uma linha por `email_key` com o `ThrottleState` do `shared/auth/throttle.ts`: `failures` (jsonb,
// lista de instantes em epoch ms) e `blocked_until`. A regra é toda do `shared`; aqui só há leitura e
// gravação, dentro da transação do login (`withTx`).
//
// - A leitura usa `FOR UPDATE`. No DSQL isso faz a linha entrar na checagem de conflito do COMMIT
//   como se a transação a tivesse gravado: dois logins simultâneos do mesmo e-mail não contam a mesma
//   falha duas vezes nem apagam a falha um do outro; o segundo recebe 40001 e o `withTx` repete.
// - Estado vazio (nenhuma falha e nenhum bloqueio, como depois de um login com sucesso) apaga a
//   linha, para a tabela não acumular e-mails que já entraram.
// - `failures` é conferido antes de gravar e ao ler (o design pede validação do jsonb pelo código):
//   só números finitos entram ou saem. Um valor gravado que não seja lista vira lista vazia.
// - A chave é o `emailKey` do e-mail digitado. Ela pode passar dos 254 caracteres da coluna (ver
//   shared/email.ts); nesse caso a linha usa os primeiros 254. Nenhum usuário tem uma chave maior
//   (`users.email_key` é varchar(254)), e assim o bloqueio vale igual para esses e-mails, sem erro
//   de tamanho no banco.
// - O Postgres não guarda U+0000 (22021), e o login aceita qualquer texto como e-mail. Na chave da
//   linha, cada U+0000 vira U+FFFD, como o driver já faz com UTF-16 inválido. Assim um e-mail com NUL
//   conta falhas e é bloqueado como qualquer e-mail desconhecido. "a\0b@x" divide a linha com
//   "a\uFFFDb@x"; nenhum usuário tem nenhuma das duas chaves (o cadastro confere o formato, que é
//   ASCII, e recusa o NUL). Se algum dia tiver, as tentativas com NUL contam para essa conta, o mesmo
//   que tentar com o e-mail dela.
import { emptyThrottleState, type ThrottleState } from '@visitantes/shared/auth/throttle';
import { LIMITS } from '@visitantes/shared/validation';
import type { SqlClient } from '../db/client.ts';
import { toEpochMs } from './convert.ts';

/** Tamanho de `login_throttle.email_key` (varchar(254)), em caracteres. */
export const THROTTLE_KEY_MAX = LIMITS.email;

/**
 * Chave da linha: o `emailKey` com U+0000 trocado por U+FFFD, cortado em 254 caracteres (pontos de
 * código, como o Postgres conta).
 */
export function throttleKey(emailKey: string): string {
  const storable = emailKey.replaceAll('\u0000', '\ufffd');
  const chars = Array.from(storable);
  return chars.length <= THROTTLE_KEY_MAX ? storable : chars.slice(0, THROTTLE_KEY_MAX).join('');
}

const SELECT_FOR_UPDATE = 'SELECT failures, blocked_until FROM login_throttle WHERE email_key = $1 FOR UPDATE';

const UPSERT = `INSERT INTO login_throttle (email_key, failures, blocked_until) VALUES ($1, $2::jsonb, $3)
  ON CONFLICT (email_key) DO UPDATE SET failures = EXCLUDED.failures, blocked_until = EXCLUDED.blocked_until`;

const DELETE = 'DELETE FROM login_throttle WHERE email_key = $1';

/** Estado gravado para o e-mail, ou o estado vazio se não há linha. */
export async function loadThrottle(sql: SqlClient, emailKey: string): Promise<ThrottleState> {
  const { rows } = await sql.query<{ failures: unknown; blocked_until: unknown }>(SELECT_FOR_UPDATE, [
    throttleKey(emailKey),
  ]);
  const row = rows[0];
  if (row === undefined) return emptyThrottleState();
  return {
    failures: finiteNumbers(row.failures),
    blockedUntil: row.blocked_until == null ? null : toEpochMs(row.blocked_until),
  };
}

/** Grava o estado do e-mail. Estado vazio apaga a linha. */
export async function saveThrottle(sql: SqlClient, emailKey: string, state: ThrottleState): Promise<void> {
  const key = throttleKey(emailKey);
  const failures = finiteNumbers(state.failures);
  const blockedUntil = state.blockedUntil !== null && Number.isFinite(state.blockedUntil) ? state.blockedUntil : null;
  if (failures.length === 0 && blockedUntil === null) {
    await sql.query(DELETE, [key]);
    return;
  }
  // O pg mandaria uma lista JS como literal de array do Postgres, que não é JSON: vai como texto.
  await sql.query(UPSERT, [key, JSON.stringify(failures), blockedUntil === null ? null : new Date(blockedUntil)]);
}

function finiteNumbers(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
}

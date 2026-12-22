// Conexão com o papel admin do Aurora DSQL, para migrations, validação e ferramentas do Operador
// (create-org, Ferramenta_Migração). A Lambda não usa este arquivo: ela entra como app_user (db/client.ts).
import pg from 'pg';
import { connectionConfig, iamTokenSigner, type DsqlTarget } from './dsql.ts';

export { dsqlTargetFromEnv, type DsqlTarget } from './dsql.ts';

/**
 * Abre uma conexão como `admin` com token IAM (`dsql:DbConnectAdmin`) e TLS verificado.
 * O token só é conferido no login; a conexão vale por até 1 hora.
 */
export async function connectAdmin(target: DsqlTarget, applicationName = 'visitantes-admin'): Promise<pg.Client> {
  const client = new pg.Client(connectionConfig(target, 'admin', iamTokenSigner(target, 'admin'), applicationName));
  // Sem este listener, uma queda de rede numa conexão ociosa derruba o processo (evento 'error' sem
  // tratamento) antes de qualquer finally. Com ele, a próxima query dessa conexão é que falha.
  client.on('error', (error) => {
    console.error(`${applicationName}: conexão perdida (${error.message})`);
  });
  await client.connect();
  return client;
}

/**
 * Lambda "sob demanda" (entrada). Liga os clientes reais da AWS ao núcleo (ondemand-core.ts).
 *
 * Duas formas de invocação:
 *  - Function URL (via CloudFront, rota /__pg/*): página "acordando", ligar a EC2, estado.
 *  - EventBridge (mudança de estado da EC2): mantém o registro DNS do origin coerente.
 *
 * Variáveis de ambiente: INSTANCE_ID, HOSTED_ZONE_ID, RECORD_NAME, RECORD_TTL (opcional, padrão 30).
 */
import { DescribeInstancesCommand, EC2Client, StartInstancesCommand } from '@aws-sdk/client-ec2';
import {
  ChangeResourceRecordSetsCommand,
  ListResourceRecordSetsCommand,
  Route53Client,
} from '@aws-sdk/client-route-53';
import {
  handleEc2Event,
  handleHttp,
  isEc2StateEvent,
  type Config,
  type Deps,
  type HttpResponse,
} from './ondemand-core';

interface FunctionUrlEvent {
  rawPath?: string;
  requestContext?: { http?: { method?: string; path?: string } };
  headers?: Record<string, string | undefined>;
}

function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Variável de ambiente ${name} não definida`);
  return v;
}

const ec2 = new EC2Client({});
const route53 = new Route53Client({});

function fqdn(name: string): string {
  return name.endsWith('.') ? name : `${name}.`;
}

function buildDeps(): { deps: Deps; cfg: Config; instanceId: string } {
  const instanceId = requireEnv('INSTANCE_ID');
  const zoneId = requireEnv('HOSTED_ZONE_ID');
  const cfg: Config = {
    recordName: requireEnv('RECORD_NAME'),
    recordTtl: Number(process.env.RECORD_TTL ?? '30') || 30,
  };

  const deps: Deps = {
    async describeInstance() {
      const out = await ec2.send(new DescribeInstancesCommand({ InstanceIds: [instanceId] }));
      const inst = out.Reservations?.[0]?.Instances?.[0];
      return { state: inst?.State?.Name ?? 'unknown', publicIp: inst?.PublicIpAddress ?? null };
    },
    async startInstance() {
      await ec2.send(new StartInstancesCommand({ InstanceIds: [instanceId] }));
    },
    async getRecord(name) {
      const out = await route53.send(
        new ListResourceRecordSetsCommand({
          HostedZoneId: zoneId,
          StartRecordName: fqdn(name),
          StartRecordType: 'A',
          MaxItems: 1,
        })
      );
      const rs = out.ResourceRecordSets?.[0];
      if (!rs || rs.Name !== fqdn(name) || rs.Type !== 'A') return null;
      const value = rs.ResourceRecords?.[0]?.Value;
      return value ? { value, ttl: rs.TTL ?? cfg.recordTtl } : null;
    },
    async upsertRecord(name, ip, ttl) {
      await route53.send(
        new ChangeResourceRecordSetsCommand({
          HostedZoneId: zoneId,
          ChangeBatch: {
            Comment: 'pastoreio sob demanda: origin da EC2 (IP real ou sumidouro quando parada)',
            Changes: [
              {
                Action: 'UPSERT',
                ResourceRecordSet: { Name: fqdn(name), Type: 'A', TTL: ttl, ResourceRecords: [{ Value: ip }] },
              },
            ],
          },
        })
      );
    },
    log(entry) {
      console.log(JSON.stringify(entry));
    },
  };
  return { deps, cfg, instanceId };
}

export async function handler(event: FunctionUrlEvent | unknown): Promise<HttpResponse | { handled: boolean; action: string }> {
  const { deps, cfg, instanceId } = buildDeps();

  if (isEc2StateEvent(event)) {
    return handleEc2Event(deps, cfg, instanceId, event);
  }

  const e = event as FunctionUrlEvent;
  const method = e.requestContext?.http?.method ?? 'GET';
  const path = e.rawPath ?? e.requestContext?.http?.path ?? '/';
  return handleHttp(deps, cfg, { method, path, headers: e.headers ?? {} });
}

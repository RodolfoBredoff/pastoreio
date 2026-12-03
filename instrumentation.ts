/**
 * Executado uma vez quando o servidor Next.js sobe (somente no runtime Node).
 * Instala o rastreador de atividade usado pelo desligamento por ociosidade da EC2.
 * Ver lib/activity-tracker.ts e docs/SOB_DEMANDA.md.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { installActivityTracker } = await import('./lib/activity-tracker');
    installActivityTracker();
  }
}

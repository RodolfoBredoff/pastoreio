// Erro ao renderizar ou ao baixar uma página carregada sob demanda (por exemplo, um arquivo antigo que
// saiu do S3 depois de um deploy). Mostra uma mensagem e o botão de recarregar, em vez de tela branca.
import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Button } from './ui/button';

type Props = { children: ReactNode };
type State = { failed: boolean };

export class ErrorBoundary extends Component<Props, State> {
  override state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error('Erro na página', error, info.componentStack);
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <div role="alert" className="mx-auto mt-10 max-w-md rounded-lg border p-6 text-center">
        <p className="font-medium">Não foi possível carregar esta página.</p>
        <p className="mt-1 text-sm text-muted-foreground">Recarregue para tentar de novo.</p>
        <Button className="mt-4" onClick={() => window.location.reload()}>
          Recarregar
        </Button>
      </div>
    );
  }
}

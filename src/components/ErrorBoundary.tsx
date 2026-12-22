import React from 'react';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'Ocorreu um erro inesperado.',
    };
  }

  render() {
    if (this.state.hasError) {
      let friendlyMessage = 'Algo deu errado ao carregar os dados. Tente recarregar a página.';
      try {
        const parsed = JSON.parse(this.state.message) as { error?: string };
        if (parsed?.error) {
          friendlyMessage = `Erro de permissão ou conexão: ${parsed.error}`;
        }
      } catch {
        // Keep friendly fallback
      }

      return (
        <div className="min-h-[320px] flex flex-col items-center justify-center p-8 text-center bg-white border border-neutral-200 rounded-xl max-w-lg mx-auto my-12">
          <h2 className="font-display text-xl font-bold text-neutral-900 mb-2">
            Não foi possível concluir a operação
          </h2>
          <p className="text-sm text-neutral-600 mb-6">{friendlyMessage}</p>
          <button
            type="button"
            onClick={() => this.setState({ hasError: false, message: '' })}
            className="px-5 py-2.5 bg-red-600 text-white text-sm font-semibold rounded-lg hover:bg-red-700 transition-colors cursor-pointer"
          >
            Tentar novamente
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}

/**
 * ErrorBoundary LOCAL para gráficos do Dashboard NA/NO.
 * Se um único gráfico falhar (ex.: recharts + dados malformados), a página continua no ar
 * e o card afetado mostra um estado de erro amigável, sem derrubar o Dashboard inteiro.
 */
import { Component, type ErrorInfo, type ReactNode } from 'react'
import { AlertTriangle } from 'lucide-react'
import { Button } from '@/components/ui/button'

interface Props {
  /** Nome do bloco para a mensagem de erro e o log (ex.: "Perfil de Profundidade"). */
  label: string
  children: ReactNode
}

interface State {
  hasError: boolean
  message: string
}

export class ChartErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, message: '' }

  static getDerivedStateFromError(error: unknown): State {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : 'Falha inesperada ao renderizar o gráfico.',
    }
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error(`[ChartErrorBoundary:${this.props.label}]`, error, info.componentStack)
  }

  handleRetry = () => {
    this.setState({ hasError: false, message: '' })
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          className="flex h-64 flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-amber-300 bg-amber-50/50 px-4 text-center dark:border-amber-800 dark:bg-amber-950/20"
        >
          <AlertTriangle className="h-5 w-5 text-amber-600" />
          <p className="text-xs font-semibold text-amber-800 dark:text-amber-300">
            Não foi possível renderizar o gráfico de {this.props.label}.
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            O restante do dashboard segue disponível.
          </p>
          <Button
            size="sm"
            variant="outline"
            className="mt-1 h-8 text-xs"
            onClick={this.handleRetry}
          >
            Tentar novamente
          </Button>
        </div>
      )
    }
    return this.props.children
  }
}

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
      message: error?.message || 'Unexpected application error.',
    };
  }

  override componentDidCatch(error: Error): void {
    console.error('Uncaught application error:', error);
  }

  override render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#020203] text-white flex items-center justify-center p-6">
          <div className="max-w-md w-full rounded-2xl border border-[#18181f] bg-[#060609] p-6 space-y-4">
            <h1 className="text-[18px] font-semibold text-white">Something went wrong</h1>
            <p className="text-[13.5px] text-[#9ea3b0] break-words">{this.state.message}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 rounded-lg bg-[#2F6BFF] hover:bg-[#5A4CF5] text-[13px] font-medium text-white cursor-pointer"
            >
              Reload Sunio
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

import type { ReactNode } from 'react';

interface AuthFeedbackProps {
  id?: string;
  error?: boolean;
  children: ReactNode;
}

export function AuthFeedback({ id, error = false, children }: AuthFeedbackProps) {
  return (
    <div id={id} className={'form-feedback' + (error ? ' form-feedback--error' : '')}
      role={error ? 'alert' : 'status'} aria-atomic="true">
      {children}
    </div>
  );
}

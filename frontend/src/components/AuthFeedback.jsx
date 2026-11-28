export function AuthFeedback({ id, error = false, children }) {
    return (<div id={id} className={'form-feedback' + (error ? ' form-feedback--error' : '')} role={error ? 'alert' : 'status'} aria-atomic="true">
      {children}
    </div>);
}

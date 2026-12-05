import { forwardRef, type InputHTMLAttributes, type ReactNode } from 'react';

export interface InputFieldProps extends InputHTMLAttributes<HTMLInputElement> {
  id: string;
  label: string;
  icon: ReactNode;
  error?: string;
  action?: ReactNode;
}
export const InputField = forwardRef<HTMLInputElement, InputFieldProps>(
  function InputField({ id, label, icon, error, action, ...props }, ref) {
    const errorId = id + '-error';
    const descriptionIds = [props['aria-describedby'], error ? errorId : undefined].filter(Boolean).join(' ');
    return (
      <div className="field">
        <div className="field-heading">
          <label htmlFor={id}>{label}</label>
          {props.required && <span className="field-required" aria-hidden="true">*</span>}
        </div>
        <div className={'input-shell' + (error ? ' input-shell--invalid' : '')}>
          <span className="field-icon" aria-hidden="true">{icon}</span>
          <input {...props} id={id} ref={ref} aria-invalid={Boolean(error)}
            aria-describedby={descriptionIds || undefined} />
          {action}
        </div>
        <p className="field-error" id={errorId} aria-live="polite" aria-atomic="true">{error}</p>
      </div>
    );
  },
);

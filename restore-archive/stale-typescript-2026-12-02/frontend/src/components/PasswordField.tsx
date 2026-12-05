import { forwardRef, useState } from 'react';
import { Eye, EyeOff, LockKeyhole } from 'lucide-react';
import { InputField, type InputFieldProps } from './InputField';

type PasswordFieldProps = Omit<InputFieldProps, 'icon' | 'action' | 'type'>;
export const PasswordField = forwardRef<HTMLInputElement, PasswordFieldProps>(
  function PasswordField(props, ref) {
    const [visible, setVisible] = useState(false);
    const visibilityLabel = props.label.toLowerCase();
    return <InputField {...props} ref={ref} icon={<LockKeyhole size={18} />}
      type={visible ? 'text' : 'password'} spellCheck={false} autoCapitalize="none" autoCorrect="off"
      action={
        <button className="password-toggle" type="button" disabled={props.disabled}
          aria-label={(visible ? 'Hide ' : 'Show ') + visibilityLabel}
          aria-controls={props.id}
          onClick={() => setVisible((value) => !value)}>
          {visible ? <EyeOff size={18} /> : <Eye size={18} />}
        </button>
      } />;
  },
);

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowRight, LockKeyhole } from 'lucide-react';
import { AuthFeedback } from '../../components/AuthFeedback';
import { PasswordField } from '../../components/PasswordField';
import { useAuthFormFocus } from '../../components/useAuthFormFocus';
import { useAuth } from './AuthContext';
import { AuthPageLayout } from './LoginPage';
import '../../styles/auth-flow.css';

const MIN_PASSWORD_LENGTH = 15;
const MAX_PASSWORD_LENGTH = 256;
const passwordLengthMessage = `Use ${MIN_PASSWORD_LENGTH} to ${MAX_PASSWORD_LENGTH} characters.`;

function validateNewPassword(password: string): string | undefined {
  if (!password.trim()) return 'Enter a new password.';
  const length = Array.from(password.normalize('NFC')).length;
  if (length < MIN_PASSWORD_LENGTH || length > MAX_PASSWORD_LENGTH) {
    return passwordLengthMessage;
  }
}

export function ChangePasswordPage() {
  const { changePassword, logout } = useAuth();
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [errors, setErrors] = useState<{ password?: string; confirmation?: string }>({});
  const [feedback, setFeedback] = useState('');
  const [operation, setOperation] = useState<'change' | 'logout' | null>(null);
  const pending = useRef(false);
  const passwordRef = useRef<HTMLInputElement>(null);
  const confirmationRef = useRef<HTMLInputElement>(null);
  const busy = operation !== null;
  const titleRef = useRef<HTMLHeadingElement>(null);
  const pendingFocus = useAuthFormFocus();

  useEffect(() => { titleRef.current?.focus(); }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;

    const passwordError = validateNewPassword(password);
    const confirmationError = !confirmation ? 'Confirm your new password.'
      : confirmation !== password ? 'Passwords do not match.' : undefined;
    setErrors({ password: passwordError, confirmation: confirmationError });
    setFeedback('');
    if (passwordError || confirmationError) {
      pendingFocus.current = (passwordError ? passwordRef : confirmationRef).current;
      return;
    }

    pending.current = true;
    setOperation('change');
    try {
      await changePassword({ newPassword: password });
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : 'Unable to change your password. Please try again.');
    } finally {
      pending.current = false;
      setOperation(null);
    }
  }

  async function signOut() {
    if (pending.current) return;
    pending.current = true;
    setOperation('logout');
    setFeedback('');
    try {
      await logout();
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : 'Unable to sign out. Please try again.');
    } finally {
      pending.current = false;
      setOperation(null);
    }
  }

  return (
    <AuthPageLayout>
      <section className="login-card password-change-card" aria-labelledby="change-password-title"
        aria-describedby="change-password-description">
        <span className="login-emblem" aria-hidden="true"><LockKeyhole size={27} strokeWidth={1.6} /></span>
        <h1 id="change-password-title" ref={titleRef} tabIndex={-1}
          aria-describedby="change-password-description">Change your password</h1>
        <p id="change-password-description" className="password-change-description">
          Set a new password before opening your dashboard. <span id="new-password-hint">{passwordLengthMessage}</span>
        </p>
        <form onSubmit={submit} noValidate aria-busy={busy}>
          <PasswordField id="new-password" ref={passwordRef} label="New password"
            autoComplete="new-password" aria-describedby="new-password-hint" required disabled={busy} value={password} error={errors.password}
            onChange={(event) => { setPassword(event.target.value); setErrors({}); setFeedback(''); }} />
          <PasswordField id="confirm-password" ref={confirmationRef} label="Password confirmation"
            autoComplete="new-password" required disabled={busy} value={confirmation} error={errors.confirmation}
            onChange={(event) => {
              setConfirmation(event.target.value);
              setErrors((value) => ({ ...value, confirmation: undefined }));
              setFeedback('');
            }} />
          <button className="primary-button" type="submit" disabled={busy}>
            {operation === 'change' && <span className="spinner" aria-hidden="true" />}
            <span>Change password</span><ArrowRight size={19} aria-hidden="true" />
          </button>
        </form>
        <AuthFeedback error={Boolean(feedback)}>
          {operation === 'change' && 'Changing password…'}
          {operation === 'logout' && 'Signing out…'}
          {feedback}
        </AuthFeedback>
        <button className="text-button password-change-sign-out" type="button" disabled={busy} onClick={signOut}>
          Sign out
        </button>
      </section>
    </AuthPageLayout>
  );
}

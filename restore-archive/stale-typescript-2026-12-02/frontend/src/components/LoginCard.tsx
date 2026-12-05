import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useLocation } from 'react-router-dom';
import { ArrowRight, Info, LockKeyhole, Mail, ShieldCheck } from 'lucide-react';
import { InputField } from './InputField';
import { PasswordField } from './PasswordField';
import { AuthFeedback } from './AuthFeedback';
import { useAuthFormFocus } from './useAuthFormFocus';
import { ForgotPasswordDialog } from '../modules/auth/ForgotPasswordDialog';
import { validateEmail, validatePassword } from '../modules/auth/validation';
import { useAuth } from '../modules/auth/AuthContext';
import { authMode } from '../services/auth.service';

export function LoginCard() {
  const { login } = useAuth();
  const { state } = useLocation();
  const preview = authMode === 'mock';
  const notice = state?.passwordChanged === true ? 'Password changed. Sign in with your new password.'
    : state?.sessionExpired === true ? 'Your session expired. Sign in again.' : '';
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<{ email?: string; password?: string }>({});
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState(notice);
  const [failed, setFailed] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const submissionPending = useRef(false);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const pendingFocus = useAuthFormFocus();

  useEffect(() => {
    if (notice) titleRef.current?.focus();
  }, [notice]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submissionPending.current) return;
    const nextErrors = { email: validateEmail(email), password: validatePassword(password) };
    setErrors(nextErrors);
    setFeedback('');
    setFailed(false);
    if (nextErrors.email || nextErrors.password) {
      pendingFocus.current = (nextErrors.email ? emailRef : passwordRef).current;
      return;
    }
    submissionPending.current = true;
    setBusy(true);
    try {
      const response = await login({ email: email.trim(), password });
      if ('kind' in response) setFeedback(response.message);
    } catch (error) {
      pendingFocus.current = passwordRef.current;
      setFailed(true);
      setFeedback(error instanceof Error ? error.message : 'Unable to sign in. Please try again.');
    } finally {
      setPassword('');
      setBusy(false);
      submissionPending.current = false;
    }
  }

  return (
    <>
      <section className="login-card" aria-labelledby="login-title">
        <span className="login-emblem" aria-hidden="true"><LockKeyhole size={27} strokeWidth={1.6} /></span>
        <h1 id="login-title" ref={titleRef} tabIndex={notice ? -1 : undefined}
          aria-describedby={notice && feedback === notice ? 'login-feedback' : undefined}>Welcome back</h1>
        <form onSubmit={submit} noValidate aria-busy={busy}>
          <InputField id="official-email" ref={emailRef} label="Official Email" icon={<Mail size={18} />}
            type="email" inputMode="email" autoComplete="username" autoCapitalize="none"
            spellCheck={false} placeholder="Enter your official email" required
            value={email} disabled={busy} error={errors.email}
            onChange={(event) => { setEmail(event.target.value); setErrors((value) => ({ ...value, email: undefined })); setFeedback(''); }} />
          <PasswordField id="password" ref={passwordRef} label="Password"
            placeholder="Enter your password" autoComplete="current-password" required
            value={password} disabled={busy} error={errors.password}
            onChange={(event) => { setPassword(event.target.value); setErrors((value) => ({ ...value, password: undefined })); setFeedback(''); }} />
          <div className="forgot-row">
            <button className="text-button" type="button" disabled={busy}
              aria-haspopup="dialog" onClick={() => setDialogOpen(true)}>Forgot password?</button>
          </div>
          <button className="primary-button login-button" type="submit" disabled={busy} aria-label="Login">
            {busy && <span className="spinner" aria-hidden="true" />}
            <span>Login</span><ArrowRight size={19} aria-hidden="true" />
          </button>
        </form>
        <AuthFeedback id="login-feedback" error={failed}>
          {busy ? (preview ? 'Validating preview…' : 'Signing in…') : feedback}
        </AuthFeedback>
        <div className="authorized"><ShieldCheck size={15} aria-hidden="true" /><span>Authorized personnel only</span></div>
        {preview && <p className="preview-notice"><Info size={15} aria-hidden="true" />
          <span>Frontend preview. Use sample information.</span></p>}
      </section>
      {dialogOpen && <ForgotPasswordDialog initialEmail={email} onClose={() => setDialogOpen(false)} />}
    </>
  );
}

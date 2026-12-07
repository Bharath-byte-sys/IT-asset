import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { ArrowRight, Info, LockKeyhole, Mail, ShieldCheck } from 'lucide-react';
import { InputField } from "./InputField.jsx";
import { PasswordField } from "./PasswordField.jsx";
import { AuthFeedback } from "./AuthFeedback.jsx";
import { useAuthFormFocus } from "./useAuthFormFocus.js";
import { ChangePasswordDialog } from "../modules/auth/ChangePasswordDialog.jsx";
import { validateEmail, validatePassword } from "../modules/auth/validation.js";
import { useAuth } from "../modules/auth/AuthContext.jsx";
import { authMode } from "../services/auth.service.js";
export function LoginCard() {
    const { login } = useAuth();
    const { state } = useLocation();
    const preview = authMode === 'mock';
    const notice = state?.passwordChanged === true ? 'Password changed. Sign in with your new password.'
        : state?.sessionExpired === true ? 'Your session expired. Sign in again.' : '';
    const [errors, setErrors] = useState({});
    const [busy, setBusy] = useState(false);
    const [feedback, setFeedback] = useState(notice);
    const [failed, setFailed] = useState(false);
    const [changeEmail, setChangeEmail] = useState(null);
    const submissionPending = useRef(false);
    const emailRef = useRef(null);
    const passwordRef = useRef(null);
    const titleRef = useRef(null);
    const pendingFocus = useAuthFormFocus();
    useEffect(() => {
        if (notice)
            titleRef.current?.focus();
    }, [notice]);
    async function submit(event) {
        event.preventDefault();
        if (submissionPending.current)
            return;
        // Autofill can change the visible fields without dispatching input events.
        const email = emailRef.current.value;
        const password = passwordRef.current.value;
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
            if ('kind' in response)
                setFeedback(response.message);
        }
        catch (error) {
            pendingFocus.current = passwordRef.current;
            setFailed(true);
            setFeedback(error instanceof Error ? error.message : 'Unable to sign in. Please try again.');
        }
        finally {
            if (passwordRef.current) passwordRef.current.value = '';
            setBusy(false);
            submissionPending.current = false;
        }
    }
    function clearFieldFeedback(field) {
        setErrors(current => current[field] ? { ...current, [field]: undefined } : current);
        setFeedback('');
        setFailed(false);
    }
    function passwordChanged(email, message) {
        emailRef.current.value = email;
        passwordRef.current.value = '';
        setErrors({});
        setFailed(false);
        setFeedback(message);
        setChangeEmail(null);
    }
    return (<>
      <section className="login-card" aria-labelledby="login-title">
        <span className="login-emblem" aria-hidden="true"><LockKeyhole size={27} strokeWidth={1.6}/></span>
        <h1 id="login-title" ref={titleRef} tabIndex={notice ? -1 : undefined} aria-describedby={notice && feedback === notice ? 'login-feedback' : undefined}>Welcome back</h1>
        <form onSubmit={submit} noValidate aria-busy={busy}>
          <InputField id="official-email" ref={emailRef} label="Official Email" icon={<Mail size={18}/>} type="email" inputMode="email" autoComplete="username" autoCapitalize="none" spellCheck={false} placeholder="Enter your official email" required disabled={busy} error={errors.email} onInput={() => clearFieldFeedback('email')}/>
          <PasswordField id="password" ref={passwordRef} label="Password" placeholder="Enter your password" autoComplete="current-password" required disabled={busy} error={errors.password} onInput={() => clearFieldFeedback('password')}/>
          <div className="login-password-actions">
            <button className="text-button" type="button" disabled={busy} aria-haspopup="dialog"
                onClick={() => setChangeEmail(emailRef.current.value)}>Change password</button>
          </div>
          <button className="primary-button login-button" type="submit" disabled={busy} aria-label="Login">
            {busy && <span className="spinner" aria-hidden="true"/>}
            <span>Login</span><ArrowRight size={19} aria-hidden="true"/>
          </button>
        </form>
        <AuthFeedback id="login-feedback" error={failed}>
          {busy ? (preview ? 'Validating preview…' : 'Signing in…') : feedback}
        </AuthFeedback>
        <div className="authorized"><ShieldCheck size={15} aria-hidden="true"/><span>Authorized personnel only</span></div>
        {preview && <p className="preview-notice"><Info size={15} aria-hidden="true"/>
          <span>Frontend preview. Use sample information.</span></p>}
      </section>
      {changeEmail !== null && <ChangePasswordDialog initialEmail={changeEmail}
          onClose={() => setChangeEmail(null)} onChanged={passwordChanged}/>}
    </>);
}

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowRight, LockKeyhole } from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ApiError } from "../../api/client.js";
import { AuthFeedback } from "../../components/AuthFeedback.jsx";
import { PasswordField } from "../../components/PasswordField.jsx";
import { useAuthFormFocus } from "../../components/useAuthFormFocus.js";
import { useAuth } from "./AuthContext.jsx";
import { AuthPageLayout } from "./LoginPage.jsx";
import { passwordLengthMessage, validateNewPassword } from "./validation.js";
import '../../styles/auth-flow.css';

const resetToken = /^#token=([A-Za-z0-9_-]{42}[AEIMQUYcgkosw048])$/;
const invalidLink = 'This password reset link is invalid or expired. Request a new link from the login page.';

export function ResetPasswordPage() {
    const { resetPassword } = useAuth();
    const { hash, pathname, search } = useLocation();
    const navigate = useNavigate();
    const [token, setToken] = useState(() => resetToken.exec(hash)?.[1]);
    const [password, setPassword] = useState('');
    const [confirmation, setConfirmation] = useState('');
    const [errors, setErrors] = useState({});
    const [feedback, setFeedback] = useState('');
    const [busy, setBusy] = useState(false);
    const [complete, setComplete] = useState(false);
    const pending = useRef(false);
    const titleRef = useRef(null);
    const passwordRef = useRef(null);
    const confirmationRef = useRef(null);
    const pendingFocus = useAuthFormFocus();

    useEffect(() => {
        if (hash || search)
            navigate(pathname, { replace: true });
    }, [hash, navigate, pathname, search]);

    useLayoutEffect(() => {
        titleRef.current?.focus();
    }, [complete, token]);

    async function submit(event) {
        event.preventDefault();
        if (!token || pending.current)
            return;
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
        setBusy(true);
        try {
            await resetPassword({ token, password });
            setToken(undefined);
            setComplete(true);
        }
        catch (error) {
            if (error instanceof ApiError && error.code === 'INVALID_RESET_TOKEN') {
                setToken(undefined);
            }
            else if (error instanceof ApiError && error.code === 'WEAK_PASSWORD') {
                setFeedback(error.message);
                pendingFocus.current = passwordRef.current;
            }
            else if (error instanceof ApiError && error.status === 429) {
                setFeedback('Too many attempts. Wait a minute and try again.');
            }
            else {
                setFeedback('Unable to reset your password. Please try again.');
            }
        }
        finally {
            pending.current = false;
            setBusy(false);
            setPassword('');
            setConfirmation('');
        }
    }

    return (<AuthPageLayout>
      <section className="login-card password-change-card" aria-labelledby="reset-password-title">
        <span className="login-emblem" aria-hidden="true"><LockKeyhole size={27} strokeWidth={1.6}/></span>
        <h1 id="reset-password-title" ref={titleRef} tabIndex={-1}>{complete ? 'Password reset' : 'Reset your password'}</h1>
        {complete ? <AuthFeedback>Your password has been reset. Sign in with your new password.</AuthFeedback>
            : !token ? <AuthFeedback error>{invalidLink}</AuthFeedback>
            : <>
              <p id="reset-password-hint" className="password-change-description">{passwordLengthMessage} Choose a password different from your Employee Code.</p>
              <form onSubmit={submit} noValidate aria-busy={busy}>
                <PasswordField id="reset-new-password" ref={passwordRef} label="New password" autoComplete="new-password" aria-describedby="reset-password-hint" required disabled={busy} value={password} error={errors.password} onChange={(event) => {
                    setPassword(event.target.value);
                    setErrors({});
                    setFeedback('');
                }}/>
                <PasswordField id="reset-confirm-password" ref={confirmationRef} label="Confirm password" autoComplete="new-password" required disabled={busy} value={confirmation} error={errors.confirmation} onChange={(event) => {
                    setConfirmation(event.target.value);
                    setErrors((value) => ({ ...value, confirmation: undefined }));
                    setFeedback('');
                }}/>
                <button className="primary-button" type="submit" disabled={busy}>
                  {busy && <span className="spinner" aria-hidden="true"/>}
                  <span>Reset password</span><ArrowRight size={19} aria-hidden="true"/>
                </button>
              </form>
              <AuthFeedback error={Boolean(feedback)}>{busy ? 'Resetting password…' : feedback}</AuthFeedback>
            </>}
        <Link className="text-button password-reset-back" to="/login" replace>Back to login</Link>
      </section>
    </AuthPageLayout>);
}

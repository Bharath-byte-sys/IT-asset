import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Mail, X } from 'lucide-react';
import { AuthFeedback } from "../../components/AuthFeedback.jsx";
import { InputField } from "../../components/InputField.jsx";
import { useAuthFormFocus } from "../../components/useAuthFormFocus.js";
import { validateEmail } from "./validation.js";
import { authMode, authService } from "../../services/auth.service.js";
export function ForgotPasswordDialog({ initialEmail, onClose }) {
    const preview = authMode === 'mock';
    const dialogRef = useRef(null);
    const emailRef = useRef(null);
    const pending = useRef(false);
    const requestGeneration = useRef(0);
    const [email, setEmail] = useState(initialEmail);
    const [error, setError] = useState();
    const [busy, setBusy] = useState(false);
    const [feedback, setFeedback] = useState('');
    const [failed, setFailed] = useState(false);
    const pendingFocus = useAuthFormFocus();
    useEffect(() => {
        const dialog = dialogRef.current;
        if (!dialog)
            return;
        const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        dialog.showModal();
        emailRef.current?.focus();
        const previousOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => {
            requestGeneration.current += 1;
            dialog.close();
            document.body.style.overflow = previousOverflow;
            trigger?.focus({ preventScroll: true });
        };
    }, []);
    async function submit(event) {
        event.preventDefault();
        if (pending.current)
            return;
        const nextError = validateEmail(email);
        setError(nextError);
        setFeedback('');
        setFailed(false);
        if (nextError) {
            pendingFocus.current = emailRef.current;
            return;
        }
        pending.current = true;
        const generation = requestGeneration.current;
        setBusy(true);
        try {
            const response = await authService.forgotPassword({ email: email.trim() });
            if (generation === requestGeneration.current)
                setFeedback(response.message);
        }
        catch (problem) {
            if (generation === requestGeneration.current) {
                pendingFocus.current = emailRef.current;
                setFailed(true);
                setFeedback(problem instanceof Error ? problem.message : 'Unable to load recovery instructions. Please try again.');
            }
        }
        finally {
            if (generation === requestGeneration.current) {
                setBusy(false);
                pending.current = false;
            }
        }
    }
    function containKeyboardFocus(event) {
        if (event.key !== 'Tab')
            return;
        const focusable = Array.from(event.currentTarget.querySelectorAll('button:not([disabled]), input:not([disabled]), [tabindex="0"]'));
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last?.focus();
        }
        else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first?.focus();
        }
    }
    return (<dialog ref={dialogRef} className="reset-dialog" aria-labelledby="reset-title" aria-describedby="reset-description" onKeyDown={containKeyboardFocus} onCancel={(event) => { event.preventDefault(); onClose(); }} onClick={(event) => { if (event.target === event.currentTarget)
        onClose(); }}>
      <div className="dialog-content">
        <button className="dialog-close" type="button" aria-label="Close password reset dialog" onClick={onClose}><X size={20}/></button>
        <span className="login-emblem" aria-hidden="true"><Mail size={25} strokeWidth={1.6}/></span>
        <h2 id="reset-title">Forgot password?</h2>
        <p id="reset-description">{preview
            ? 'Enter your official email to preview the reset form.'
            : 'Enter your official email to request a password reset.'}</p>
        <form noValidate onSubmit={submit} aria-busy={busy}>
          <InputField ref={emailRef} id="reset-email" label="Official Email" type="email" inputMode="email" icon={<Mail size={18}/>} autoComplete="email" autoCapitalize="none" spellCheck={false} placeholder="Enter your official email" required disabled={busy} value={email} error={error} onChange={(event) => { setEmail(event.target.value); setError(undefined); setFeedback(''); }}/>
          <button className="primary-button reset-button" type="submit" disabled={busy}>
            {busy && <span className="spinner" aria-hidden="true"/>}
            <span>{preview ? 'Preview password reset' : 'Request password reset'}</span><ArrowRight size={18} aria-hidden="true"/>
          </button>
        </form>
        <AuthFeedback error={failed}>
          {busy ? (preview ? 'Validating preview…' : 'Requesting password reset…') : feedback}
        </AuthFeedback>
        <button className="text-button dialog-back" type="button" onClick={onClose}>Back to login</button>
      </div>
    </dialog>);
}

import { useEffect, useRef, useState } from 'react';
import { LockKeyhole, Mail, X } from 'lucide-react';
import { AuthFeedback } from '../../components/AuthFeedback.jsx';
import { InputField } from '../../components/InputField.jsx';
import { PasswordField } from '../../components/PasswordField.jsx';
import { useAuthFormFocus } from '../../components/useAuthFormFocus.js';
import { useAuth } from './AuthContext.jsx';
import { passwordLengthMessage, validateEmail, validateNewPassword } from './validation.js';

export function ChangePasswordDialog({ initialEmail, onClose, onChanged }) {
    const { changePasswordWithCredentials } = useAuth();
    const dialogRef = useRef(null);
    const emailRef = useRef(null);
    const oldPasswordRef = useRef(null);
    const newPasswordRef = useRef(null);
    const confirmPasswordRef = useRef(null);
    const pending = useRef(false);
    const pendingFocus = useAuthFormFocus();
    const [errors, setErrors] = useState({});
    const [feedback, setFeedback] = useState('');
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        const dialog = dialogRef.current;
        const trigger = document.activeElement;
        const previousOverflow = document.body.style.overflow;
        dialog.showModal();
        (initialEmail ? oldPasswordRef : emailRef).current.focus();
        document.body.style.overflow = 'hidden';
        return () => {
            dialog.close();
            document.body.style.overflow = previousOverflow;
            if (trigger instanceof HTMLElement) trigger.focus({ preventScroll: true });
        };
    }, [initialEmail]);

    async function submit(event) {
        event.preventDefault();
        if (pending.current) return;

        const email = emailRef.current.value.trim();
        const oldPassword = oldPasswordRef.current.value;
        const newPassword = newPasswordRef.current.value;
        const confirmPassword = confirmPasswordRef.current.value;
        const nextErrors = {
            email: validateEmail(email),
            oldPassword: oldPassword ? undefined : 'Enter your old password.',
            newPassword: validateNewPassword(newPassword),
            confirmPassword: !confirmPassword ? 'Confirm your new password.'
                : confirmPassword !== newPassword ? 'Passwords do not match.' : undefined,
        };
        setErrors(nextErrors);
        setFeedback('');
        const firstError = Object.keys(nextErrors).find(field => nextErrors[field]);
        if (firstError) {
            pendingFocus.current = { email: emailRef, oldPassword: oldPasswordRef,
                newPassword: newPasswordRef, confirmPassword: confirmPasswordRef }[firstError].current;
            return;
        }

        pending.current = true;
        setBusy(true);
        try {
            const response = await changePasswordWithCredentials({ email, oldPassword, newPassword, confirmPassword });
            onChanged(email, response.message);
        } catch (error) {
            for (const ref of [oldPasswordRef, newPasswordRef, confirmPasswordRef]) {
                if (ref.current) ref.current.value = '';
            }
            pendingFocus.current = oldPasswordRef.current;
            setFeedback(error instanceof Error ? error.message : 'Unable to change your password. Please try again.');
        } finally {
            pending.current = false;
            setBusy(false);
        }
    }

    function cancel(event) {
        event.preventDefault();
        if (!pending.current) onClose();
    }

    return <dialog ref={dialogRef} className="reset-dialog" aria-labelledby="login-password-change-title"
        aria-describedby="login-password-change-hint" onCancel={cancel}>
        <div className="dialog-content">
            <button className="dialog-close" type="button" aria-label="Close change password dialog"
                onClick={onClose} disabled={busy}><X size={20} aria-hidden="true"/></button>
            <span className="login-emblem" aria-hidden="true"><LockKeyhole size={25} strokeWidth={1.6}/></span>
            <h2 id="login-password-change-title">Change password</h2>
            <p id="login-password-change-hint">{passwordLengthMessage}</p>
            <form noValidate onSubmit={submit} aria-busy={busy}>
                <InputField id="change-official-email" ref={emailRef} label="Official Email" type="email" inputMode="email"
                    autoComplete="username" autoCapitalize="none" spellCheck={false} icon={<Mail size={18}/>}
                    required disabled={busy} defaultValue={initialEmail} error={errors.email}/>
                <PasswordField id="change-old-password" ref={oldPasswordRef} label="Old Password"
                    autoComplete="current-password" required disabled={busy} error={errors.oldPassword}/>
                <PasswordField id="change-new-password" ref={newPasswordRef} label="New Password"
                    autoComplete="new-password" required disabled={busy} error={errors.newPassword}/>
                <PasswordField id="change-confirm-password" ref={confirmPasswordRef} label="Confirm New Password"
                    autoComplete="new-password" required disabled={busy} error={errors.confirmPassword}/>
                <button className="primary-button reset-button" type="submit" disabled={busy}>Change password</button>
            </form>
            <AuthFeedback error={Boolean(feedback)}>{busy ? 'Changing password?' : feedback}</AuthFeedback>
            <button className="text-button dialog-back" type="button" onClick={onClose} disabled={busy}>Back to login</button>
        </div>
    </dialog>;
}

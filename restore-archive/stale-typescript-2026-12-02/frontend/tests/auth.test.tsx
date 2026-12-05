import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import App from '../src/App';
import { createAuthService, authService } from '../src/services/auth.service';
import { LOGIN_PREVIEW_MESSAGE } from '../src/mocks/auth.mock';
import { validateEmail, validatePassword } from '../src/modules/auth/validation';

const renderLogin = () => render(<MemoryRouter initialEntries={['/']}><App /></MemoryRouter>);

describe('login preview', () => {
  it('redirects the root route to the login UI with the exact heading and button', () => {
    renderLogin();
    expect(screen.getByRole('heading', { name: 'Welcome back' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Login' })).toBeInTheDocument();
    expect(screen.queryByText(/Sign in to IT Asset/i)).not.toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Asset management features' }).children).toHaveLength(6);
  });
  it('validates required fields and email format with focus on the first error', async () => {
    const user = userEvent.setup();
    renderLogin();
    await user.click(screen.getByRole('button', { name: 'Login' }));
    expect(screen.getByText('Enter your official email.')).toBeInTheDocument();
    expect(screen.getByText('Enter your password.')).toBeInTheDocument();
    expect(screen.getByLabelText('Official Email')).toHaveFocus();
    await user.type(screen.getByLabelText('Official Email'), 'invalid');
    await user.click(screen.getByRole('button', { name: 'Login' }));
    expect(screen.getByText('Enter a valid email address.')).toBeInTheDocument();
  });
  it('toggles password visibility without submitting the form', async () => {
    const user = userEvent.setup();
    renderLogin();
    const password = screen.getByLabelText('Password', { exact: true });
    await user.type(password, 'sample only');
    await user.click(screen.getByRole('button', { name: 'Show password' }));
    expect(password).toHaveAttribute('type', 'text');
    expect(screen.getByRole('button', { name: 'Hide password' })).toHaveAttribute('type', 'button');
    expect(screen.queryByText('Enter your official email.')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Hide password' }));
    expect(password).toHaveAttribute('type', 'password');
  });
  it('preserves password characters, prevents duplicates and clears password after preview', async () => {
    const user = userEvent.setup();
    const loginSpy = vi.spyOn(authService, 'login');
    renderLogin();
    await user.type(screen.getByLabelText('Official Email'), 'sample@example.test');
    const password = screen.getByLabelText('Password', { exact: true });
    await user.type(password, '  sample only  ');
    await user.keyboard('{Enter}');
    expect(screen.getByRole('button', { name: 'Login' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Login' }));
    expect(loginSpy).toHaveBeenCalledTimes(1);
    expect(loginSpy).toHaveBeenCalledWith({ email: 'sample@example.test', password: '  sample only  ' });
    await waitFor(() => expect(screen.getByText(LOGIN_PREVIEW_MESSAGE)).toBeInTheDocument(), { timeout: 3000 });
    expect(password).toHaveValue('');
    expect(screen.getByRole('heading', { name: 'Welcome back' })).toBeInTheDocument();
  });
  it('defaults to API without environment configuration and rejects unknown modes', async () => {
    vi.stubEnv('VITE_AUTH_MODE', undefined);
    expect(createAuthService()).toBe(createAuthService('api'));
    const service = createAuthService('invalid');
    await expect(service.login({ email: 'sample@example.test', password: 'sample' })).rejects.toThrow(/mode/);
    await expect(service.forgotPassword({ email: 'sample@example.test' })).rejects.toThrow(/mode/);
  });
  it('validates without trimming or requiring arbitrary password complexity', () => {
    expect(validatePassword('')).toBe('Enter your password.');
    expect(validatePassword('   ')).toBeUndefined();
    expect(validateEmail(' sample@example.test ')).toBeUndefined();
    expect(validateEmail('sample@')).toBeDefined();
  });
});

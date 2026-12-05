import type { ReactNode } from 'react';
import { LoginBrandSection } from '../../components/LoginBrandSection';
import { LoginCard } from '../../components/LoginCard';

export function AuthPageLayout({ children }: { children: ReactNode }) {
  return (
    <main className="login-page">
      <svg className="corner-wave corner-wave--top" viewBox="0 0 650 310" fill="none" aria-hidden="true">
        <path d="M0 0h650C514 21 469 139 333 163S114 142 0 310Z" fill="#f9e4e7" />
        <path d="M0 0h545C392 28 413 94 240 112S75 170 0 204Z" fill="#e66e7d" />
        <path d="M0 0h380C297 35 219 37 143 66S42 116 0 133Z" fill="#c92032" />
      </svg>
      <svg className="corner-wave corner-wave--bottom" viewBox="0 0 650 310" fill="none" aria-hidden="true">
        <path d="M0 0h650C514 21 469 139 333 163S114 142 0 310Z" fill="#f9e4e7" />
        <path d="M0 0h545C392 28 413 94 240 112S75 170 0 204Z" fill="#e66e7d" />
        <path d="M0 0h380C297 35 219 37 143 66S42 116 0 133Z" fill="#c92032" />
      </svg>
      <div className="login-layout">
        <div className="form-section">{children}</div>
        <LoginBrandSection />
      </div>
    </main>
  );
}

export function LoginPage() {
  return <AuthPageLayout><LoginCard /></AuthPageLayout>;
}

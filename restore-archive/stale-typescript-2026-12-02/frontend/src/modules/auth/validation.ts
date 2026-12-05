export function validateEmail(email: string): string | undefined {
  if (!email.trim()) return 'Enter your official email.';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return 'Enter a valid email address.';
}
export function validatePassword(password: string): string | undefined {
  // Passwords are deliberately never trimmed or normalized.
  if (password.length === 0) return 'Enter your password.';
}

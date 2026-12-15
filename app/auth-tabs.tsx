export function AuthTabs({ active }: { active: 'sign-in' | 'sign-up' | 'setup' }) {
  return <nav className="auth-tabs" aria-label="Account access">
    <a href="/" aria-current={active === 'sign-in' ? 'page' : undefined}>Sign in</a>
    <a href="/set-password" aria-current={active === 'sign-up' ? 'page' : undefined}>Sign up</a>
    <a href="/setup" aria-current={active === 'setup' ? 'page' : undefined}>Setup</a>
  </nav>;
}
